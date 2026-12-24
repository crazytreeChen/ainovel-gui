import { EventEmitter } from 'events'
import { describe, expect, it, vi } from 'vitest'
import { createWritingProcessService } from '../../electron/writing-process'

function createFakeProcess() {
  const proc = new EventEmitter() as any
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.exitCode = null
  return proc
}

describe('createWritingProcessService', () => {
  it('parses stderr events and clears runtime ownership on process exit', () => {
    const proc = createFakeProcess()
    const state = {
      activeWritingBookId: 'book-1',
      activeWritingRunId: '11111111-1111-4111-8111-111111111111',
      runtimeSyncBookId: 'book-1',
      runtimeSyncDir: '/book-1',
      ainovelProcess: proc,
      engineEvents: [],
      mainWindow: { isDestroyed: () => false, webContents: { send: vi.fn() } },
    }
    const runtimeSync = { stop: vi.fn(), syncNow: vi.fn() }
    const engineService = { release: vi.fn() }
    const onProcessExited = vi.fn()
    const service = createWritingProcessService({
      state,
      runtimeSync,
      engineService,
      log: { error: vi.fn() },
      onProcessExited,
    })

    service.attach(proc, 'test-writing', undefined, {
      bookId: 'book-1', runId: '11111111-1111-4111-8111-111111111111', runtimeDir: '/book-1',
    })
    proc.stderr.emit('data', Buffer.from('[12:34:56] [TOOL] 写入章节'))
    proc.emit('exit', 0)

    expect(state.engineEvents).toHaveLength(1)
    expect(state.engineEvents[0]).toMatchObject({ category: 'TOOL', summary: '写入章节' })
    expect(state.ainovelProcess).toBeNull()
    expect(runtimeSync.syncNow).toHaveBeenCalledWith({ bookId: 'book-1', runtimeDir: '/book-1' })
    expect(runtimeSync.stop).toHaveBeenCalledOnce()
    expect(engineService.release).toHaveBeenCalledWith(proc)
    expect(onProcessExited).toHaveBeenCalledWith(0, 'book-1', '11111111-1111-4111-8111-111111111111')
  })

  it('handles an error and exit only once', () => {
    const proc = createFakeProcess()
    const onProcessExited = vi.fn()
    const service = createWritingProcessService({
      state: { activeWritingBookId: 'book-2', runtimeSyncBookId: 'book-2', runtimeSyncDir: '/book-2', ainovelProcess: proc, engineEvents: [] },
      runtimeSync: { stop: vi.fn(), syncNow: vi.fn() },
      engineService: { release: vi.fn() },
      log: { error: vi.fn() },
      onProcessExited,
    })
    service.attach(proc, 'test-writing')

    proc.emit('error', new Error('spawn failed'))
    proc.emit('exit', 1)

    expect(onProcessExited).toHaveBeenCalledOnce()
    expect(onProcessExited).toHaveBeenCalledWith(-1, 'book-2', undefined)
  })

  it('compacts duplicate stderr events in exit logs', () => {
    const proc = createFakeProcess()
    const log = { error: vi.fn() }
    const service = createWritingProcessService({
      state: { activeWritingBookId: 'book-3', runtimeSyncBookId: 'book-3', runtimeSyncDir: '/book-3', ainovelProcess: proc, engineEvents: [] },
      runtimeSync: { stop: vi.fn(), syncNow: vi.fn() },
      engineService: { release: vi.fn() },
      log,
      onProcessExited: vi.fn(),
    })
    service.attach(proc, 'test-writing')

    proc.stderr.emit('data', Buffer.from(
      '[12:00:00] [TOOL] save_foundation\n'
      + '[12:00:01] [TOOL] save_foundation\n'
      + '[12:00:02] [TOOL] save_foundation\n',
    ))
    proc.emit('exit', 1)

    expect(log.error).toHaveBeenCalledWith('test-writing:exit', {
      code: 1,
      stderr: expect.stringContaining('[TOOL] save_foundation ×3'),
    })
  })

  it('does not clear or overwrite the runtime ownership of a newer process', () => {
    const old = createFakeProcess()
    const current = createFakeProcess()
    const runtimeSync = { stop: vi.fn(), syncNow: vi.fn() }
    const state = {
      activeWritingBookId: 'book-old', runtimeSyncBookId: 'book-old', runtimeSyncDir: '/old',
      ainovelProcess: old, engineEvents: [], lastWritingExitCode: null,
    }
    const service = createWritingProcessService({
      state, runtimeSync, engineService: { release: vi.fn() },
      log: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      onProcessExited: vi.fn(),
    })
    service.attach(old, 'old')
    Object.assign(state, {
      activeWritingBookId: 'book-new', runtimeSyncBookId: 'book-new', runtimeSyncDir: '/new',
      ainovelProcess: current,
    })
    old.emit('exit', 1)
    expect(state.ainovelProcess).toBe(current)
    expect(state.runtimeSyncBookId).toBe('book-new')
    expect(state.lastWritingExitCode).toBeNull()
    expect(runtimeSync.stop).not.toHaveBeenCalled()
    expect(runtimeSync.syncNow).toHaveBeenCalledWith({ bookId: 'book-old', runtimeDir: '/old' })
  })
})
