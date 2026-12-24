import { chapterSyncKey } from './workspace-save'

function createRuntimeSync({ state, getDB, findActiveBookDir, readStoreJSON, planningSync, log, onPlanningComplete }: any) {
  let timer: ReturnType<typeof setInterval> | null = null
  let active = false
  let chapterMtimes: Record<string, number> = {}
  let draftMtimes: Record<string, number> = {}
  const lastPhaseByBook = new Map<string, string>()

  function start() {
    if (active) return
    active = true
    log.info('runtime-sync:start', { bookId: state.runtimeSyncBookId || '', dir: state.runtimeSyncDir || '' })
    try { syncNow() } catch (error: any) { log.error('runtime-sync:immediate', error) }
    timer = setInterval(syncNow, 10000)
  }

  function stop() {
    if (active) log.info('runtime-sync:stop', { bookId: state.runtimeSyncBookId || '' })
    active = false
    if (timer) clearInterval(timer)
    timer = null
    chapterMtimes = {}
    draftMtimes = {}
    lastPhaseByBook.clear()
    planningSync.reset()
  }

  function syncChapters(bookDir: string, bookId: string, db: any) {
    const { existsSync, readFileSync, readdirSync, statSync } = require('fs')
    const { join } = require('path')
    const chapterDir = join(bookDir, 'chapters')
    if (!existsSync(chapterDir)) return
    try {
      const files = readdirSync(chapterDir).filter((file: string) => file.endsWith('.md')).sort()
      const currentPaths = new Set(files.map((file: string) => join(chapterDir, file)))
      for (const file of files) {
        const filePath = join(chapterDir, file)
        const mtime = statSync(filePath).mtimeMs
        if (chapterMtimes[filePath] === mtime) continue
        const chapter = parseInt(file.replace('.md', ''), 10)
        if (Number.isNaN(chapter)) continue
        if (db.getConfig(chapterSyncKey(bookId, chapter, 'final')) === true) continue
        const content = readFileSync(filePath, 'utf8')
        const planned = planningSync.lookupTitle(chapter)
        const firstLine = content.split('\n')[0]?.replace(/^#\s*/, '').trim() || ''
        const title = planned || (firstLine && !firstLineLooksLikeContent(firstLine) ? firstLine : `第${chapter}章`)
        db.saveChapter(bookId, chapter, content, title)
        if (planned && planned !== firstLine) log.debug('runtime-sync:chapters 使用预定标题', { chapter, planned, firstLine })
        chapterMtimes[filePath] = mtime
      }
      for (const path of Object.keys(chapterMtimes)) if (!currentPaths.has(path)) delete chapterMtimes[path]
    } catch (error: any) { log.error('runtime-sync:chapters', error) }
  }

  function syncDrafts(bookDir: string, bookId: string, db: any) {
    const { existsSync, readFileSync, readdirSync, statSync } = require('fs')
    const { join } = require('path')
    const draftDir = join(bookDir, 'drafts')
    if (!existsSync(draftDir)) return
    try {
      const files = readdirSync(draftDir)
      for (const file of files) {
        const filePath = join(draftDir, file)
        const mtime = statSync(filePath).mtimeMs
        if (draftMtimes[filePath] === mtime) continue
        if (file.endsWith('.draft.md')) {
          const chapter = parseInt(file.replace('.draft.md', ''), 10)
          if (Number.isNaN(chapter) || db.getConfig(chapterSyncKey(bookId, chapter, 'draft')) === true) continue
          db.saveDraft(bookId, chapter, readFileSync(filePath, 'utf8'))
        } else if (file.endsWith('.plan.json')) {
          try { db.saveChapterPlan(bookId, JSON.parse(readFileSync(filePath, 'utf8'))) }
          catch { continue }
        } else continue
        draftMtimes[filePath] = mtime
      }
    } catch (error: any) { log.debug('runtime-sync:drafts', error?.message || error) }
  }

  function saveProgress(bookId: string, progress: any, db: any) {
    const completed = JSON.stringify(progress.completed_chapters || [])
    const wordCounts = JSON.stringify(progress.chapter_word_counts || {})
    db.database.prepare(`INSERT OR REPLACE INTO progress
      (book_id, novel_name, phase, current_chapter, total_chapters, completed_chapters,
       total_word_count, chapter_word_counts, in_progress_chapter, flow,
       pending_rewrites, rewrite_reason, current_volume, current_arc, layered,
       reopened_from_complete, strand_history, hook_history)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      bookId, progress.novel_name || '', progress.phase || 'init', progress.current_chapter || 0,
      progress.total_chapters || 0, completed, progress.total_word_count || 0, wordCounts,
      progress.in_progress_chapter || 0, progress.flow || 'writing',
      JSON.stringify(progress.pending_rewrites || []), progress.rewrite_reason || '',
      progress.current_volume || 0, progress.current_arc || 0, progress.layered ? 1 : 0,
      progress.reopened_from_complete ? 1 : 0, JSON.stringify(progress.strand_history || []),
      JSON.stringify(progress.hook_history || []),
    )
    const book = db.getBook(bookId)
    if (progress.novel_name && book && book.name !== progress.novel_name) db.updateBook(bookId, { name: progress.novel_name })
  }

  function syncProgress(runtimeDir: string, bookId: string, db: any) {
    try {
      const progress = readStoreJSON('meta/progress.json', runtimeDir)
      if (!progress) return
      saveProgress(bookId, progress, db)
      const nextPhase = String(progress.phase || '')
      const lastPhase = lastPhaseByBook.get(bookId) || ''
      if (nextPhase !== lastPhase) {
        log.info('runtime-sync:phase', { bookId, from: lastPhase || 'none', to: nextPhase || 'none', flow: progress.flow || '', chapter: progress.current_chapter || 0 })
      }
      const previousPhaseWasPlanning = ['init', 'premise', 'outline'].includes(lastPhase)
      if (progress.phase === 'writing' && previousPhaseWasPlanning &&
          state.runtimeSyncBookId === bookId && state.runtimeSyncDir === runtimeDir) onPlanningComplete(bookId)
      lastPhaseByBook.set(bookId, nextPhase)
    } catch (error: any) { log.error('runtime-sync:progress', error) }
  }

  function syncNow(target?: { bookId: string; runtimeDir: string }) {
    const runtimeDir = target?.runtimeDir || state.runtimeSyncDir
    const bookId = target?.bookId || state.runtimeSyncBookId
    if (!runtimeDir || !bookId) return
    const bookDir = findActiveBookDir(runtimeDir)
    if (!bookDir) return
    const db = getDB()
    try { planningSync.sync(bookDir, db, bookId) }
    catch (error: any) { log.error('runtime-sync:planning', error) }
    syncChapters(bookDir, bookId, db)
    syncDrafts(bookDir, bookId, db)
    syncProgress(runtimeDir, bookId, db)
    try {
      if (state.runtimeSyncBookId === bookId && state.runtimeSyncDir === runtimeDir &&
          state.mainWindow && !state.mainWindow.isDestroyed()) {
        state.mainWindow.webContents.send('runtime-update', { type: 'sync', timestamp: Date.now() })
      }
    } catch (error: any) { log.error('runtime-sync:push', error) }
  }

  function resetPhase() { lastPhaseByBook.clear() }

  return { start, stop, syncNow, resetPhase }
}

function firstLineLooksLikeContent(text: string) {
  if (!text) return false
  if (/[。！？]$/.test(text)) return true
  return text.length > 14 && /[，。！？、；：]/.test(text)
}

export { createRuntimeSync }
module.exports = { createRuntimeSync }
