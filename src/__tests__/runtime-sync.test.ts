import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRuntimeSync } from '../../electron/runtime-sync'

const tempDirs: string[] = []

function setupRuntime(progress: Record<string, unknown>) {
  const bookDir = mkdtempSync(join(tmpdir(), 'ainovel-runtime-sync-'))
  tempDirs.push(bookDir)
  const chapterDir = join(bookDir, 'chapters')
  mkdirSync(chapterDir)
  writeFileSync(join(chapterDir, '01.md'), '# 开篇\n正文内容')
  const state = {
    runtimeSyncDir: bookDir,
    runtimeSyncBookId: 'book-1',
    mainWindow: { isDestroyed: () => false, webContents: { send: vi.fn() } },
    ainovelProcess: null,
  }
  const db = {
    database: { prepare: () => ({ run: vi.fn() }) },
    getBook: () => null,
    saveChapter: vi.fn(),
  }
  const onPlanningComplete = vi.fn()
  const sync = createRuntimeSync({
    state,
    getDB: () => db,
    findActiveBookDir: () => bookDir,
    readStoreJSON: () => progress,
    planningSync: { sync: vi.fn(), lookupTitle: () => '', reset: vi.fn() },
    log: { debug: vi.fn(), error: vi.fn() },
    onPlanningComplete,
  })
  return { sync, state, db, onPlanningComplete }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('createRuntimeSync', () => {
  it('syncs chapter content and pushes a runtime update', () => {
    const { sync, state, db } = setupRuntime({ phase: 'writing' })

    sync.syncNow()

    expect(db.saveChapter).toHaveBeenCalledWith('book-1', 1, '# 开篇\n正文内容', '开篇')
    expect(state.mainWindow.webContents.send).toHaveBeenCalledWith('runtime-update', expect.objectContaining({ type: 'sync' }))
  })

  it('emits planning-complete only after a planning phase transitions to writing', () => {
    const progress = { phase: 'outline' }
    const { sync, onPlanningComplete } = setupRuntime(progress)
    sync.syncNow()
    progress.phase = 'writing'

    sync.syncNow()

    expect(onPlanningComplete).toHaveBeenCalledOnce()
    expect(onPlanningComplete).toHaveBeenCalledWith('book-1')
  })
})
