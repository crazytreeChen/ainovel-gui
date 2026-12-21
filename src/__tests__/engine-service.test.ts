import { EventEmitter } from 'events'
import { describe, expect, it, vi } from 'vitest'
import { EngineService } from '../../electron/engine-service'

describe('EngineService.stop', () => {
  it('clears the kill escalation timer after an orderly exit', async () => {
    vi.useFakeTimers()
    const service = new EngineService()
    const proc = new EventEmitter() as any
    proc.exitCode = null
    proc.kill = vi.fn(() => {
      proc.exitCode = 0
      proc.emit('exit', 0)
      return true
    })
    service.process = proc

    await service.stop()

    expect(proc.kill).toHaveBeenCalledWith('SIGTERM')
    expect(vi.getTimerCount()).toBe(0)
    expect(service.process).toBeNull()
    vi.useRealTimers()
  })

  it('force-kills a run process that ignores its timeout signal', async () => {
    vi.useFakeTimers()
    const child = new EventEmitter() as any
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = vi.fn()
    const service = new EngineService(() => child)
    const run = service.run('engine', [], 'workspace', 100)
    const rejection = expect(run).rejects.toThrow('Engine timeout after 100ms')

    await vi.advanceTimersByTimeAsync(100)
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    await vi.advanceTimersByTimeAsync(1000)
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    await vi.advanceTimersByTimeAsync(1000)
    await rejection
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })
})
