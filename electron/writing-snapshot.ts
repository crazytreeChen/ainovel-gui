export {}

const { validateBookId } = require('./path-validator')

function createWritingSnapshotService({ state, getDB, findActiveBookDir, readStoreJSON, readStoreJSONAny, log }: any) {
function getBookForSnapshot(bookId?: string) {
  const db = getDB()
  if (bookId) {
    try { validateBookId(bookId) } catch { return null }
    return db.getBook(bookId) || null
  }
  if (state.activeWritingBookId) {
    const book = db.getBook(state.activeWritingBookId)
    if (book) return book
  }
  return null
}

function getBookRuntimeDir(bookId?: string) {
  const book = getBookForSnapshot(bookId)
  if (book?.id && state.activeWritingBookId && book.id === state.activeWritingBookId) {
    return findActiveBookDir(state.runtimeSyncDir || state.outputDir) || state.runtimeSyncDir || book.workspace_dir || null
  }
  return book?.workspace_dir || null
}

function createSnapshotHandler() {
  return async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const snap = createEmptySnapshot()
    const activeBook = getBookForSnapshot(bookId)
    const activeBookId = activeBook?.id || ''
    const isAlive = state.ainovelProcess !== null && state.ainovelProcess.exitCode === null && activeBookId === state.activeWritingBookId
    snap.runtimeState = isAlive ? 'running' : 'idle'
    snap.isRunning = isAlive
    snap.runId = isAlive ? state.activeWritingRunId || '' : ''
    try {
      if (activeBook) {
        snap.novelName = activeBook.name || ''; snap.style = activeBook.style || ''
        snap.phase = activeBook.phase || 'init'; snap.totalWordCount = activeBook.totalWordCount || 0; snap.completedCount = activeBook.completedCount || 0
      }
    } catch (e: any) { log.error('snapshot:book', e) }
    if (isAlive) { fillRunningSnapshot(snap, activeBookId) }
    else { fillDbSnapshot(snap, activeBookId) }
    try { if (activeBookId) applyUsageSnapshot(snap, getDB().getUsageStats(activeBookId)) } catch (e: any) { log.error('snapshot:usage', e) }
    snap.statusLabel = deriveStatusLabel(snap)
    fillFallbackData(snap, activeBookId)
    return snap
  }
}

function applyProgressSnapshot(snap: any, progress: any) {
  if (!progress) return
  const contextPercent = progress.context_percent ?? progress.contextPercent
  const contextTokens = progress.context_tokens ?? progress.contextTokens
  const contextWindow = progress.context_window ?? progress.contextWindow
  const cacheRead = progress.cache_read ?? progress.cacheRead ?? progress.cache_read_tokens
  const cacheWrite = progress.cache_write ?? progress.cacheWrite ?? progress.cache_write_tokens
  if (contextPercent !== undefined) snap.contextPercent = Number(contextPercent) || 0
  if (contextTokens !== undefined) snap.contextTokens = Number(contextTokens) || 0
  if (contextWindow !== undefined) snap.contextWindow = Number(contextWindow) || 0
  if (cacheRead !== undefined) snap.cacheReadTokens = Number(cacheRead) || 0
  if (cacheWrite !== undefined) snap.cacheWriteTokens = Number(cacheWrite) || 0
}

function applyUsageSnapshot(snap: any, usage: any) {
  if (!usage) return
  snap.totalInputTokens = usage.total_input || 0
  snap.totalOutputTokens = usage.total_output || 0
  snap.totalCostUSD = usage.total_cost || 0
  snap.totalSavedUSD = usage.total_saved || 0
  snap.cacheReadTokens = usage.cache_read || 0
  snap.cacheWriteTokens = usage.cache_write || 0
}

function syncRuntimeMetaAndUsage(bookId: string, snap: any) {
  if (!bookId) return
  const runtimeDir = getBookRuntimeDir(bookId)
  try {
    const meta = readStoreJSONAny(['run.json', 'meta/run.json'], runtimeDir || undefined)
    if (meta) getDB().saveRunMeta(bookId, meta)
  } catch (e: any) { log.error('snapshot:sync-run-meta', e) }
  try {
    const usage = readStoreJSONAny(['usage.json', 'meta/usage.json'], runtimeDir || undefined)
    if (usage) getDB().saveUsageStats(bookId, usage)
  } catch (e: any) { log.error('snapshot:sync-usage', e) }
  try {
    const meta = getDB().getRunMeta(bookId)
    if (meta) {
      snap.provider = meta.provider || snap.provider || ''
      snap.modelName = meta.model || snap.modelName || ''
      snap.pendingSteer = meta.pending_steer || snap.pendingSteer || ''
    }
  } catch (e: any) { log.error('snapshot:apply-run-meta', e) }
  try { applyUsageSnapshot(snap, getDB().getUsageStats(bookId)) } catch (e: any) { log.error('snapshot:apply-usage', e) }
}

function fillRunningSnapshot(snap: any, bookId: string) {
  const runtimeDir = getBookRuntimeDir(bookId)
  const progress = readStoreJSONAny(['progress.json', 'meta/progress.json'], runtimeDir || undefined)
  if (progress) {
    if (progress.novel_name) snap.novelName = progress.novel_name
    snap.phase = progress.phase || snap.phase; snap.flow = progress.flow || ''
    const completed = progress.completed_chapters || []
    snap.completedCount = completed.length > 0 ? completed.length : snap.completedCount
    snap.totalChapters = progress.total_chapters || 0; snap.totalWordCount = progress.total_word_count || snap.totalWordCount
    snap.inProgressChapter = progress.in_progress_chapter || 0; snap.currentChapter = progress.current_chapter || 0
    // pending_rewrites 可能是 []int 或 []PendingRewrite 对象数组，统一提取章节号
    const rawPending = progress.pending_rewrites || []
    snap.pendingRewrites = Array.isArray(rawPending)
      ? rawPending.map((p: any) => typeof p === 'object' ? p.chapter : p).filter((n: any) => typeof n === 'number' && n > 0)
      : []
    snap.rewriteReason = progress.rewrite_reason || ''
    snap.layered = progress.layered || false
    applyProgressSnapshot(snap, progress)
    if (progress.current_volume && progress.current_arc) snap.currentVolumeArc = `第${progress.current_volume}卷·第${progress.current_arc}弧`
    if (completed.length > 0) {
      const last = completed[completed.length - 1]; const wc = (progress.chapter_word_counts || {})[last] || ''
      snap.lastCommitSummary = `第${last}章 ${wc}字`
    }
  }

  // 补充大纲列表：优先从 DB chapters 表（由运行时同步器维护），合并 outline_entries
  try {
    if (bookId) {
      const dbChapters = getDB().listChapters(bookId)
      if (dbChapters?.length) {
        snap.outline = dbChapters.slice(-30).map((c: any) => ({
          chapter: c.num, title: c.title || `第${c.num}章`, coreEvent: '',
        }))
      }
      // 从 outline_entries 补充 coreEvent 和大纲独有条目
      const dbEntries = getDB().getOutlineEntries(bookId)
      if (dbEntries?.length) {
        const chMap = new Map<number, any>(snap.outline.map((o: any) => [o.chapter, o]))
        for (const e of dbEntries) {
          const ch = e.chapter || 0
          let existing = chMap.get(ch)
          if (existing) {
            if (e.core_event) existing.coreEvent = e.core_event
          } else {
            chMap.set(ch, { chapter: ch, title: e.title || '', coreEvent: e.core_event || '' })
          }
        }
        snap.outline = Array.from(chMap.values()).sort((a: any, b: any) => a.chapter - b.chapter).slice(-30)
      }
      // 如果 outline 为空（还未开始写章节），从分层大纲 arc_chapters 提取规划章节
      if (!snap.outline || snap.outline.length === 0) {
        const arcChs = getDB().getArcChapters(bookId)
        if (arcChs?.length) {
          snap.outline = arcChs.slice(-30).map((ac: any, idx: number) => ({
            chapter: idx + 1,
            title: ac.title || `第${idx + 1}章`,
            coreEvent: ac.core_event || '',
          }))
          snap.totalOutlineCount = arcChs.length
          snap.layered = true
        }
      }
      snap.totalOutlineCount = snap.outline.length
    }
  } catch (e: any) { log.error('fillRunningSnapshot:outline', e) }
  syncRuntimeMetaAndUsage(bookId, snap)
}

function fillDbSnapshot(snap: any, bookId: string) {
  try {
    if (!bookId) return
    try { const fullBook = getDB().getBook(bookId); if (fullBook?.premise) snap.premise = fullBook.premise.slice(0, 200) } catch (e: any) { log.error('snapshot:premise', e) }
    try { const chars = getDB().getCharacters(bookId); if (chars?.length) snap.characters = chars.map((c: any) => c.name + (c.role ? `（${c.role}）` : '')) } catch (e: any) { log.error('snapshot:chars', e) }
    try {
      const dbChapters = getDB().listChapters(bookId)
      if (dbChapters?.length) {
        snap.outline = dbChapters.slice(-30).map((c: any) => ({
          chapter: c.num, title: c.title || `第${c.num}章`, coreEvent: '',
        }))
      }
      const entries = getDB().getOutlineEntries(bookId)
      if (entries?.length) {
        const chMap = new Map<number, any>(snap.outline.map((o: any) => [o.chapter, o]))
        for (const e of entries) {
          const ch = e.chapter || 0
          const existing = chMap.get(ch)
          if (existing) { if (e.core_event) existing.coreEvent = e.core_event }
          else { chMap.set(ch, { chapter: ch, title: e.title || '', coreEvent: e.core_event || '' }) }
        }
        snap.outline = Array.from(chMap.values()).sort((a: any, b: any) => a.chapter - b.chapter).slice(-30)
      }
      // 如果 outline 为空，从分层大纲 arc_chapters 提取规划章节
      if (!snap.outline || snap.outline.length === 0) {
        const arcChs = getDB().getArcChapters(bookId)
        if (arcChs?.length) {
          snap.outline = arcChs.slice(-30).map((ac: any, idx: number) => ({
            chapter: idx + 1,
            title: ac.title || `第${idx + 1}章`,
            coreEvent: ac.core_event || '',
          }))
          snap.totalOutlineCount = arcChs.length
          snap.layered = true
        }
      }
      snap.totalOutlineCount = snap.outline.length
    } catch (e: any) { log.error('snapshot:outline', e) }
    try { const compass = getDB().getCompass(bookId); if (compass) { snap.compassDirection = compass.endingDirection || ''; snap.compassScale = compass.estimatedScale || '' } } catch (e: any) { log.error('snapshot:compass', e) }
    try { const reviews = getDB().getReviews(bookId); if (reviews?.length) { const last = reviews[reviews.length - 1]; snap.lastReviewSummary = last.summary ? `第${last.chapter}章: ${last.summary.slice(0, 80)}` : '' } } catch (e: any) { log.error('snapshot:reviews', e) }
    try { applyUsageSnapshot(snap, getDB().getUsageStats(bookId)) } catch (e: any) { log.error('snapshot:usage', e) }
    try { const meta = getDB().getRunMeta(bookId); if (meta) { snap.provider = meta.provider || ''; snap.modelName = meta.model || ''; snap.pendingSteer = meta.pending_steer || '' } } catch (e: any) { log.error('snapshot:meta', e) }
    try {
      const prog = getDB().database.prepare('SELECT * FROM progress WHERE book_id=?').get(bookId)
      if (prog) {
        snap.layered = !!prog.layered
        if (prog.total_chapters > 0) snap.totalChapters = prog.total_chapters
        snap.completedCount = (() => { try { return JSON.parse(prog.completed_chapters || '[]').length } catch { return 0 } })()
        snap.flow = prog.flow || snap.flow
        snap.inProgressChapter = prog.in_progress_chapter || 0
        snap.currentChapter = prog.current_chapter || 0
      }
    } catch (e: any) { log.error('snapshot:prog', e) }
    try {
      const runtimeDir = getBookRuntimeDir(bookId)
      const progress = readStoreJSONAny(['progress.json', 'meta/progress.json'], runtimeDir || undefined)
      applyProgressSnapshot(snap, progress)
    } catch (e: any) { log.error('snapshot:progress-json', e) }
    syncRuntimeMetaAndUsage(bookId, snap)
  } catch (e: any) { log.error('snapshot:db', e) }
}

function fillFallbackData(snap: any, bookId: string) {
  try {
    if (!bookId) return
    try { const fullBook = getDB().getBook(bookId); if (fullBook?.premise && !snap.premise) snap.premise = fullBook.premise.slice(0, 200) } catch (e: any) { log.error('snapshot:fallback-premise', e) }
    try { const chars = getDB().getCharacters(bookId); if (chars?.length && !snap.characters.length) snap.characters = chars.map((c: any) => c.name + (c.role ? `（${c.role}）` : '')) } catch (e: any) { log.error('snapshot:fallback-chars', e) }
    try { if (!snap.outline.length) {
      const dbChapters = getDB().listChapters(bookId)
      if (dbChapters?.length) {
        snap.outline = dbChapters.slice(-30).map((c: any) => ({ chapter: c.num, title: c.title || `第${c.num}章`, coreEvent: '' }))
      }
      const dbEntries = getDB().getOutlineEntries(bookId)
      if (dbEntries?.length) {
        const chMap = new Map<number, any>(snap.outline.map((o: any) => [o.chapter, o]))
        for (const e of dbEntries) {
          const ch = e.chapter || 0
          const existing = chMap.get(ch)
          if (existing) { if (e.core_event) existing.coreEvent = e.core_event }
          else { chMap.set(ch, { chapter: ch, title: e.title || '', coreEvent: e.core_event || '' }) }
        }
        snap.outline = Array.from(chMap.values()).sort((a: any, b: any) => a.chapter - b.chapter).slice(-30)
      }
      snap.totalOutlineCount = snap.outline.length
    } } catch (e: any) { log.error('snapshot:fallback-outline', e) }
    try { if (!snap.compassDirection) { const compass = getDB().getCompass(bookId); if (compass) { snap.compassDirection = compass.endingDirection || ''; snap.compassScale = compass.estimatedScale || '' } } } catch (e: any) { log.error('snapshot:fallback-compass', e) }
    try { if (!snap.lastReviewSummary) { const reviews = getDB().getReviews(bookId); if (reviews?.length) { const last = reviews[reviews.length - 1]; snap.lastReviewSummary = last.summary ? `第${last.chapter}章: ${last.summary.slice(0, 80)}` : '' } } } catch (e: any) { log.error('snapshot:fallback-review', e) }
    try { if (!snap.totalInputTokens && !snap.totalOutputTokens) applyUsageSnapshot(snap, getDB().getUsageStats(bookId)) } catch (e: any) { log.error('snapshot:fallback-usage', e) }
    try { const meta = getDB().getRunMeta(bookId); if (meta) { if (!snap.provider) snap.provider = meta.provider || ''; if (!snap.modelName) snap.modelName = meta.model || '' } } catch (e: any) { log.error('snapshot:fallback-meta', e) }
    try {
      const runtimeDir = getBookRuntimeDir(bookId)
      const progress = readStoreJSONAny(['progress.json', 'meta/progress.json'], runtimeDir || undefined)
      applyProgressSnapshot(snap, progress)
    } catch (e: any) { log.error('snapshot:fallback-progress-json', e) }
    syncRuntimeMetaAndUsage(bookId, snap)
  } catch (e: any) { log.error('snapshot:fallback', e) }
}

function createEmptySnapshot() {
  return {
    novelName: '', provider: '', modelName: '', style: '', phase: '', flow: '', runId: '', runtimeState: 'idle',
    isRunning: false, completedCount: 0, totalChapters: 0, totalWordCount: 0, inProgressChapter: 0,
    currentChapter: 0, pendingRewrites: [], rewriteReason: '', layered: false, currentVolumeArc: '',
    premise: '', outline: [], totalOutlineCount: 0, characters: [], compassDirection: '', compassScale: '',
    totalInputTokens: 0, totalOutputTokens: 0, totalCostUSD: 0, totalSavedUSD: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, contextPercent: 0, contextTokens: 0, contextWindow: 0,
    lastCommitSummary: '', lastReviewSummary: '', pendingSteer: '',
    statusLabel: 'READY', agents: [], recentSummaries: [],
  }
}

function deriveStatusLabel(snap: any) {
  if (snap.phase === 'complete') return 'COMPLETE'
  if (!snap.isRunning) return 'READY'
  if (snap.flow === 'reviewing') return 'REVIEW'
  if (snap.flow === 'rewriting') return 'REWRITE'
  return 'RUNNING'
}


  return { createSnapshotHandler }
}

export { createWritingSnapshotService }
module.exports = { createWritingSnapshotService }
