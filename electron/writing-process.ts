export {}

import { createStreamParser } from './runtime-stream'

function createWritingProcessService({ state, engineService, runtimeSync, log, onProcessExited }: any) {
  function parseStderrLine(line: string) {
    const match = line.match(/\[(\d{2}:\d{2}:\d{2})\]\s+\[(\w+)\]\s+(.*)/)
    if (!match) return
    const summary = match[3].trim()
    if (!summary) return
    const category = match[2]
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

  function attachStream(proc: any) {
    const parser = createStreamParser((chunk: any) => {
      if (state.mainWindow && !state.mainWindow.isDestroyed()) {
        state.mainWindow.webContents.send('stream-output', JSON.stringify(chunk))
      }
    })
    proc.stdout.on('data', (chunk: Buffer) => parser.push(chunk))
    proc.on('close', () => parser.flush())
  }

  function attach(proc: any, label: string, onExit?: (code: number | null) => void) {
    const bookId = state.activeWritingBookId
    let stderrTail = ''
    let stderrPending = ''
    let settled = false
    attachStream(proc)

    proc.stderr.on('data', (chunk: Buffer) => {
      const combined = stderrPending + chunk.toString()
      const lines = combined.split('\n')
      stderrPending = lines.pop() || ''
      stderrTail = (stderrTail + combined).slice(-2000)
      for (const line of lines) parseStderrLine(line)
      if (state.engineEvents.length > 2000) state.engineEvents.splice(0, state.engineEvents.length - 2000)
    })

    const finish = (code: number | null, error?: Error) => {
      if (settled) return
      settled = true
      if (stderrPending) parseStderrLine(stderrPending)
      const exitCode = error ? -1 : code
      if (error) log.error(`${label}:error`, error.message)
      state.lastWritingExitCode = exitCode
      engineService.release(proc)
      if (state.ainovelProcess === proc) {
        state.ainovelProcess = null
        runtimeSync.stop()
        state.runtimeSyncBookId = ''
        state.runtimeSyncDir = ''
      }
      if (exitCode !== 0 && stderrTail) log.error(`${label}:exit`, { code: exitCode, stderr: stderrTail })
      onExit?.(exitCode)
      onProcessExited(exitCode, bookId)
    }

    proc.once('exit', (code: number | null) => finish(code))
    proc.once('error', (error: Error) => finish(-1, error))
  }

  async function stop() {
    await engineService.stop()
    state.ainovelProcess = null
    state.engineEvents.length = 0
    delete state._lastStderrEvent
    runtimeSync.stop()
    state.runtimeSyncBookId = ''
    state.runtimeSyncDir = ''
  }

  return { attach, stop }
}

export { createWritingProcessService }
module.exports = { createWritingProcessService }
