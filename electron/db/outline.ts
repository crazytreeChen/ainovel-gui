/**
 * 大纲/卷/弧/章节/草稿/计划
 */
import { cleanChapterTitle } from '../utils'
import type { ChapterVersion, OutlineSaveData } from '../../src/shared/workspace-save'
import { chapterSyncKey, outlineSyncKey, pendingOutlineFiles } from '../workspace-save'

export function mixinOutline(proto: any) {
  proto.saveBookOutline = function (bookId: string, data: OutlineSaveData) {
    this.database.transaction(() => {
      const files = new Set(pendingOutlineFiles(this, bookId))
      if (data.outline) {
        this.saveOutlineEntries(bookId, data.outline)
        files.add('outline')
      }
      if (data.layeredOutline) {
        const volumes = data.layeredOutline
        this.saveVolumes(bookId, volumes)
        this.saveArcs(bookId, volumes.flatMap(v => v.arcs.map(a => ({ ...a, volume_idx: v.index }))))
        this.saveArcChapters(bookId, volumes.flatMap(v =>
          v.arcs.flatMap(a => a.chapters.map(c => ({ ...c, volume_idx: v.index, arc_idx: a.index }))),
        ))
        files.add('layered_outline')
      }
      if (data.compass) {
        this.saveCompass(bookId, data.compass)
        files.add('compass')
      }
      if (data.premise !== undefined) {
        if (!this.updateBook(bookId, { premise: data.premise })) throw new Error('作品不存在')
        files.add('premise')
      }
      if (files.size) this.setConfig(outlineSyncKey(bookId), [...files])
    })()
  }

  proto.saveOutlineEntries = function (bookId: string, entries: any[]) {
    const del = this.database.prepare('DELETE FROM outline_entries WHERE book_id = ?')
    const ins = this.database.prepare('INSERT INTO outline_entries (book_id, chapter, title, core_event, hook, scenes) VALUES (?,?,?,?,?,?)')
    const tx = this.database.transaction(() => {
      del.run(bookId)
      for (const e of entries || []) {
        ins.run(bookId, e.chapter, e.title || '', e.core_event ?? e.coreEvent ?? '', e.hook || '', JSON.stringify(e.scenes || []))
      }
    })
    tx()
  }

  proto.getOutlineEntries = function (bookId: string) {
    const rows = this.database.prepare('SELECT * FROM outline_entries WHERE book_id = ? ORDER BY chapter').all(bookId)
    return rows.map((r: any) => ({ ...r, scenes: typeof r.scenes === 'string' ? JSON.parse(r.scenes) : r.scenes }))
  }

  proto.saveVolumes = function (bookId: string, volumes: any[]) {
    const del = this.database.prepare('DELETE FROM volumes WHERE book_id = ?')
    const ins = this.database.prepare('INSERT INTO volumes (book_id, idx, title, theme) VALUES (?,?,?,?)')
    const tx = this.database.transaction(() => {
      del.run(bookId)
      for (const v of volumes || []) ins.run(bookId, v.idx ?? v.index ?? 0, v.title || '', v.theme || '')
    })
    tx()
  }

  proto.getVolumes = function (bookId: string) {
    return this.database.prepare('SELECT * FROM volumes WHERE book_id = ? ORDER BY idx').all(bookId)
  }

  proto.saveArcs = function (bookId: string, arcs: any[]) {
    const del = this.database.prepare('DELETE FROM arcs WHERE book_id = ?')
    const ins = this.database.prepare('INSERT INTO arcs (book_id, volume_idx, idx, title, goal, estimated_chapters) VALUES (?,?,?,?,?,?)')
    const tx = this.database.transaction(() => {
      del.run(bookId)
      for (const a of arcs || []) ins.run(bookId, a.volume_idx ?? a.volumeIdx ?? 0, a.idx ?? a.index ?? 0, a.title || '', a.goal || '', a.estimated_chapters ?? a.estimatedChapters ?? 0)
    })
    tx()
  }

  proto.getArcs = function (bookId: string) {
    return this.database.prepare('SELECT * FROM arcs WHERE book_id = ? ORDER BY volume_idx, idx').all(bookId)
  }

  proto.saveArcChapters = function (bookId: string, chapters: any[]) {
    const del = this.database.prepare('DELETE FROM arc_chapters WHERE book_id = ?')
    const ins = this.database.prepare('INSERT INTO arc_chapters (book_id, volume_idx, arc_idx, chapter, title, core_event, hook, scenes) VALUES (?,?,?,?,?,?,?,?)')
    const tx = this.database.transaction(() => {
      del.run(bookId)
      for (const c of chapters || []) ins.run(bookId, c.volume_idx ?? c.volumeIdx ?? 0, c.arc_idx ?? c.arcIdx ?? 0, c.chapter ?? c.num ?? 0, c.title || '', c.core_event ?? c.coreEvent ?? '', c.hook || '', JSON.stringify(c.scenes || []))
    })
    tx()
  }

  proto.getArcChapters = function (bookId: string) {
    const rows = this.database.prepare('SELECT * FROM arc_chapters WHERE book_id = ? ORDER BY volume_idx, arc_idx, chapter').all(bookId)
    return rows.map((r: any) => {
      let scenes = r.scenes
      if (typeof scenes === 'string') {
        try { scenes = JSON.parse(scenes) } catch { scenes = [] }
      }
      return { ...r, scenes: Array.isArray(scenes) ? scenes : [] }
    })
  }

  proto.saveCompass = function (bookId: string, data: any) {
    const source = data || {}
    const endingDirection = source.ending_direction ?? source.endingDirection ?? ''
    const openThreads = source.open_threads ?? source.openThreads ?? []
    const estimatedScale = source.estimated_scale ?? source.estimatedScale ?? ''
    let lastUpdated = source.last_updated ?? source.lastUpdated
    if (lastUpdated === undefined || lastUpdated === null) {
      const existing = this.database.prepare('SELECT last_updated FROM compass WHERE book_id = ?').get(bookId) as any
      lastUpdated = existing?.last_updated || 0
    }
    this.database.prepare(`INSERT OR REPLACE INTO compass (book_id, ending_direction, open_threads, estimated_scale, last_updated) VALUES (?,?,?,?,?)`)
      .run(bookId, endingDirection || '', JSON.stringify(Array.isArray(openThreads) ? openThreads : []), estimatedScale || '', Number(lastUpdated) || 0)
  }

  proto.getCompass = function (bookId: string) {
    const row = this.database.prepare('SELECT * FROM compass WHERE book_id = ?').get(bookId) as any
    if (!row) return null
    let openThreads = row.open_threads
    if (typeof openThreads === 'string') {
      try { openThreads = JSON.parse(openThreads) } catch { openThreads = [] }
    }
    const threads = Array.isArray(openThreads) ? openThreads : []
    return {
      ...row,
      open_threads: threads,
      ending_direction: row.ending_direction || '',
      estimated_scale: row.estimated_scale || '',
      endingDirection: row.ending_direction || '',
      openThreads: threads,
      estimatedScale: row.estimated_scale || '',
      lastUpdated: row.last_updated || 0,
    }
  }

  proto.saveChapterVersion = function (bookId: string, num: number, version: ChapterVersion, content: string, title: string) {
    this.database.transaction(() => {
      if (version === 'draft') {
        this.saveDraft(bookId, num, content)
      } else {
        const existing = this.getChapter(bookId, num)
        this.saveChapter(bookId, num, content, title || existing?.title || '', existing?.status || 'draft')
      }
      this.setConfig(chapterSyncKey(bookId, num, version), true)
    })()
  }

  proto.saveChapter = function (bookId: string, num: number, content: string, title: string, status?: string) {
    const now = new Date().toISOString()
    const wc = content.trim() ? content.trim().length : 0
    const cleanTitle = cleanChapterTitle(title || '', num)
    // 引擎抓回的章节为终稿，前端手动保存视为草稿；显式传入则尊重
    const finalStatus = status || (content.trim() ? 'completed' : 'draft')
    // 先尝试 UPDATE，只有 (book_id, num) 不存在时才 INSERT
    // 避免 INSERT OR REPLACE 因自增主键导致重复行
    const upd = this.database.prepare(`UPDATE chapters SET title=?, content=?, word_count=?, status=?, updated_at=? WHERE book_id=? AND num=?`)
      .run(cleanTitle, content || '', wc, finalStatus, now, bookId, num)
    if (upd.changes === 0) {
      this.database.prepare(`INSERT INTO chapters (book_id, num, title, content, word_count, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
        .run(bookId, num, cleanTitle, content || '', wc, finalStatus, now, now)
    }
  }

  proto.getChapter = function (bookId: string, num: number) {
    const row = this.database.prepare('SELECT * FROM chapters WHERE book_id = ? AND num = ?').get(bookId, num) as any
    if (!row) return null
    const draft = this.getDraft(bookId, num)
    const plan = this.getChapterPlan(bookId, num)
    return { ...row, draft: draft?.content || '', plan }
  }

  proto.listChapters = function (bookId: string) {
    return this.database.prepare('SELECT num, title, word_count, status, updated_at FROM chapters WHERE book_id = ? ORDER BY num').all(bookId)
  }

  proto.saveDraft = function (bookId: string, num: number, content: string) {
    this.database.prepare(`INSERT OR REPLACE INTO drafts (book_id, num, content) VALUES (?,?,?)`).run(bookId, num, content || '')
  }

  proto.getDraft = function (bookId: string, num: number) {
    return this.database.prepare('SELECT * FROM drafts WHERE book_id = ? AND num = ?').get(bookId, num) || null
  }

  proto.saveChapterPlan = function (bookId: string, plan: any) {
    const ch = plan.chapter
    this.database.prepare(`INSERT OR REPLACE INTO chapter_plans (book_id, chapter, title, goal, conflict, hook, emotion_arc, notes, contract) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(bookId, ch, plan.title || '', plan.goal || '', plan.conflict || '', plan.hook || '', plan.emotion_arc || '', plan.notes || '', JSON.stringify(plan.contract || {}))
  }

  proto.getChapterPlan = function (bookId: string, chapter: number) {
    const row = this.database.prepare('SELECT * FROM chapter_plans WHERE book_id = ? AND chapter = ?').get(bookId, chapter) as any
    if (!row) return null
    return { ...row, contract: typeof row.contract === 'string' ? JSON.parse(row.contract) : row.contract }
  }
}
