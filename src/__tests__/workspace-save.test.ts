import { describe, expect, it, vi } from 'vitest'
import { mixinOutline } from '../../electron/db/outline'
import { chapterSyncKey, flushOutlineFiles, outlineSyncKey } from '../../electron/workspace-save'
import type { ChapterVersion, OutlineSaveData } from '../shared/workspace-save'

// 用可回滚的内存替身注入写入失败；不加载 Electron 原生数据库或真实作品。
interface BookDB {
  saveBookOutline(id: string, data: OutlineSaveData): void
  saveChapterVersion(id: string, num: number, version: ChapterVersion, text: string, title: string): void
}
class BookDB {
  rows = new Map<string, unknown>()
  database = {
    prepare: () => ({ run: (key: string) => this.rows.delete(key) }),
    transaction: (write: () => void) => () => {
      const before = new Map(this.rows)
      try { write() } catch (error) { this.rows = before; throw error }
    },
  }
  getConfig = (key: string) => this.rows.get(key) ?? null
  setConfig = (key: string, value: unknown) => this.rows.set(key, value)
  saveVolumes = (_id: string, data: unknown) => this.rows.set('volumes', data)
  saveArcs = (_id: string, data: unknown) => this.rows.set('arcs', data)
  saveArcChapters = vi.fn()
  saveDraft = (id: string, num: number, text: string) => this.rows.set(`draft:${id}:${num}`, text)
  saveChapter = vi.fn()
}
mixinOutline(BookDB.prototype)

describe('工作台保存', () => {
  it('弧章节写入失败时，卷和弧回到原值且不登记文件同步', () => {
    const db = new BookDB()
    db.rows.set('volumes', ['旧卷'])
    db.rows.set('arcs', ['旧弧'])
    db.saveArcChapters.mockImplementation(() => { throw new Error('弧章节写入失败') })
    expect(() => db.saveBookOutline('A', { layeredOutline: [] })).toThrow('弧章节写入失败')
    expect([...db.rows]).toEqual([['volumes', ['旧卷']], ['arcs', ['旧弧']]])
    db.saveArcChapters.mockReset()
    db.saveBookOutline('A', { layeredOutline: [] })
    expect(db.getConfig(outlineSyncKey('A'))).toEqual(['layered_outline'])
  })

  it('草稿保存不修改终稿、其他书或相邻章；清空草稿也是有效编辑', () => {
    const db = new BookDB()
    db.rows.set('draft:A:2', '第二章')
    db.rows.set('draft:B:1', '另一本书')
    db.saveChapterVersion('A', 1, 'draft', '修改后的草稿', '')
    expect(db.rows.get('draft:A:1')).toBe('修改后的草稿')
    db.saveChapterVersion('A', 1, 'draft', '', '')
    expect(db.rows.get('draft:A:1')).toBe('')
    expect(db.rows.get('draft:A:2')).toBe('第二章')
    expect(db.rows.get('draft:B:1')).toBe('另一本书')
    expect(db.saveChapter).not.toHaveBeenCalled()
    expect(db.getConfig(chapterSyncKey('A', 1, 'draft'))).toBe(true)
    expect(db.getConfig(chapterSyncKey('A', 1, 'final'))).toBeNull()
  })

  it('镜像失败后保留主库和待同步记录，重试只同步已提交数据', () => {
    const db = new BookDB()
    db.saveBookOutline('A', { layeredOutline: [] })
    expect(() => flushOutlineFiles(db, 'A', () => { throw new Error('目录只读') })).toThrow('目录只读')
    expect(db.getConfig(outlineSyncKey('A'))).toEqual(['layered_outline'])
    const write = vi.fn()
    flushOutlineFiles(db, 'A', write)
    expect(write).toHaveBeenCalledWith('layered_outline')
    expect(db.getConfig(outlineSyncKey('A'))).toBeNull()
    expect(db.saveArcChapters).toHaveBeenCalledOnce()
  })
})
