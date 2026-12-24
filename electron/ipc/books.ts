export {}

/**
 * 书籍管理 IPC 处理器
 */
const { state, getDB, GUI_DATA_DIR } = require('../context')
const { createLogger } = require('../logger')
const { validatePath, validateBookId } = require('../path-validator')
const { join } = require('path')
const { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, renameSync } = require('fs')

const log = createLogger('ipc:books')


function register(ipcMain: Electron.IpcMain) {
  ipcMain.handle('list-books', () => {
    try {
      return getDB().listBooks()
    } catch (e: any) { log.error('list-books', e); return [] }
  })

  ipcMain.handle('create-book', (_e: Electron.IpcMainInvokeEvent, name: string, style: string, phase: string, premise: string, tags: string) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('书籍名称不能为空')
    const bookName = name.trim().slice(0, 200)
    const pickText = (value: any, fallback = '') => typeof value === 'string' ? value.trim() : fallback
    const crypto = require('crypto')
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const book = {
      id,
      name: bookName,
      premise: pickText(premise),
      style: pickText(style, 'default') || 'default',
      planning_tier: 'short',
      phase: pickText(phase, 'init') || 'init',
      flow: 'writing',
      layered: false,
      total_word_count: 0,
      workspace_dir: null,
      tags: pickText(tags),
      created_at: now,
      updated_at: now,
      last_opened_at: now,
    }
    const bookDir = join(GUI_DATA_DIR, 'books', id)
    const dirExisted = existsSync(bookDir)
    if (!dirExisted) mkdirSync(bookDir, { recursive: true })
    try {
      getDB().createBook(book)
    } catch (e) {
      if (!dirExisted) {
        try { rmSync(bookDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {}
      }
      throw e
    }
    return { ...book, completedCount: 0, totalWordCount: 0 }
  })

  ipcMain.handle('delete-book', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    if (typeof id !== 'string') throw new Error('无效的书籍 ID')
    validateBookId(id)

    // 若正在写这本书，先停止内部引擎
    if (state.activeWritingBookId === id) {
      try {
        const { stopAinovelProcess } = require('./writing')
        if (typeof stopAinovelProcess === 'function') await stopAinovelProcess()
      } catch (e: any) { log.warn('delete-book:stop-engine', e?.message || e) }
      state.activeWritingBookId = ''
    }

    // 先把托管目录改名为临时目录，等数据库删除成功后再彻底清理；失败则还原目录
    const dir = join(GUI_DATA_DIR, 'books', id)
    const removed: string[] = []
    let tombstone = ''
    if (existsSync(dir)) {
      tombstone = `${dir}.deleting-${Date.now()}`
      try {
        renameSync(dir, tombstone)
      } catch (e: any) {
        const message = e?.message || String(e)
        log.error('delete-book:rename', message)
        throw new Error('删除书籍目录失败，数据库记录未删除: ' + message)
      }
    }

    try {
      getDB().deleteBook(id)
    } catch (e: any) {
      if (tombstone && existsSync(tombstone)) {
        try { renameSync(tombstone, dir) } catch (renameError: any) {
          log.error('delete-book:restore-dir', renameError?.message || renameError)
        }
      }
      throw e
    }

    if (tombstone) {
      try {
        rmSync(tombstone, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 })
        removed.push(dir)
        log.info('delete-book:removed-dir', dir)
      } catch (e: any) {
        const message = e?.message || String(e)
        log.error('delete-book:cleanup', message)
        return { ok: false, removed, errors: [`书籍记录已删除，但残留临时目录清理失败: ${tombstone}`] }
      }
    }

    return { ok: true, removed, errors: [] }
  })

  ipcMain.handle('get-book', (_e: Electron.IpcMainInvokeEvent, id: string) => {
    try {
      validateBookId(id)
      return getDB().getBook(id)
    } catch (e: any) { log.warn('get-book', e?.message || e); return null }
  })

  ipcMain.handle('update-book', (_e: Electron.IpcMainInvokeEvent, id: string, fields: Record<string, any>) => {
    try {
      validateBookId(id)
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false
      // workspace_dir 由主进程内部控制，禁止渲染进程通过编辑接口改写
      const safeFields = { ...fields }
      delete safeFields.workspace_dir
      return !!getDB().updateBook(id, safeFields)
    } catch (e: any) { log.error('update-book', e); return false }
  })

  ipcMain.handle('get-book-dir', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    validateBookId(id)
    try {
      const book = getDB().getBook(id)
      if (book?.workspace_dir) return validatePath(book.workspace_dir)
    } catch (e: any) { log.error('get-book-dir', e) }
    return join(GUI_DATA_DIR, 'books', id)
  })

  ipcMain.handle('get-gui-data-dir', async () => GUI_DATA_DIR)

  // ── 扫描/导入工作目录 ──
  ipcMain.handle('scan-workspace', async (_e: Electron.IpcMainInvokeEvent, dir: string) => {
    try {
      dir = validatePath(dir)
      const outputDirCheck = join(dir, 'output')
      if (!existsSync(outputDirCheck)) return null
      const progress = readStoreJSON(dir, 'meta/progress.json')
      const premiseRaw = readStoreText(dir, 'meta/premise.md')
      const bookJson = readStoreJSON(dir, 'book.json')
      let chapterCount = 0
      let chDir = join(dir, 'chapters')
      if (!existsSync(chDir)) chDir = join(dir, 'output', 'novel', 'chapters')
      if (existsSync(chDir)) chapterCount = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).length
      return {
        name: progress?.novelName || bookJson?.name || '',
        style: bookJson?.style || progress?.style || 'default',
        phase: progress?.phase || 'init', chapterCount,
        totalWordCount: progress?.totalWordCount || 0,
        premise: premiseRaw ? premiseRaw.slice(0, 200) : '',
        hasLayered: progress?.layered || false,
        hasCharacters: existsSync(join(dir, 'characters.json')),
        hasOutline: existsSync(join(dir, 'outline.json')),
      }
    } catch (e: any) { log.error('scan-workspace', e); return null }
  })

  ipcMain.handle('import-workspace', async (_e: Electron.IpcMainInvokeEvent, dir: string) => {
    // Full import logic - preserved from original main.ts
    let destDir = ''
    try {
      dir = validatePath(dir)
      const crypto = require('crypto')
      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const progress = readStoreJSON(dir, 'meta/progress.json')
      const bookJson = readStoreJSON(dir, 'book.json')
      const name = progress?.novelName || bookJson?.name || '未命名作品'
      const style = bookJson?.style || progress?.style || 'default'
      const phase = progress?.phase || 'init'
      // 始终落到托管目录 books/<新id>，删除时才能干净清掉
      destDir = join(GUI_DATA_DIR, 'books', id)
      if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true })
      try {
        require('fs').cpSync(dir, destDir, { recursive: true, force: true })
        log.info('import-workspace:copied', { from: dir, to: destDir })
      } catch (e: any) {
        log.error('import-workspace:copy', e)
        throw new Error('导入失败：无法复制到托管目录 ' + (e?.message || e))
      }
      const book = {
        id, name, premise: bookJson?.premise || '', style,
        planning_tier: bookJson?.planningTier || bookJson?.planning_tier || 'short',
        phase, flow: 'writing', layered: progress?.layered ? 1 : 0,
        total_word_count: progress?.totalWordCount || 0,
        workspace_dir: destDir,
        created_at: now, updated_at: now, last_opened_at: now,
      }
      getDB().createBook(book)
      // Sync data to SQLite
      const db = getDB()
      try {
        const outline = readStoreJSON(dir, 'outline.json')
        if (outline?.length) db.saveOutlineEntries(id, outline)
        const layered = readStoreJSON(dir, 'layered_outline.json')
        if (layered?.length) { db.saveVolumes(id, layered); syncArcs(db, id, layered) }
        const compass = readStoreJSON(dir, 'compass.json')
        if (compass) db.saveCompass(id, compass)
        const chars = readStoreJSON(dir, 'characters.json')
        if (chars?.length) db.saveCharacters(id, chars)
        // ... timeline, foreshadow, relationships, chapters, reviews, etc
        const timeline = readStoreJSON(dir, 'timeline.json')
        if (timeline?.length) db.saveTimelineEvents(id, timeline)
        const foreshadow = readStoreJSON(dir, 'foreshadow_ledger.json')
        if (foreshadow?.length) db.saveForeshadowEntries(id, foreshadow)
        const relations = readStoreJSON(dir, 'relationship_state.json')
        if (relations?.length) db.saveRelationshipEntries(id, relations)
        syncChapters(db, id, dir)
        syncReviews(db, id, dir)
        syncSummaries(db, id, dir)
        const simProfile = readStoreJSON(dir, 'simulation_profile.json')
        if (simProfile) db.saveSimulationProfile(id, simProfile)
        const userRules = readStoreJSON(dir, 'user_rules.json')
        if (userRules) db.saveUserRules(id, userRules)
        const userDirPath = join(dir, 'meta', 'user_directives.json')
        if (existsSync(userDirPath)) {
          try { const d: any = JSON.parse(readFileSync(userDirPath, 'utf8')); if (d.length) db.saveUserDirectives(id, d) } catch { }
        }
      } catch (e: any) { log.error('import-workspace:sync', e) }
      return { ...book, completedCount: progress?.completedChapters?.length || 0 }
    } catch (e: any) {
      if (destDir) {
        try { rmSync(destDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {}
      }
      log.error('import-workspace', e)
      return null
    }
  })
}

function readStoreJSON(baseDir: string, relativePath: string): any {
  const fullPath = join(baseDir, relativePath)
  if (!existsSync(fullPath)) return null
  try { return JSON.parse(readFileSync(fullPath, 'utf8')) } catch { return null }
}

function readStoreText(baseDir: string, relativePath: string): string | null {
  const fullPath = join(baseDir, relativePath)
  if (!existsSync(fullPath)) return null
  try { return readFileSync(fullPath, 'utf8') } catch { return null }
}

function syncArcs(db: any, id: string, volumes: any[]) {
  const allArcs: any[] = []; const allArcChapters: any[] = []
  for (const v of volumes) {
    for (const a of (v.arcs || [])) {
      allArcs.push({ volume_idx: v.index || v.idx || 0, idx: a.index || a.idx || 0, title: a.title, goal: a.goal, estimated_chapters: a.estimatedChapters || 0 })
      for (const ac of (a.chapters || [])) allArcChapters.push({ volume_idx: v.index || v.idx || 0, arc_idx: a.index || a.idx || 0, chapter: ac.chapter || 0, title: ac.title, core_event: ac.coreEvent || '', hook: ac.hook || '', scenes: ac.scenes || [] })
    }
  }
  if (allArcs.length) db.saveArcs(id, allArcs)
  if (allArcChapters.length) db.saveArcChapters(id, allArcChapters)
}

function syncChapters(db: any, id: string, dir: string) {
  let chDir = join(dir, 'chapters')
  if (!existsSync(chDir)) chDir = join(dir, 'output', 'novel', 'chapters')
  if (!existsSync(chDir)) return
  for (const file of readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()) {
    const num = parseInt(file.replace('.md', ''), 10)
    if (!isNaN(num)) {
      const content = readFileSync(join(chDir, file), 'utf8')
      const title = content.split('\n')[0]?.replace(/^#\s*/, '').trim() || `第${num}章`
      db.saveChapter(id, num, content, title)
    }
  }
}

function syncReviews(db: any, id: string, dir: string) {
  const reviewDir = join(dir, 'reviews')
  if (!existsSync(reviewDir)) return
  const revFiles = readdirSync(reviewDir).filter((f: string) => f.endsWith('.json'))
  const reviews = revFiles.map((f: string) => {
    try { return JSON.parse(readFileSync(join(reviewDir, f), 'utf8')) } catch { return null }
  }).filter(Boolean)
  if (reviews.length) db.saveReviews(id, reviews)
}

function syncSummaries(db: any, id: string, dir: string) {
  const summaryDir = join(dir, 'summaries')
  if (!existsSync(summaryDir)) return
  const files = readdirSync(summaryDir).filter((f: string) => f.endsWith('.json'))
  const summaries = files.map((f: string) => {
    try {
      const s: any = JSON.parse(readFileSync(join(summaryDir, f), 'utf8'))
      if (s.chapter) return { type: 'chapter', ref_key: String(s.chapter), summary: s.summary || '', characters: s.characters || [], key_events: s.keyEvents || s.key_events || [] }
      if (s.arc !== undefined) return { type: 'arc', ref_key: `arc-v${String(s.volume).padStart(2,'0')}a${String(s.arc).padStart(2,'0')}`, summary: s.summary || '', characters: [], key_events: s.keyEvents || s.key_events || [] }
      if (s.volume && s.arc === undefined) return { type: 'volume', ref_key: `vol-v${String(s.volume).padStart(2,'0')}`, summary: s.summary || '', characters: [], key_events: s.keyEvents || s.key_events || [] }
      return null
    } catch { return null }
  }).filter(Boolean)
  if (summaries.length) db.saveSummaries(id, summaries)
}

module.exports = { register }
