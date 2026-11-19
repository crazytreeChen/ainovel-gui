export {}

const { spawn } = require('child_process')

/** GUI 内部创作引擎的进程边界。IPC 层只依赖这些生命周期操作。 */
class EngineService {
  process: any = null

  start(binary: string, args: string[], cwd: string) {
    if (this.process && this.process.exitCode === null) throw new Error('Engine is already running')
    this.process = spawn(binary, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })
    return this.process
  }

  release(processRef: any) {
    if (this.process === processRef) this.process = null
  }

  send(text: string) {
    if (!this.process?.stdin || this.process.exitCode !== null) return false
    this.process.stdin.write(`${text}\n`)
    return true
  }

  pause() {
    if (!this.process || this.process.exitCode !== null) return false
    this.process.kill('SIGINT')
    return true
  }

  run(binary: string, args: string[], cwd: string, timeoutMs: number) {
    return new Promise<string>((resolve, reject) => {
      const child = require('child_process').spawn(binary, args, {
        cwd,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const output: Buffer[] = []
      const errors: Buffer[] = []
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        try { child.kill('SIGTERM') } catch {}
      }, timeoutMs)
      child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
      child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
      child.once('error', (error: Error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('close', (code: number | null) => {
        clearTimeout(timer)
        const stdout = Buffer.concat(output).toString('utf8')
        const stderr = Buffer.concat(errors).toString('utf8')
        if (timedOut) return reject(new Error(`Engine timeout after ${timeoutMs}ms`))
        if (code !== 0) {
          const error = new Error(`Engine exited with code ${code}`) as Error & { stdout: string; stderr: string }
          error.stdout = stdout
          error.stderr = stderr
          return reject(error)
        }
        resolve(stdout)
      })
    })
  }

  async stop() {
    const processRef = this.process
    if (!processRef || processRef.exitCode !== null) return
    await new Promise<void>((resolve) => {
      let settled = false
      let terminateTimer: ReturnType<typeof setTimeout> | null = null
      let forceKillTimer: ReturnType<typeof setTimeout> | null = null
      const finish = () => {
        if (settled) return
        settled = true
        if (terminateTimer) clearTimeout(terminateTimer)
        if (forceKillTimer) clearTimeout(forceKillTimer)
        resolve()
      }
      processRef.once('exit', finish)
      terminateTimer = setTimeout(() => {
        if (settled) return
        try { processRef.kill('SIGKILL') } catch {}
        forceKillTimer = setTimeout(finish, 1000)
      }, 5000)
      try { processRef.kill('SIGTERM') } catch { finish() }
    })
    if (this.process === processRef) this.process = null
  }
}

export { EngineService }
module.exports = { EngineService, engineService: new EngineService() }
