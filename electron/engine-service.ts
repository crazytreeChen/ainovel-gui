export {}

const { spawn } = require('child_process')
const { basename } = require('path')
const { createLogger } = require('./logger')
const RUN_KILL_GRACE_MS = 1000
const log = createLogger('engine')

/** 仅保留启动参数的脱敏摘要：prompt 不落日志，只记录长度 */
function summarizeArgs(args: string[]): string {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i] ?? '')
    if (arg === '--prompt' || arg === '--prompt-file') {
      const next = args[i + 1] ?? ''
      out.push(arg, `<len=${String(next).length}>`)
      i++
      continue
    }
    out.push(arg.length > 48 ? `${arg.slice(0, 48)}…` : arg)
  }
  return out.join(' ').slice(0, 300)
}

/** GUI 内部创作引擎的进程边界。IPC 层只依赖这些生命周期操作。 */
class EngineService {
  process: any = null
  spawnProcess: (...args: any[]) => any

  constructor(spawnProcess = spawn) {
    this.spawnProcess = spawnProcess
  }

  start(binary: string, args: string[], cwd: string, extraEnv?: Record<string, string>) {
    if (this.process && this.process.exitCode === null) throw new Error('Engine is already running')
    this.process = this.spawnProcess(binary, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(extraEnv || {}) },
    })
    const proc = this.process
    log.info('engine:spawn', {
      pid: proc.pid,
      bin: basename(binary),
      cwd,
      args: summarizeArgs(args),
    })
    proc.once('error', (error: Error) => {
      log.error('engine:spawn-error', { pid: proc.pid, error: error?.message || String(error) })
    })
    return proc
  }

  release(processRef: any) {
    if (this.process === processRef) this.process = null
  }

  send(text: string) {
    if (!this.process?.stdin || this.process.exitCode !== null) return false
    const ok = this.process.stdin.write(`${text}\n`)
    log.info('engine:stdin', { pid: this.process.pid, len: text.length, backpressure: !ok })
    return true
  }

  pause() {
    if (!this.process || this.process.exitCode !== null) return false
    log.info('engine:pause', { pid: this.process.pid, signal: 'SIGINT' })
    this.process.kill('SIGINT')
    return true
  }

  run(binary: string, args: string[], cwd: string, timeoutMs: number) {
    return new Promise<string>((resolve, reject) => {
      const startedAt = Date.now()
      log.info('engine:run-start', { bin: basename(binary), cwd, args: summarizeArgs(args), timeoutMs })
      const child = this.spawnProcess(binary, args, {
        cwd,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const output: Buffer[] = []
      const errors: Buffer[] = []
      let timedOut = false
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let killTimer: ReturnType<typeof setTimeout> | null = null
      let finalTimer: ReturnType<typeof setTimeout> | null = null
      const clearTimers = () => {
        if (timer) clearTimeout(timer)
        if (killTimer) clearTimeout(killTimer)
        if (finalTimer) clearTimeout(finalTimer)
      }
      const finish = (error?: Error, value?: string) => {
        if (settled) return
        settled = true
        clearTimers()
        log.info('engine:run-end', {
          pid: child.pid,
          ok: !error,
          ms: Date.now() - startedAt,
          stdoutLen: output.reduce((sum, b) => sum + b.length, 0),
          stderrLen: errors.reduce((sum, b) => sum + b.length, 0),
          error: error?.message || undefined,
        })
        if (error) reject(error)
        else resolve(value || '')
      }
      timer = setTimeout(() => {
        timedOut = true
        log.warn('engine:run-timeout', { pid: child.pid, timeoutMs })
        try { child.kill('SIGTERM') } catch {}
        killTimer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch {}
          finalTimer = setTimeout(() => finish(new Error(`Engine timeout after ${timeoutMs}ms`)), RUN_KILL_GRACE_MS)
        }, RUN_KILL_GRACE_MS)
      }, timeoutMs)
      child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
      child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
      child.once('error', (error: Error) => finish(error))
      child.once('close', (code: number | null) => {
        const stdout = Buffer.concat(output).toString('utf8')
        const stderr = Buffer.concat(errors).toString('utf8')
        if (timedOut) return finish(new Error(`Engine timeout after ${timeoutMs}ms`))
        if (code !== 0) {
          const error = new Error(`Engine exited with code ${code}`) as Error & { stdout: string; stderr: string }
          error.stdout = stdout
          error.stderr = stderr
          return finish(error)
        }
        finish(undefined, stdout)
      })
    })
  }

  async stop() {
    const processRef = this.process
    if (!processRef || processRef.exitCode !== null || processRef.signalCode) return
    const startedAt = Date.now()
    log.info('engine:stop-start', { pid: processRef.pid })
    await new Promise<void>((resolve, reject) => {
      let settled = false
      let terminateTimer: ReturnType<typeof setTimeout> | null = null
      let forceKillTimer: ReturnType<typeof setTimeout> | null = null
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        if (terminateTimer) clearTimeout(terminateTimer)
        if (forceKillTimer) clearTimeout(forceKillTimer)
        processRef.removeListener('exit', onExit)
        if (error) { reject(error); return }
        log.info('engine:stop-done', { pid: processRef.pid, ms: Date.now() - startedAt })
        resolve()
      }
      const onExit = () => finish()
      processRef.once('exit', onExit)
      terminateTimer = setTimeout(() => {
        if (settled) return
        log.warn('engine:stop-force-kill', { pid: processRef.pid, waitedMs: 5000 })
        forceKillTimer = setTimeout(() => finish(new Error('未能确认创作引擎已退出')), 1000)
        try { processRef.kill('SIGKILL') } catch { finish(new Error('无法强制停止创作引擎')) }
      }, 5000)
      try { processRef.kill('SIGTERM') } catch { finish(new Error('无法停止创作引擎')) }
    })
    if (this.process === processRef) this.process = null
  }
}

export { EngineService }
module.exports = { EngineService, engineService: new EngineService() }
