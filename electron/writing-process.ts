export {}

import { createStreamParser } from './runtime-stream'

function compactStderr(stderr: string) {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const recent = lines.slice(-40)
  const compacted: Array<{ line: string; count: number }> = []
  for (const line of recent) {
    const normalized = line.replace(/^\[\d{2}:\d{2}:\d{2}\]\s+/, '')
    const previous = compacted[compacted.length - 1]
    if (previous && previous.line.replace(/^\[\d{2}:\d{2}:\d{2}\]\s+/, '') === normalized) previous.count++
    else compacted.push({ line, count: 1 })
  }
  return compacted.slice(-12).map(({ line, count }) => `${line}${count > 1 ? ` ×${count}` : ''}`).join('\n')
}

function createWritingProcessService({ state, engineService, runtimeSync, log, onProcessExited }: any) {
  let lastStderr = ''

  function parseStderrLine(line: string, label = 'writing') {
    const match = line.match(/\[(\d{2}:\d{2}:\d{2})\]\s+\[(\w+)\]\s+(.*)/)
    if (!match) {
      if (line.trim()) log.debug(`${label}:stderr-unparsed`, { line: line.trim().slice(0, 300) })
      return
    }
    const summary = match[3].trim()
    if (!summary) return
    const category = match[2]
    log.debug(`${label}:stderr-event`, { category, summary: summary.slice(0, 300) })
    if (category === 'ERROR' || category === 'WARN') {
      log.warn(`${label}:engine-${category.toLowerCase()}`, { summary: summary.slice(0, 300) })
    }
    const previous = state._lastStderrEvent
    if (previous?.category === category && previous.summary === summary) return
    state._lastStderrEvent = { category, summary }
    const now = new Date()
    const time = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${match[1]}`
    state.engineEvents.push({
      time, category, summary, detail: '', agent: '', depth: 0,
      level: category === 'ERROR' ? 'error' : category === 'WARN' ? 'warn' : 'info', duration: 0,
    })
  }

  function attachStream(proc: any, label: string, owner: { bookId: string; runId: string }) {
    let firstChunkAt = 0
    let lastChunkAt = 0
    let lastActivityLogAt = 0
    let totalBytes = 0
    const parser = createStreamParser((chunk: any) => {
      if (state.mainWindow && !state.mainWindow.isDestroyed()) {
        state.mainWindow.webContents.send('stream-output', { ...owner, chunk })
      }
    })
    proc.stdout.on('data', (chunk: Buffer) => {
      const now = Date.now()
      totalBytes += chunk.length
      if (!firstChunkAt) {
        firstChunkAt = now
        log.info(`${label}:stream-first`, { pid: proc.pid, bytes: chunk.length })
      } else if (now - lastActivityLogAt >= 30000) {
        lastActivityLogAt = now
        log.info(`${label}:stream-active`, { pid: proc.pid, totalBytes, idleMs: now - lastChunkAt })
      }
      lastChunkAt = now
      parser.push(chunk)
    })
    proc.on('close', () => {
      parser.flush()
      if (firstChunkAt) {
        log.info(`${label}:stream-close`, { pid: proc.pid, totalBytes, lastChunkAt })
      }
    })
  }

  function attach(proc: any, label: string, onExit?: (code: number | null) => void, ownership?: { bookId: string; runId: string; runtimeDir: string }) {
    const bookId = ownership?.bookId ?? state.activeWritingBookId
    const runId = ownership?.runId ?? state.activeWritingRunId
    const runtimeDir = ownership?.runtimeDir ?? state.runtimeSyncDir
    const attachedAt = Date.now()
    let stderrTail = ''
    let stderrPending = ''
    let settled = false
    lastStderr = ''
    log.info(`${label}:attach`, { pid: proc.pid, bookId })
    attachStream(proc, label, { bookId, runId })

    proc.stderr.on('data', (chunk: Buffer) => {
      const combined = stderrPending + chunk.toString()
      const lines = combined.split('\n')
      stderrPending = lines.pop() || ''
      stderrTail = (stderrTail + combined).slice(-2000)
      lastStderr = (lastStderr + chunk.toString()).slice(-4000)
      for (const line of lines) parseStderrLine(line, label)
      if (state.engineEvents.length > 2000) state.engineEvents.splice(0, state.engineEvents.length - 2000)
    })

    const finish = (code: number | null, error?: Error) => {
      if (settled) return
      settled = true
      if (stderrPending) parseStderrLine(stderrPending, label)
      const exitCode = error ? -1 : code
      log.info(`${label}:exit`, { pid: proc.pid, code: exitCode, ms: Date.now() - attachedAt, error: error?.message || undefined })
      if (error) log.error(`${label}:error`, error.message)
      try { runtimeSync.syncNow({ bookId, runtimeDir }) }
      catch (syncError: any) { log.error(`${label}:exit-sync`, syncError) }
      if (state.ainovelProcess === proc) state.lastWritingExitCode = exitCode
      engineService.release(proc)
      if (state.ainovelProcess === proc) {
        state.ainovelProcess = null
        state.activeWritingRunId = ''
        runtimeSync.stop()
        state.runtimeSyncBookId = ''
        state.runtimeSyncDir = ''
      }
      if (exitCode !== 0 && stderrTail) {
        log.error(`${label}:exit-nonzero`, { code: exitCode, stderr: compactStderr(stderrTail) })
      }
      onExit?.(exitCode)
      onProcessExited(exitCode, bookId, runId)
    }

    proc.once('exit', (code: number | null) => finish(code))
    proc.once('error', (error: Error) => finish(-1, error))
  }

  async function stop() {
    log.info('writing-process:stop')
    await engineService.stop()
    state.ainovelProcess = null
    state.activeWritingRunId = ''
    state.engineEvents.length = 0
    delete state._lastStderrEvent
    runtimeSync.stop()
    state.runtimeSyncBookId = ''
    state.runtimeSyncDir = ''
    lastStderr = ''
  }

  function getLastStderr() {
    return lastStderr
  }

  return { attach, stop, getLastStderr }
}

export { createWritingProcessService }
module.exports = { createWritingProcessService }
