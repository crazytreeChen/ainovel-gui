import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createPlanningSync } from '../../electron/planning-sync'

const tempDirs: string[] = []

function createBookDir() {
  const root = mkdtempSync(join(tmpdir(), 'ainovel-planning-sync-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'meta'), { recursive: true })
  return root
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('createPlanningSync', () => {
  it('syncs layered outline rows and resolves chapter titles', () => {
    const bookDir = createBookDir()
    writeFileSync(join(bookDir, 'layered_outline.json'), JSON.stringify([{
      index: 1,
      title: '第一卷',
      arcs: [{ index: 2, title: '起因', chapters: [{ chapter: 7, title: '雨夜来客' }] }],
    }]))
    const db = {
      getConfig: () => null,
      saveVolumes: vi.fn(), saveArcs: vi.fn(), saveArcChapters: vi.fn(),
    }
    const sync = createPlanningSync({ info: vi.fn(), debug: vi.fn() })

    sync.sync(bookDir, db, 'book-1')

    expect(db.saveVolumes).toHaveBeenCalledWith('book-1', expect.arrayContaining([
      expect.objectContaining({ idx: 1 }),
    ]))
    expect(db.saveArcs).toHaveBeenCalledWith('book-1', expect.arrayContaining([
      expect.objectContaining({ volume_idx: 1, idx: 2 }),
    ]))
    expect(sync.lookupTitle(7)).toBe('雨夜来客')
  })

  it('keeps file caches isolated between books and resets title state', () => {
    const firstBook = createBookDir()
    const secondBook = createBookDir()
    writeFileSync(join(firstBook, 'outline.json'), JSON.stringify([{ chapter: 1, title: 'A' }]))
    writeFileSync(join(secondBook, 'outline.json'), JSON.stringify([{ chapter: 1, title: 'B' }]))
    const db = { getConfig: () => null, saveOutlineEntries: vi.fn() }
    const sync = createPlanningSync({ info: vi.fn(), debug: vi.fn() })

    sync.sync(firstBook, db, 'book-1')
    sync.sync(secondBook, db, 'book-2')
    sync.reset()

    expect(db.saveOutlineEntries).toHaveBeenCalledTimes(2)
    expect(sync.lookupTitle(1)).toBe('')
  })

  it('does not import an outdated outline while the GUI mirror is pending', () => {
    const dir = createBookDir()
    writeFileSync(join(dir, 'outline.json'), JSON.stringify([{ chapter: 1, title: '旧标题' }]))
    const db = { getConfig: vi.fn().mockReturnValue(['outline']), saveOutlineEntries: vi.fn() }
    const sync = createPlanningSync({ info: vi.fn(), debug: vi.fn() })
    sync.sync(dir, db, 'book-1')
    expect(db.saveOutlineEntries).not.toHaveBeenCalled()
    db.getConfig.mockReturnValue(null)
    sync.sync(dir, db, 'book-1')
    expect(db.saveOutlineEntries).toHaveBeenCalledOnce()
  })
})
