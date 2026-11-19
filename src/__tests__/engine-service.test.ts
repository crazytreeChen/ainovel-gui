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
})
