import { describe, expect, it, vi } from 'vitest'
import { createWritingStartService } from '../../electron/writing-start'

function setup(existingPaths: string[] = ['/engine', '/workspace']) {
  const availablePaths = ['/engine', ...existingPaths]
  const state: any = { outputDir: '', configPath: '/config.json' }
  const proc = { pid: 42 }
  const engineService = { start: vi.fn(() => proc) }
  const writingProcess = { attach: vi.fn() }
  const runtimeSync = { start: vi.fn() }
  const mkdirSync = vi.fn((path: string) => { availablePaths.push(path) })
  const service = createWritingStartService({
    state,
    getDB: () => ({ getBook: () => ({ workspace_dir: '/workspace' }) }),
    getEngineBinary: () => '/engine',
    engineService,
    writingProcess,
    runtimeSync,
    existsSync: (path: string) => availablePaths.includes(path),
    mkdirSync,
    getDefaultDirectory: () => '/documents',
    log: { error: vi.fn(), debug: vi.fn(), info: vi.fn() },
    createRunId: () => '11111111-1111-4111-8111-111111111111',
  })
  return { state, service, engineService, writingProcess, runtimeSync, mkdirSync, proc }
}

describe('createWritingStartService', () => {
  it('binds runtime state, process lifecycle, and sync on start', () => {
    const { state, service, engineService, writingProcess, runtimeSync, proc } = setup()

    const started = service.start({ bookId: 'book-1', args: service.engineArgs(), label: 'start-writing' })

    expect(started).toBe(true)
    expect(state).toMatchObject({
      outputDir: '/workspace', activeWritingBookId: 'book-1',
      activeWritingRunId: '11111111-1111-4111-8111-111111111111',
      runtimeSyncBookId: 'book-1', runtimeSyncDir: '/workspace',
    })
    expect(engineService.start).toHaveBeenCalledWith('/engine', ['--headless', '--config', '/config.json'], '/workspace', expect.any(Object))
    expect(engineService.start.mock.calls[0][3]).toMatchObject({
      AINOVEL_LOG_ENABLED: expect.any(String),
      AINOVEL_LOG_LEVEL: expect.any(String),
    })
    expect(writingProcess.attach).toHaveBeenCalledWith(proc, 'start-writing', undefined, {
      bookId: 'book-1',
      runId: '11111111-1111-4111-8111-111111111111',
      runtimeDir: '/workspace',
    })
    expect(runtimeSync.start).toHaveBeenCalledOnce()
  })

  it('creates but does not resume when the work directory is missing', () => {
    const { service, engineService, mkdirSync } = setup([])

    const started = service.start({ bookId: 'book-1', args: [], label: 'resume-writing', createMissing: false })

    expect(started).toBe(false)
    expect(mkdirSync).toHaveBeenCalledWith('/workspace', { recursive: true })
    expect(engineService.start).not.toHaveBeenCalled()
  })

  it('normalizes nested output work directories when resuming', () => {
    const { service, engineService, state } = setup(['C:\\workspace', 'C:\\workspace\\output'])

    service.start({
      bookId: 'book-1', cwd: 'C:\\workspace\\output\\novel', args: [],
      label: 'resume-writing', normalizeOutput: true,
    })

    expect(engineService.start).toHaveBeenCalledWith('/engine', [], 'C:\\workspace', expect.any(Object))
    expect(state.outputDir).toBe('C:\\workspace')
  })

  it('clears runtime ownership when process creation throws', () => {
    const { service, state } = setup()
    const error = new Error('spawn failed')
    const failingService = createWritingStartService({
      state,
      getDB: () => ({ getBook: () => ({ workspace_dir: '/workspace' }) }),
      getEngineBinary: () => '/engine',
      engineService: { start: () => { throw error } },
      writingProcess: { attach: vi.fn() },
      runtimeSync: { start: vi.fn() },
      existsSync: (path: string) => ['/engine', '/workspace'].includes(path),
      mkdirSync: vi.fn(),
      getDefaultDirectory: () => '/documents',
      log: { error: vi.fn(), debug: vi.fn(), info: vi.fn() },
      createRunId: () => '11111111-1111-4111-8111-111111111111',
    })

    expect(failingService.start({ bookId: 'book-1', args: [], label: 'start-writing' })).toBe(false)
    expect(state).toMatchObject({ runtimeSyncBookId: '', runtimeSyncDir: '', activeWritingRunId: '', lastWritingExitCode: -1 })
  })
})
