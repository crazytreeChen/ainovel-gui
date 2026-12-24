import type { ChapterVersion, WorkspaceSaveResult } from '../../src/shared/workspace-save'
import { chapterSyncKey, flushOutlineFiles, isOutlineSaveData, pendingOutlineFiles } from '../workspace-save'
import { readChapterIndex } from '../chapter-index'

/**
 * 创作工作台数据 IPC（大纲/章节/角色/时间线/评审等）
 */
const { state, getDB, getEngineBinary, GUI_DATA_DIR } = require('../context')
const { createLogger } = require('../logger')
const { validateBookId } = require('../path-validator')
const { join } = require('path')
const { existsSync, mkdirSync, readFileSync, readdirSync } = require('fs')
const { atomicWriteFileSync } = require('../file-store')
const { resolveBookDir, readJson, readText, writeJson, writeText } = require('../book-store')
const { normalizeChapterMarkdown, getFirstMarkdownTitle, cleanChapterTitle } = require('../utils')
const { projectOutlineTimeline } = require('../timeline-projection')

const log = createLogger('ipc:workspace')

/** 异步 JSON 写入（不阻塞响应，用于导出格式兼容） */
function writeJSON(dir: string, rel: string, data: any) {
  try { rel.endsWith('.md') ? writeText(dir, rel, data) : writeJson(dir, rel, data) }
  catch (e: any) { log.error(`writeJSON:${rel}`, e) }
}

function getBookDirById(id: string) {
  try {
    validateBookId(id)
    const book = getDB().getBook(id)
    if (!book) return null
    return resolveBookDir(id, book?.workspace_dir, GUI_DATA_DIR)
  } catch (e: any) { log.error('getBookDirById', e) }
  return null
}

function readStoreJSONAt(dir: string, rel: string) {
  return readJson(dir, rel)
}

function readActiveStoreJSONAt(dir: string, rel: string) {
  const activeDir = resolveActiveStoreDir(dir)
  const active = readStoreJSONAt(activeDir, rel)
  if (active) return active
  if (activeDir !== dir) {
    const direct = readStoreJSONAt(dir, rel)
    if (direct) return direct
  }
  const outputDir = join(dir, 'output')
  if (!existsSync(outputDir)) return null
  try {
    for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(outputDir, entry.name)
      if (candidate === activeDir) continue
      const nested = readStoreJSONAt(candidate, rel)
      if (nested) return nested
    }
  } catch (e: any) { log.error('readActiveStoreJSONAt', e) }
  return null
}

const ROOT_STORE_MARKERS = [
  'outline.json', 'layered_outline.json', 'world_rules.json', 'characters.json',
  'timeline.json', 'foreshadow_ledger.json', 'relationship_state.json', 'premise.md', 'meta',
]

/** 解析引擎实际使用的存储根目录，兼容 output/novel 与旧版书籍根目录布局。 */
function resolveActiveStoreDir(dir: string) {
  const novelDir = join(dir, 'output', 'novel')
  if (existsSync(novelDir)) return novelDir
  const outputDir = join(dir, 'output')
  if (existsSync(outputDir)) {
    if (existsSync(join(outputDir, 'outline.json')) || existsSync(join(outputDir, 'meta')) || existsSync(join(outputDir, 'world_rules.json'))) {
      return outputDir
    }
    try {
      const dirs = readdirSync(outputDir, { withFileTypes: true }).filter((entry: any) => entry.isDirectory())
      const preferred = dirs.find((entry: any) =>
        existsSync(join(outputDir, entry.name, 'meta', 'progress.json')) ||
        existsSync(join(outputDir, entry.name, 'outline.json')))
      if (preferred) return join(outputDir, preferred.name)
      if (dirs.length) return join(outputDir, dirs[0].name)
    } catch (e: any) { log.error('resolveActiveStoreDir', e) }
    return novelDir
  }
  if (ROOT_STORE_MARKERS.some((name) => existsSync(join(dir, name)))) return dir
  return novelDir
}

function writeStoreJSON(dir: string, rel: string, data: any) {
  if (!dir) return
  writeJSON(resolveActiveStoreDir(dir), rel, data)
}

function readActiveFirstStoreJSONAt(dir: string, rels: string[]) {
  for (const rel of rels) {
    const data = readActiveStoreJSONAt(dir, rel)
    if (data) return data
  }
  return null
}

function normalizeRelationEntry(raw: any) {
  return {
    characterA: raw?.characterA ?? raw?.character_a ?? '',
    characterB: raw?.characterB ?? raw?.character_b ?? '',
    relation: raw?.relation ?? '',
    chapter: Number(raw?.chapter) || 0,
  }
}

function normalizeCastEntry(raw: any) {
  const aliases = Array.isArray(raw?.aliases) ? raw.aliases : []
  const appearanceChapters = Array.isArray(raw?.appearanceChapters)
    ? raw.appearanceChapters
    : Array.isArray(raw?.appearance_chapters) ? raw.appearance_chapters : []
  const appearanceCount = Number(raw?.appearanceCount ?? raw?.appearance_count ?? appearanceChapters.length) || 0
  return {
    name: raw?.name ?? '',
    aliases,
    briefRole: raw?.briefRole ?? raw?.brief_role ?? '',
    firstSeenChapter: Number(raw?.firstSeenChapter ?? raw?.first_seen_chapter ?? raw?.first_seen ?? 0) || 0,
    lastSeenChapter: Number(raw?.lastSeenChapter ?? raw?.last_seen_chapter ?? raw?.last_seen ?? 0) || 0,
    appearanceCount,
    appearanceChapters,
    promoted: !!raw?.promoted,
  }
}

function normalizeOutlineEntry(raw: any) {
  return {
    chapter: Number(raw?.chapter) || 0,
    title: raw?.title || '',
    coreEvent: raw?.coreEvent ?? raw?.core_event ?? '',
    hook: raw?.hook || '',
    scenes: Array.isArray(raw?.scenes) ? raw.scenes : [],
  }
}

function toStoreOutlineEntry(raw: any) {
  const entry = normalizeOutlineEntry(raw)
  return {
    chapter: entry.chapter,
    title: entry.title,
    core_event: entry.coreEvent,
    hook: entry.hook,
    scenes: entry.scenes,
  }
}

function normalizeOutlineArcs(raw: unknown) {
  if (!Array.isArray(raw)) return []
  return raw.map((arc) => ({
    index: Number(arc?.index ?? arc?.idx) || 0,
    title: arc?.title || '',
    goal: arc?.goal || '',
    estimatedChapters: Number(arc?.estimatedChapters ?? arc?.estimated_chapters ?? 0) || 0,
    chapters: (Array.isArray(arc?.chapters) ? arc.chapters : []).map(normalizeOutlineEntry),
  }))
}

function normalizeLayeredOutline(raw: any) {
  if (!Array.isArray(raw)) return []
  return raw.map((volume: any) => ({
    index: Number(volume?.index ?? volume?.idx) || 0,
    title: volume?.title || '',
    theme: volume?.theme || '',
    arcs: normalizeOutlineArcs(volume?.arcs),
  }))
}

function toStoreLayeredOutline(raw: any) {
  return normalizeLayeredOutline(raw).map((volume) => ({
    index: volume.index,
    title: volume.title,
    theme: volume.theme,
    arcs: volume.arcs.map((arc) => ({
      index: arc.index,
      title: arc.title,
      goal: arc.goal,
      estimated_chapters: arc.estimatedChapters,
      chapters: arc.chapters.map(toStoreOutlineEntry),
    })),
  }))
}

function normalizeCompass(raw: any) {
  if (!raw) return null
  const openThreads = raw.openThreads ?? raw.open_threads
  return {
    ...raw,
    endingDirection: raw.endingDirection ?? raw.ending_direction ?? '',
    openThreads: Array.isArray(openThreads) ? openThreads : [],
    estimatedScale: raw.estimatedScale ?? raw.estimated_scale ?? '',
    lastUpdated: Number(raw.lastUpdated ?? raw.last_updated ?? 0) || 0,
  }
}

function toStoreCompass(raw: any) {
  const compass = normalizeCompass(raw)
  if (!compass) return null
  return {
    ending_direction: compass.endingDirection,
    open_threads: compass.openThreads,
    estimated_scale: compass.estimatedScale,
    last_updated: compass.lastUpdated,
  }
}

function normalizeTimelineEvent(raw: any) {
  const event: any = {
    chapter: Number(raw?.chapter) || 0,
    time: raw?.time || '',
    event: raw?.event || '',
    characters: Array.isArray(raw?.characters) ? raw.characters : [],
  }
  if (raw?.planned) event.planned = true
  return event
}

function normalizeForeshadowEntry(raw: any) {
  return {
    id: raw?.id ?? '',
    description: raw?.description ?? '',
    plantedAt: Number(raw?.plantedAt ?? raw?.planted_at ?? 0) || 0,
    status: raw?.status || 'planted',
    resolvedAt: Number(raw?.resolvedAt ?? raw?.resolved_at ?? 0) || 0,
  }
}

function normalizeStateChange(raw: any) {
  return {
    chapter: Number(raw?.chapter) || 0,
    entity: raw?.entity || '',
    field: raw?.field || '',
    oldValue: raw?.oldValue ?? raw?.old_value ?? '',
    newValue: raw?.newValue ?? raw?.new_value ?? '',
    reason: raw?.reason || '',
  }
}

function normalizeSummaryEntry(raw: any, fallbackType?: string) {
  if (!raw) return null
  let type = raw.type || fallbackType || ''
  let refKey = raw.refKey ?? raw.ref_key
  if (raw.chapter) {
    type = type || 'chapter'
    refKey = refKey ?? String(raw.chapter)
  } else if (raw.arc !== undefined) {
    type = type || 'arc'
    refKey = refKey ?? `arc-v${String(raw.volume ?? 0).padStart(2, '0')}a${String(raw.arc).padStart(2, '0')}`
  } else if (raw.volume !== undefined) {
    type = type || 'volume'
    refKey = refKey ?? `vol-v${String(raw.volume).padStart(2, '0')}`
  }
  return {
    id: raw.id,
    type: type || 'chapter',
    refKey: String(refKey ?? ''),
    summary: raw.summary || '',
    characters: Array.isArray(raw.characters) ? raw.characters : [],
    keyEvents: Array.isArray(raw.keyEvents)
      ? raw.keyEvents
      : Array.isArray(raw.key_events) ? raw.key_events : [],
    title: raw.title || '',
  }
}

function normalizeWorldRule(raw: any) {
  const rule: any = {
    category: raw?.category || '',
    ruleText: raw?.ruleText ?? raw?.rule_text ?? raw?.rule ?? '',
    boundary: raw?.boundary || '',
  }
  if (raw?.id !== undefined) rule.id = raw.id
  return rule
}

function toStoreWorldRule(raw: any) {
  const rule = normalizeWorldRule(raw)
  return { category: rule.category, rule: rule.ruleText, boundary: rule.boundary }
}

function normalizeStyleRules(raw: any, existing?: any) {
  const source = raw || {}
  const base = existing || {}
  const dialogue = (Array.isArray(source.dialogue) ? source.dialogue : []).map((item: any) => {
    if (typeof item === 'string') {
      const text = item.trim()
      return text ? { name: '通用', rules: [text] } : null
    }
    if (item && typeof item === 'object') {
      const rawName = String(item.name || '').trim()
      const rules = (Array.isArray(item.rules) ? item.rules : typeof item.rules === 'string' ? [item.rules] : [])
        .map((rule: any) => String(rule).trim()).filter(Boolean)
      if (!rawName && rules.length === 0) return null
      return { name: rawName || '通用', rules }
    }
    return null
  }).filter(Boolean)
  return {
    volume: Number(source.volume ?? base.volume ?? 0) || 0,
    arc: Number(source.arc ?? base.arc ?? 0) || 0,
    prose: (Array.isArray(source.prose) ? source.prose : []).map((item: any) => String(item).trim()).filter(Boolean),
    dialogue,
    taboos: (Array.isArray(source.taboos) ? source.taboos : []).map((item: any) => String(item).trim()).filter(Boolean),
    updated_at: new Date().toISOString(),
  }
}

function readStoreTextAt(dir: string, rel: string) {
  const activeDir = resolveActiveStoreDir(dir)
  const active = readText(activeDir, rel)
  if (active !== null) return active
  return activeDir !== dir ? readText(dir, rel) : null
}

function mapAuditRow(row: any) {
  let data: any = {}
  try { data = JSON.parse(row.review_data || '{}') } catch { data = {} }
  return {
    chapter: row.chapter,
    reviewedAt: row.reviewed_at,
    contentHash: row.content_hash || '',
    review: data.review || {},
    issues: data.issues || [],
    strengths: data.strengths || [],
    suggestedTitle: data.suggested_title || '',
    correctedContent: data.corrected_content || '',
    missingIntroductions: data.missing_introductions || [],
    characterStateInconsistencies: data.character_state_inconsistencies || [],
    timelineGaps: data.timeline_gaps || [],
    droppedThreads: data.dropped_threads || [],
    needsRewrite: !!data.needs_rewrite,
    needsTrimming: !!data.needs_trimming,
    summary: data.summary || '',
    fixAppliedAt: data.fix_applied_at || '',
    appliedChanges: data.applied_changes || [],
  }
}

function hashContent(crypto: any, content: string) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex')
}

/** 获取书籍章节目录路径，兼容 chapters / output/novel/chapters / output/<novel>/chapters 结构 */
function getChaptersDir(bookId: string): string | null {
  const dir = getBookDirById(bookId)
  if (!dir) return null
  const directCandidates = [
    join(dir, 'chapters'),
    join(dir, 'output', 'novel', 'chapters'),
    join(dir, 'output', 'chapters'),
  ]
  for (const candidate of directCandidates) {
    if (existsSync(candidate)) return candidate
  }
  const outputDir = join(dir, 'output')
  if (!existsSync(outputDir)) return null
  try {
    for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(outputDir, entry.name, 'chapters')
      if (existsSync(candidate)) return candidate
    }
  } catch (e: any) { log.warn('getChaptersDir:scan', e?.message || e) }
  return null
}

function findChapterFile(chDir: string, num: number): string | null {
  const exact = join(chDir, `${String(num).padStart(2, '0')}.md`)
  if (existsSync(exact)) return exact
  try {
    const match = readdirSync(chDir).find((file: string) => file.endsWith('.md') && parseInt(file.replace(/\.md$/i, ''), 10) === num)
    return match ? join(chDir, match) : null
  } catch { return null }
}

function draftFilePath(dir: string, num: number, suffix: '.draft.md' | '.plan.json'): string {
  const name = `${String(num).padStart(2, '0')}${suffix}`
  const root = resolveActiveStoreDir(dir)
  const active = join(root, 'drafts', name)
  const legacy = join(dir, 'drafts', name)
  if (existsSync(active)) return active
  return existsSync(legacy) || (!existsSync(root) && existsSync(join(dir, 'drafts'))) ? legacy : active
}

/** 保留章节原有状态（引擎同步的新章节仍按默认逻辑处理） */
function saveChapterPreservingStatus(db: any, bookId: string, num: number, content: string, title: string) {
  let status: string | undefined
  try {
    const existing = db.getChapter(bookId, num)
    if (existing?.status) status = existing.status
  } catch {}
  db.saveChapter(bookId, num, content, title, status)
}

function readLayeredOutline(db: any, id: string) {
  const volumes = db.getVolumes(id)
  const arcs = db.getArcs(id)
  const chapters = db.getArcChapters(id)
  return normalizeLayeredOutline(volumes.map((v: { idx: number }) => ({
    ...v,
    arcs: arcs.filter((a: { volume_idx: number }) => a.volume_idx === v.idx).map((a: { idx: number }) => ({
      ...a,
      chapters: chapters.filter((c: { volume_idx: number; arc_idx: number }) => c.volume_idx === v.idx && c.arc_idx === a.idx),
    })),
  })))
}

function syncOutlineFiles(id: string, dir: string): WorkspaceSaveResult {
  try {
    const db = getDB()
    const root = resolveActiveStoreDir(dir)
    flushOutlineFiles(db, id, file => {
      switch (file) {
        case 'outline': writeJson(root, 'outline.json', db.getOutlineEntries(id).map(toStoreOutlineEntry)); break
        case 'layered_outline': writeJson(root, 'layered_outline.json', toStoreLayeredOutline(readLayeredOutline(db, id))); break
        case 'compass': writeJson(root, 'meta/compass.json', toStoreCompass(db.getCompass(id))); break
        case 'premise': writeText(root, 'premise.md', db.getBook(id).premise); break
      }
    })
    return { status: 'saved' }
  } catch (error) {
    log.error('save-book-outline:sync', error)
    return { status: 'sync-pending', message: '大纲已保存到主库，兼容文件待同步。请检查目录权限后重试同步。' }
  }
}

function register(ipcMain: Electron.IpcMain) {
  // ── 大纲 ──
  ipcMain.handle('get-book-outline', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    const dir = getBookDirById(id)
    if (!dir) return null
    const db = getDB()
    const pending = pendingOutlineFiles(db, id)
    let outline = db.getOutlineEntries(id)
    let layeredOutline = readLayeredOutline(db, id)
    let compass = db.getCompass(id)
    if (!outline?.length && !pending.includes('outline')) {
      outline = readActiveStoreJSONAt(dir, 'outline.json')
      try { if (outline?.length) db.saveOutlineEntries(id, outline) } catch (e: any) { log.error('get-outline:save', e) }
    }
    if (!layeredOutline.length && !pending.includes('layered_outline')) layeredOutline = normalizeLayeredOutline(readActiveStoreJSONAt(dir, 'layered_outline.json'))
    if (!compass && !pending.includes('compass')) {
      compass = readActiveFirstStoreJSONAt(dir, ['meta/compass.json', 'compass.json'])
      try { if (compass) db.saveCompass(id, compass) } catch (e: any) { log.error('get-outline:save-compass', e) }
    }
    const premise = (!pending.includes('premise') ? readStoreTextAt(dir, 'premise.md') : null) ?? db.getBook(id)?.premise ?? ''
    outline = (Array.isArray(outline) ? outline : []).map(normalizeOutlineEntry)
    compass = normalizeCompass(compass)
    return { outline, layeredOutline, compass, premise, syncPending: pending.length > 0 }
  })

  ipcMain.handle('save-book-outline', (_e: Electron.IpcMainInvokeEvent, id: string, data: unknown): WorkspaceSaveResult => {
    const dir = getBookDirById(id)
    if (!dir || !isOutlineSaveData(data)) return { status: 'failed', message: '作品或大纲数据无效，未保存' }
    try {
      getDB().saveBookOutline(id, data)
    } catch (error) {
      log.error('save-book-outline:sqlite', error)
      return { status: 'failed', message: '大纲未保存，数据库修改已取消' }
    }
    return syncOutlineFiles(id, dir)
  })

  ipcMain.handle('retry-book-outline-sync', (_e: Electron.IpcMainInvokeEvent, id: string): WorkspaceSaveResult => {
    const dir = getBookDirById(id)
    return dir ? syncOutlineFiles(id, dir) : { status: 'failed', message: '作品不存在或目录不可用' }
  })

  // ── 章节 ──
  ipcMain.handle('get-book-chapters', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    const dir = getBookDirById(id)
    if (!dir) return []
    const chDir = getChaptersDir(id)
    let dbRows: Array<{ num: number; title: string; word_count: number; status: string; updated_at: string }> = []
    try { dbRows = getDB().listChapters(id) || [] }
    catch (error) { log.warn('get-book-chapters:db-list', error) }
    if (chDir) {
      return readChapterIndex(chDir, dbRows, {
        onStale: (num, content, title, status) => getDB().saveChapter(id, num, content, title, status),
        warn: (stage, error) => log.warn(`get-chapters:${stage}`, error),
      })
    }
    return dbRows.map(c => ({ num: c.num, title: c.title || `第${c.num}章`, wordCount: c.word_count || 0, status: c.status || 'completed' }))
  })

  ipcMain.handle('get-book-chapter', async (_e: Electron.IpcMainInvokeEvent, id: string, num: number) => {
    if (!Number.isSafeInteger(num) || num < 1) throw new Error('章节号无效')
    const dir = getBookDirById(id)
    if (!dir) throw new Error('作品不存在或目录不可用')
    try {
      const db = getDB()
      const chapter = db.getChapter(id, num)
      const draftRow = db.getDraft(id, num)
      const pendingFinal = db.getConfig(chapterSyncKey(id, num, 'final')) === true
      const pendingDraft = db.getConfig(chapterSyncKey(id, num, 'draft')) === true
      let content: string | null = pendingFinal ? chapter?.content ?? null : null
      let draft: string | null = pendingDraft ? draftRow?.content ?? null : null
      let plan = null
      if (content === null) {
        const chDir = getChaptersDir(id)
        const file = chDir && findChapterFile(chDir, num)
        if (file) {
          try { content = readFileSync(file, 'utf8') }
          catch (error) { log.warn('get-book-chapter:file', error) }
        }
        if (content === null) content = chapter?.content ?? null
      }
      if (draft === null) {
        const file = draftFilePath(dir, num, '.draft.md')
        if (existsSync(file)) {
          try { draft = readFileSync(file, 'utf8') }
          catch (error) { log.warn('get-book-chapter:draft-file', error) }
        }
        if (draft === null) draft = draftRow?.content ?? null
      }
      const planFile = draftFilePath(dir, num, '.plan.json')
      if (existsSync(planFile)) {
        try { plan = JSON.parse(readFileSync(planFile, 'utf8')) }
        catch (error) { log.warn('get-book-chapter:plan-file', error) }
      }
      if (!plan) plan = chapter?.plan ?? db.getChapterPlan(id, num)
      if (content === null && draft === null && !plan) return null
      const versions: ChapterVersion[] = ['final', 'draft']
      const pendingSync = versions.filter(v => db.getConfig(chapterSyncKey(id, num, v)) === true)
      return { num, content: content ?? '', draft: draft ?? '', plan, title: chapter?.title || getFirstMarkdownTitle(content ?? ''), pendingSync }
    } catch (error) {
      log.error('get-book-chapter', error)
      throw new Error('读取章节失败，请重试')
    }
  })

  ipcMain.handle('save-book-chapter', (_e: Electron.IpcMainInvokeEvent, id: string, num: number, content: string, title?: string, version: ChapterVersion = 'final'): WorkspaceSaveResult => {
    if (!Number.isSafeInteger(num) || num < 1 || typeof content !== 'string' || (title !== undefined && typeof title !== 'string') ||
        (version !== 'draft' && version !== 'final')) return { status: 'failed', message: '章节保存参数无效' }
    const dir = getBookDirById(id)
    if (!dir) return { status: 'failed', message: '作品不存在或目录不可用' }
    const syncKey = chapterSyncKey(id, num, version)
    try {
      const db = getDB()
      db.saveChapterVersion(id, num, version, content, title || (version === 'final' ? getFirstMarkdownTitle(content) : ''))
    } catch (error) {
      log.error('save-book-chapter:sqlite', error)
      return { status: 'failed', message: '章节写入主库失败，请重试' }
    }
    try {
      if (version === 'draft') atomicWriteFileSync(draftFilePath(dir, num, '.draft.md'), content)
      else {
        const chDir = getChaptersDir(id) || join(resolveActiveStoreDir(dir), 'chapters')
        const file = findChapterFile(chDir, num) || join(chDir, `${String(num).padStart(2, '0')}.md`)
        atomicWriteFileSync(file, content)
      }
      getDB().database.prepare('DELETE FROM config WHERE key = ?').run(syncKey)
      return { status: 'saved' }
    } catch (error) {
      log.error('save-book-chapter:file', error)
      return { status: 'sync-pending', message: '章节已写入主库，但 Markdown 文件未同步，请检查目录权限后再次保存' }
    }
  })

  // ── 角色 ──
  ipcMain.handle('get-book-characters', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    const dir = getBookDirById(id)
    if (!dir) return []
    try {
      const chars = getDB().getCharacters(id)
      if (chars?.length) return chars
    } catch (e: any) { log.error('get-characters', e) }
    const chars = readActiveStoreJSONAt(dir, 'characters.json') || []
    try { if (chars.length) getDB().saveCharacters(id, chars) } catch (e: any) { log.error('get-characters:sync', e) }
    return chars
  })

  ipcMain.handle('save-book-characters', async (_e: Electron.IpcMainInvokeEvent, id: string, chars: any) => {
    const dir = getBookDirById(id)
    if (!dir) return false
    try { getDB().saveCharacters(id, chars) } catch (e: any) { log.error('save-characters', e) }
    // JSON 写用于导出格式兼容
    writeStoreJSON(dir, 'characters.json', chars)
    return true
  })

  // ── 时间线 ──
  ipcMain.handle('get-book-timeline', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    const dir = getBookDirById(id)
    if (!dir) return null
    const db = getDB()
    let timeline: any[] = []
    let foreshadow: any[] = []
    let relationships: any[] = []
    let stateChanges: any[] = []
    try {
      timeline = db.getTimelineEvents(id) || []
      foreshadow = db.getForeshadowEntries(id) || []
      relationships = (db.getRelationshipEntries(id) || []).map(normalizeRelationEntry)
      stateChanges = db.getStateChanges(id) || []
    } catch (e: any) { log.error('get-timeline:sqlite', e) }
    if (!timeline.length) timeline = readActiveStoreJSONAt(dir, 'timeline.json') || []
    if (!foreshadow.length) foreshadow = readActiveStoreJSONAt(dir, 'foreshadow_ledger.json') || []
    if (!relationships.length) relationships = (readActiveStoreJSONAt(dir, 'relationship_state.json') || []).map(normalizeRelationEntry)
    if (!stateChanges.length) stateChanges = readActiveStoreJSONAt(dir, 'meta/state_changes.json') || []
    timeline = (Array.isArray(timeline) ? timeline : []).map(normalizeTimelineEvent)
    foreshadow = (Array.isArray(foreshadow) ? foreshadow : []).map(normalizeForeshadowEntry)
    relationships = (Array.isArray(relationships) ? relationships : []).map(normalizeRelationEntry)
    stateChanges = (Array.isArray(stateChanges) ? stateChanges : []).map(normalizeStateChange)
    try {
      if (timeline.length) getDB().saveTimelineEvents(id, timeline)
      if (foreshadow.length) getDB().saveForeshadowEntries(id, foreshadow)
      if (relationships.length) getDB().saveRelationshipEntries(id, relationships)
      if (stateChanges.length) getDB().saveStateChanges(id, stateChanges)
    } catch (e: any) { log.error('get-timeline:sync', e) }
    if (!timeline.length) {
      let outline: any[] = []
      try { outline = db.getOutlineEntries(id) || [] } catch (e: any) { log.error('get-timeline:outline', e) }
      if (!outline.length) outline = readActiveStoreJSONAt(dir, 'outline.json') || []
      timeline = projectOutlineTimeline(outline)
    }
    return { timeline, foreshadow, relationships, stateChanges }
  })

  // ── 质量审查 ──
  ipcMain.handle('get-book-audits', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    try {
      const audits = getDB().getAuditedChapters(id) || []
      return audits.map(mapAuditRow)
    } catch (e: any) {
      log.error('get-book-audits', e)
      return []
    }
  })

  // ── 仿写画像 ──
  ipcMain.handle('get-simulation-profile', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    try {
      const row = getDB().getSimulationProfile(bookId)
      if (row) return row
    } catch (e: any) { log.error('get-sim-profile', e) }
    const dir = getBookDirById(bookId)
    if (!dir) return null
    const profile = readActiveFirstStoreJSONAt(dir, ['meta/simulation_profile.json', 'simulation_profile.json'])
    if (profile) { try { getDB().saveSimulationProfile(bookId, profile) } catch (e: any) { log.error('get-sim-profile:sync', e) }; return profile }
    return null
  })

  // ── 用户规则 ──
  ipcMain.handle('get-user-rules', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    // 内部转换函数
    const transform = (row: any) => {
      if (!row) return null
      const s = row.structured || {}
      const rawFatigue = s.fatigue_words ?? s.fatigueWords
      const fatigueWords = Array.isArray(rawFatigue)
        ? rawFatigue.filter((word: any) => typeof word === 'string' && word.trim()).map((word: string) => word.trim())
        : rawFatigue && typeof rawFatigue === 'object'
          ? Object.keys(rawFatigue).filter((word) => word.trim())
          : []
      const rawRange = s.chapter_words && typeof s.chapter_words === 'object'
        ? s.chapter_words
        : s.wordCountRange && typeof s.wordCountRange === 'object' ? s.wordCountRange : null
      return {
        rules: {
          forbiddenCharacters: Array.isArray(s.forbidden_chars) ? s.forbidden_chars : Array.isArray(s.forbiddenCharacters) ? s.forbiddenCharacters : [],
          forbiddenPhrases: Array.isArray(s.forbidden_phrases) ? s.forbidden_phrases : Array.isArray(s.forbiddenPhrases) ? s.forbiddenPhrases : [],
          wordCountRange: rawRange
            ? { min: Number(rawRange.min) || 0, max: Number(rawRange.max) || 0 }
            : { min: 0, max: 0 },
          fatigueWords,
          stylePreferences: row.preferences || '',
          tabooTopics: Array.isArray(s.tabooTopics) ? s.tabooTopics : Array.isArray(s.taboo_topics) ? s.taboo_topics : [],
          sources: Array.isArray(row.sources) ? row.sources : [],
          uncertain: Array.isArray(row.uncertain) ? row.uncertain : [],
        },
        directives: Array.isArray(row.directives) ? row.directives : [],
      }
    }
    try {
      const row = getDB().getUserRules(bookId)
      if (row) return transform(row)
    } catch (e: any) { log.error('get-user-rules:sqlite', e) }
    // JSON 回退（引擎写入 meta/user_rules.json）
    const json = dir ? readActiveFirstStoreJSONAt(dir, ['meta/user_rules.json', 'user_rules.json']) : null
    if (json) {
      try { getDB().saveUserRules(bookId, json) } catch (e: any) { log.error('get-user-rules:sync', e) }
      return transform(json)
    }
    return null
  })
  ipcMain.handle('save-user-rules', async (_e: Electron.IpcMainInvokeEvent, bookId: string, payload: any) => {
    const dir = getBookDirById(bookId)
    try {
      let existing: any = null
      try { existing = getDB().getUserRules(bookId) } catch (e: any) { log.error('get-user-rules:read-existing', e) }
      if (!existing && dir) existing = readActiveFirstStoreJSONAt(dir, ['meta/user_rules.json', 'user_rules.json'])
      const existingStructured = existing?.structured && typeof existing.structured === 'object' ? existing.structured : {}
      const existingFatigue = existingStructured.fatigue_words ?? existingStructured.fatigueWords
      const fatigueThresholds: Record<string, number> = {}
      if (Array.isArray(existingFatigue)) {
        for (const word of existingFatigue) {
          if (typeof word === 'string' && word.trim()) fatigueThresholds[word.trim()] = 1
        }
      } else if (existingFatigue && typeof existingFatigue === 'object') {
        for (const [word, limit] of Object.entries(existingFatigue)) {
          const value = Number(limit)
          if (word.trim() && value > 0) fatigueThresholds[word.trim()] = value
        }
      }
      const r = payload?.rules || {}
      const fatigueWords: Record<string, number> = {}
      for (const rawWord of Array.isArray(r.fatigueWords) ? r.fatigueWords : []) {
        const word = String(rawWord).trim()
        if (word) fatigueWords[word] = fatigueThresholds[word] || 1
      }
      const rawRange = r.wordCountRange && typeof r.wordCountRange === 'object' ? r.wordCountRange : null
      const structured: any = {
        ...existingStructured,
        forbidden_chars: Array.isArray(r.forbiddenCharacters) ? r.forbiddenCharacters : [],
        forbidden_phrases: Array.isArray(r.forbiddenPhrases) ? r.forbiddenPhrases : [],
        chapter_words: rawRange
          ? { min: Number(rawRange.min) || 0, max: Number(rawRange.max) || 0 }
          : { min: 0, max: 0 },
        fatigue_words: fatigueWords,
      }
      delete structured.fatigueWords
      const tabooTopics = Array.isArray(r.tabooTopics)
        ? r.tabooTopics
        : Array.isArray(existingStructured.tabooTopics)
          ? existingStructured.tabooTopics
          : Array.isArray(existingStructured.taboo_topics) ? existingStructured.taboo_topics : []
      structured.tabooTopics = tabooTopics
      delete structured.taboo_topics
      const dbPayload = {
        version: payload?.version ?? existing?.version ?? 1,
        status: payload?.status ?? existing?.status ?? 'ready',
        structured,
        preferences: typeof r.stylePreferences === 'string' ? r.stylePreferences : (existing?.preferences || ''),
        sources: Array.isArray(r.sources) ? r.sources : (Array.isArray(existing?.sources) ? existing.sources : []),
        uncertain: Array.isArray(r.uncertain) ? r.uncertain : (Array.isArray(existing?.uncertain) ? existing.uncertain : []),
      }
      getDB().saveUserRules(bookId, dbPayload)
      writeStoreJSON(dir, 'meta/user_rules.json', dbPayload)
      if (Array.isArray(payload?.directives)) {
        getDB().saveUserDirectives(bookId, payload.directives)
        writeStoreJSON(dir, 'meta/user_directives.json', payload.directives)
      }
      return true
    } catch (e: any) { log.error('save-user-rules', e); return false }
  })

  // ── 配角名册 ──
  ipcMain.handle('get-book-cast', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    try {
      const entries = getDB().getCastEntries(bookId)
      if (entries?.length) return entries.map(normalizeCastEntry)
    } catch (e: any) { log.error('get-cast:sqlite', e) }
    // JSON 回退（引擎写入 meta/cast_ledger.json）
    const rawEntries = dir ? (readActiveFirstStoreJSONAt(dir, ['meta/cast_ledger.json', 'cast_ledger.json']) || []) : []
    const entries = (Array.isArray(rawEntries) ? rawEntries : []).map(normalizeCastEntry)
    try { if (entries.length) getDB().saveCastEntries(bookId, entries) } catch (e: any) { log.error('get-cast:sync', e) }
    return entries
  })
  // ── 世界观/风格规则 ──
  ipcMain.handle('get-world-rules', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    let dbRules: any[] = []
    try {
      dbRules = (getDB().getWorldRules(bookId) || []).map(normalizeWorldRule)
    } catch (e: any) { log.error('get-world-rules:sqlite', e) }
    if (dbRules.length && dbRules.some((rule) => rule.ruleText.trim())) return dbRules
    const rawRules = dir ? readActiveStoreJSONAt(dir, 'world_rules.json') : null
    const jsonRules = (Array.isArray(rawRules) ? rawRules : []).map(normalizeWorldRule)
    if (jsonRules.length && jsonRules.some((rule) => rule.ruleText.trim())) {
      try { getDB().saveWorldRules(bookId, jsonRules) } catch (e: any) { log.error('get-world-rules:sync', e) }
      return jsonRules
    }
    return dbRules.length ? dbRules : jsonRules
  })
  ipcMain.handle('save-world-rules', async (_e: Electron.IpcMainInvokeEvent, bookId: string, rules: any) => {
    try {
      const dir = getBookDirById(bookId)
      const normalized = (Array.isArray(rules) ? rules : []).map(normalizeWorldRule)
      getDB().saveWorldRules(bookId, normalized)
      writeStoreJSON(dir, 'world_rules.json', normalized.map(toStoreWorldRule))
      return true
    }
    catch (e: any) { log.error('save-world-rules', e); return false }
  })
  ipcMain.handle('get-style-rules', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    try {
      const rules = getDB().getStyleRules(bookId)
      if (rules) return rules
    } catch (e: any) { log.error('get-style-rules:sqlite', e) }
    const rules = dir ? readActiveFirstStoreJSONAt(dir, ['meta/style_rules.json', 'style_rules.json']) : null
    if (rules) { try { getDB().saveStyleRules(bookId, rules) } catch (e: any) { log.error('get-style-rules:sync', e) } }
    return rules
  })
  ipcMain.handle('save-style-rules', async (_e: Electron.IpcMainInvokeEvent, bookId: string, rules: any) => {
    try {
      const dir = getBookDirById(bookId)
      let existing: any = null
      try { existing = getDB().getStyleRules(bookId) } catch (e: any) { log.error('get-style-rules:read-existing', e) }
      if (!existing && dir) existing = readActiveFirstStoreJSONAt(dir, ['meta/style_rules.json', 'style_rules.json'])
      const normalized = normalizeStyleRules(rules, existing)
      getDB().saveStyleRules(bookId, normalized)
      writeStoreJSON(dir, 'meta/style_rules.json', normalized)
      return true
    }
    catch (e: any) { log.error('save-style-rules', e); return false }
  })

  // ── 运行元/用量 ──
  ipcMain.handle('get-run-meta', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    const fileMeta = dir ? readActiveFirstStoreJSONAt(dir, ['meta/run.json', 'run.json']) : null
    if (fileMeta) {
      try { getDB().saveRunMeta(bookId, fileMeta) } catch (e: any) { log.error('get-run-meta:sync', e) }
      try { return getDB().getRunMeta(bookId) || fileMeta } catch { return fileMeta }
    }
    try {
      const meta = getDB().getRunMeta(bookId)
      if (meta) return meta
    } catch (e: any) { log.error('get-run-meta:sqlite', e) }
    return null
  })
  ipcMain.handle('get-usage-stats', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    const fileStats = dir ? readActiveFirstStoreJSONAt(dir, ['meta/usage.json', 'usage.json']) : null
    if (fileStats) {
      try {
        getDB().saveUsageStats(bookId, fileStats)
        return getDB().getUsageStats(bookId)
      } catch (e: any) { log.error('get-usage-stats:sync', e) }
      return fileStats
    }
    try {
      const stats = getDB().getUsageStats(bookId)
      if (stats) return stats
    } catch (e: any) { log.error('get-usage-stats:sqlite', e) }
    return null
  })
  // ── 摘要 ──
  ipcMain.handle('get-book-summaries', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    try {
      const summaries = getDB().getSummaries(bookId)
      if (summaries?.length) return summaries.map((s: any) => normalizeSummaryEntry(s)).filter(Boolean)
    } catch (e: any) { log.error('get-summaries:sqlite', e) }
    // JSON 回退：从 summaries/ 目录读取引擎命名格式文件
    if (!dir) return []
    const sumDir = join(resolveActiveStoreDir(dir), 'summaries')
    if (!existsSync(sumDir)) return []
    const files = readdirSync(sumDir)
      .filter((f: string) => /^\d+\.json$|^arc-v\d+a\d+\.json$|^vol-v\d+\.json$/.test(f))
      .sort()
    const summaries = files.map((file: string) => normalizeSummaryEntry(readStoreJSONAt(sumDir, file))).filter(Boolean)
    try { if (summaries.length) getDB().saveSummaries(bookId, summaries) } catch (e: any) { log.error('get-summaries:sync', e) }
    return summaries
  })
  // ── 用户指令 ──
  ipcMain.handle('get-user-directives', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    try {
      const directives = getDB().getUserDirectives(bookId)
      if (directives?.length) return directives
    } catch (e: any) { log.error('get-directives:sqlite', e) }
    const directives = dir ? (readActiveStoreJSONAt(dir, 'meta/user_directives.json') || []) : []
    try { if (directives.length) getDB().saveUserDirectives(bookId, directives) } catch (e: any) { log.error('get-directives:sync', e) }
    return directives
  })
  // ── 全局搜索 ──
  ipcMain.handle('search-book', async (_e: Electron.IpcMainInvokeEvent, bookId: string, query: string) => {
    const q = query.toLowerCase().trim()
    if (!q || q.length < 1) return { chapters: [], characters: [], events: [], outline: [] }
    try {
      const db = getDB()
      // 章节搜索
      const chapters = db.listChapters(bookId)
        .filter((ch: any) => (ch.title || '').toLowerCase().includes(q))
        .map((ch: any) => ({ type: 'chapter', num: ch.num, title: ch.title, match: ch.title }))
      // 角色搜索
      const characters = db.getCharacters(bookId)
        .filter((c: any) => (c.name || '').toLowerCase().includes(q) || (c.role || '').toLowerCase().includes(q))
        .map((c: any) => ({ type: 'character', name: c.name, role: c.role, match: c.name }))
      // 大纲搜索
      const outline = db.getOutlineEntries(bookId)
        .filter((o: any) => (o.title || '').toLowerCase().includes(q) || (o.core_event || '').toLowerCase().includes(q))
        .map((o: any) => ({ type: 'outline', chapter: o.chapter, title: o.title, match: o.title || o.core_event }))
      // 时间线事件搜索
      const events = db.getTimelineEvents(bookId)
        .filter((ev: any) => (ev.event || '').toLowerCase().includes(q))
        .map((ev: any) => ({ type: 'event', chapter: ev.chapter, event: ev.event, match: ev.event }))
      return { chapters, characters, events, outline }
    } catch (e: any) { log.error('search-book', e); return { chapters: [], characters: [], events: [], outline: [] } }
  })

  function collectTitleCleanPlan(bookId: string) {
    const chDir = getChaptersDir(bookId)
    if (!chDir) return { changes: [], total: 0, error: 'chapters dir not found' }
    const files = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
    const changes: any[] = []
    for (const file of files) {
      const num = parseInt(file.replace('.md', ''), 10)
      if (isNaN(num)) continue
      const filePath = join(chDir, file)
      const content = readFileSync(filePath, 'utf8')
      const firstLine = content.split('\n')[0] || ''
      const titleMatch = firstLine.match(/^#\s+(.+)/)
      if (!titleMatch) continue
      const oldTitle = titleMatch[1].trim()
      const newTitle = cleanChapterTitle(oldTitle, num)
      if (newTitle !== oldTitle) changes.push({ chapter: num, oldTitle, newTitle })
    }
    return { changes, total: files.length }
  }

  // ── 批量清洗章节标题 ──
  ipcMain.handle('preview-clean-titles', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => collectTitleCleanPlan(bookId))

  ipcMain.handle('batch-clean-titles', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const dir = getBookDirById(bookId)
    if (!dir) return { cleaned: 0, total: 0, error: 'book dir not found' }
    const db = getDB()
    const chDir = getChaptersDir(bookId)
    if (!chDir) return { cleaned: 0, total: 0, error: 'chapters dir not found' }
    const files = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
    let cleaned = 0
    for (const file of files) {
      const num = parseInt(file.replace('.md', ''), 10)
      if (isNaN(num)) continue
      const filePath = join(chDir, file)
      const content = readFileSync(filePath, 'utf8')
      const lines = content.split('\n')
      const firstLine = lines[0] || ''
      const titleMatch = firstLine.match(/^#\s+(.+)/)
      if (!titleMatch) continue
      const rawTitle = titleMatch[1].trim()
      const cleanTitle = cleanChapterTitle(rawTitle, num)
      if (cleanTitle !== rawTitle) {
        // 更新 markdown 文件首行
        lines[0] = `# ${cleanTitle}`
        const cleanedContent = lines.join('\n')
        atomicWriteFileSync(filePath, cleanedContent)
        // 更新 SQLite
        try { saveChapterPreservingStatus(db, bookId, num, cleanedContent, cleanTitle) } catch (e: any) { log.error('batch-clean:save', e) }
        cleaned++
      }
    }
    return { cleaned, total: files.length }
  })

  // ── 全书评审修复 Agent ──
  ipcMain.handle('batch-audit-book', async (_e: Electron.IpcMainInvokeEvent, bookId: string, apply: boolean = false, startChapter: number = 0, endChapter: number = 0, force: boolean = false) => {
    log.info(`batch-audit:start bookId=${bookId} apply=${apply} range=${startChapter}-${endChapter} force=${force}`)
    const dir = getBookDirById(bookId)
    if (!dir) return { success: false, error: '未找到书籍目录' }
    const db = getDB()
    const chDir = getChaptersDir(bookId)
    if (!chDir) return { success: false, error: '未找到章节目录' }

    // 重置取消标记
    state.auditCanceled = false

    // 读取 provider 配置
    let providerConfig: any
    try { providerConfig = db.getConfig('provider_config') } catch (e: any) { log.error('batch-audit:config', e) }
    if (!providerConfig) { log.error('batch-audit:no-provider-config'); return { success: false, error: '未配置 API Provider' } }
    const providerKey = providerConfig.provider || ''
    const model = providerConfig.model || ''
    if (!providerKey || !model) { log.error('batch-audit:no-provider-model', providerKey, model); return { success: false, error: '未配置写作 Provider/Model' } }
    const provider = providerConfig.providers?.[providerKey]
    const baseUrl = (provider?.base_url || '').replace(/\/+$/, '')
    if (!baseUrl) { log.error('batch-audit:no-base-url', providerKey); return { success: false, error: 'Provider Base URL 未设置' } }
    const { validateProviderUrlResolved, isLocalProviderUrl, providerFetch } = require('../provider-service')
    if (!provider?.api_key && !isLocalProviderUrl(baseUrl)) { log.error('batch-audit:no-api-key', providerKey); return { success: false, error: 'API Key 未设置' } }
    const apiUrl = baseUrl.includes('/chat/completions') ? baseUrl : baseUrl + '/chat/completions'
    const remoteApiUrl = await validateProviderUrlResolved(apiUrl)
    if (!remoteApiUrl) return { success: false, error: 'Provider URL 无效：公网地址需使用 HTTPS，本地或内网地址可使用 HTTP' }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (provider.api_key) headers['Authorization'] = 'Bearer ' + provider.api_key
    log.info(`batch-audit:provider ok key=${providerKey} model=${model}`)

    // 加载上下文：大纲 + 角色 + 时间线 + 伏笔 + 配角名册 + 状态变化
    let outline: any[] = []
    let characters: string[] = []
    let timelineEvents: any[] = []
    let foreshadowEntries: any[] = []
    let castEntries: any[] = []
    let stateChanges: any[] = []
    try {
      outline = db.getOutlineEntries(bookId) || []
      const chars = db.getCharacters(bookId) || []
      characters = chars.map((c: any) => `${c.name}（${c.role || '未知'}）`)
      timelineEvents = db.getTimelineEvents(bookId) || []
      foreshadowEntries = db.getForeshadowEntries(bookId) || []
      castEntries = db.getCastEntries(bookId) || []
      stateChanges = db.getStateChanges(bookId) || []
    } catch (e: any) { log.error('batch-audit:context', e) }
    log.info(`batch-audit:context loaded outline=${outline.length} chars=${characters.length} timeline=${timelineEvents.length} foreshadow=${foreshadowEntries.length} cast=${castEntries.length} state=${stateChanges.length}`)

    // 按章节构建状态变化索引 + 角色生死状态追踪
    const stateChangesByChapter = new Map<number, any[]>()
    // 角色最终状态快照（key=角色名，记录死亡/重伤等不可逆状态及所在章节）
    const charIrreversibleStates = new Map<string, { field: string; value: string; chapter: number }[]>()
    for (const sc of stateChanges) {
      const ch = sc.chapter || 0
      if (!stateChangesByChapter.has(ch)) stateChangesByChapter.set(ch, [])
      stateChangesByChapter.get(ch)!.push(sc)
      // 追踪不可逆状态变更（死亡/重伤/失踪/退场等）
      if (['status', '生死', '状态', 'health', 'hp', '生命'].includes(sc.field || '')) {
        if (!charIrreversibleStates.has(sc.entity)) charIrreversibleStates.set(sc.entity, [])
        charIrreversibleStates.get(sc.entity)!.push({ field: sc.field, value: sc.newValue ?? sc.new_value ?? '', chapter: ch })
      }
    }
    // 按章节构建时间线索引
    const timelineByChapter = new Map<number, any[]>()
    for (const ev of timelineEvents) {
      const ch = ev.chapter || 0
      if (!timelineByChapter.has(ch)) timelineByChapter.set(ch, [])
      timelineByChapter.get(ch)!.push(ev)
    }

    const files = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
    const fileByNum = new Map<number, string>()
    for (const f of files) {
      const n = parseInt(f.replace('.md', ''), 10)
      if (!isNaN(n) && !fileByNum.has(n)) fileByNum.set(n, f)
    }
    const chapterNums = Array.from(fileByNum.keys()).sort((a: number, b: number) => a - b)
    const rangeStart = startChapter > 0 ? startChapter : chapterNums[0] || 1
    const rangeEnd = endChapter > 0 ? endChapter : chapterNums[chapterNums.length - 1] || 9999
    const filteredNums = chapterNums.filter((n: number) => n >= rangeStart && n <= rangeEnd)
    const total = filteredNums.length
    const results: any[] = []
    const startTime = Date.now()
    log.info(`batch-audit:range chapters=${chapterNums.length} filtered=${total} range=${rangeStart}-${rangeEnd}`)

    // 加载已审查记录，跳过已审查（除非 force）
    const auditedChapters = new Map<number, any>()
    if (!force) {
      try {
        const audits = db.getAuditedChapters(bookId) || []
        for (const a of audits) auditedChapters.set(a.chapter, a)
      } catch (e: any) { log.error('batch-audit:load-audits', e) }
    }

    let prevAuditSummary = ''

    for (const [idx, num] of filteredNums.entries()) {
      // 检查取消标记
      if (state.auditCanceled) {
        results.push({ chapter: num, oldTitle: `第${num}章`, skipped: true, reason: '用户取消' })
        break
      }

      // 推送进度（在每一步开始前立即发送，即使用于已审查/跳过的章节）
      const elapsed = (Date.now() - startTime) / 1000
      const avgPerItem = idx > 0 ? elapsed / idx : 15
      const remaining = Math.round(avgPerItem * (total - idx))
      try {
        if (state.mainWindow && !state.mainWindow.isDestroyed()) {
          state.mainWindow.webContents.send('audit-progress', {
            current: idx + 1, total, chapter: num,
            elapsed: Math.round(elapsed),
            remaining,
          })
        }
      } catch (e: any) { /* window gone, ignore */ }

      const file = fileByNum.get(num) || `${num}.md`
      const filePath = join(chDir, file)
      const fullContent = readFileSync(filePath, 'utf8')
      const lines = fullContent.split('\n')
      const crypto = require('crypto')
      const contentHash = crypto.createHash('sha256').update(fullContent, 'utf8').digest('hex')

      // 内容哈希跳过：仅当内容未变更时才跳过
      if (auditedChapters.has(num)) {
        const existing = auditedChapters.get(num)
        if (existing.content_hash === contentHash) {
          log.info(`batch-audit:ch${num} skip (unchanged hash=${contentHash.slice(0,8)})`)
          results.push({
            ...mapAuditRow(existing),
            oldTitle: `第${num}章`, skipped: true, reason: '已审查',
          })
          continue
        }
        // 内容已变更，需要重审
        log.info(`batch-audit:chapter ${num} content changed, re-reviewing`)
      }
      const firstLine = lines[0] || ''
      const titleMatch = firstLine.match(/^#\s+(.+)/)
      const oldTitle = titleMatch ? titleMatch[1].trim() : `第${num}章`
      const bodyText = lines.slice(1).join('\n').trim()
      const wordCount = bodyText.length

      if (!bodyText) {
        results.push({ chapter: num, oldTitle, skipped: true, reason: '正文为空' })
        continue
      }

      // 查找对应大纲条目
      const outlineEntry = outline.find((o: any) => o.chapter === num)
      const outlineInfo = outlineEntry
        ? `标题: ${outlineEntry.title}\n核心事件: ${outlineEntry.core_event || '无'}\n钩子: ${outlineEntry.hook || '无'}`
        : '无对应大纲条目'

      // 本章时间线事件
      const chTimeline = timelineByChapter.get(num) || []
      const timelineInfo = chTimeline.length > 0
        ? chTimeline.map((t: any) => `${t.event}（${t.time || '时间未知'}）`).join('\n')
        : '无'

      // 本章伏笔
      const chForeshadow = foreshadowEntries.filter((f: any) => (f.plantedAt ?? f.planted_at) === num || (f.resolvedAt ?? f.resolved_at) === num)
      const foreshadowInfo = chForeshadow.length > 0
        ? chForeshadow.map((f: any) => `[${f.status}] ${f.description}（章${f.plantedAt ?? f.planted_at}→章${(f.resolvedAt ?? f.resolved_at) || '?'}）`).join('\n')
        : '无'

      // 本章角色状态变化
      const chStateChanges = stateChangesByChapter.get(num) || []
      const stateChangeInfo = chStateChanges.length > 0
        ? chStateChanges.map((s: any) => `${s.entity}: ${s.field} → ${s.newValue ?? s.new_value}（原: ${s.oldValue ?? s.old_value ?? '无'}，原因: ${s.reason || '未知'}）`).join('\n')
        : '无'

      // 至今为止已死亡/重伤/退场的角色（用于检测"死而复生"问题）
      const deadOrGoneChars: string[] = []
      for (const [name, states] of charIrreversibleStates) {
        const latest = states[states.length - 1]
        if (latest && ['死亡', '死', '战死', '陨落', '身亡', '退场', '失踪', '昏迷', '重伤'].some(k => (latest.value || '').includes(k))) {
          if (latest.chapter < num) deadOrGoneChars.push(`${name}（${latest.value}，第${latest.chapter}章）`)
        }
      }

      // 前一章末尾（衔接检查）
      let prevChapterEnding = ''
      if (num > 1) {
        const prevFile = fileByNum.get(num - 1)
        if (prevFile) {
          const prevContent = readFileSync(join(chDir, prevFile), 'utf8')
          const prevLines = prevContent.trim().split('\n')
          prevChapterEnding = prevLines.slice(-5).join('\n').slice(0, 500)
        }
      }

      // 前一章审查摘要（跨章上下文）
      if (!prevAuditSummary) {
        // 尝试从上一章加载已保存的审查摘要
        const prevAudit = db.getAuditSummary(bookId, num - 1)
        if (prevAudit?.summary) prevAuditSummary = `第${num-1}章审查结论: ${prevAudit.summary}`
      }

      // 取正文前 3000 字 + 后 1000 字评审用
      const reviewContent = bodyText.length > 4000
        ? bodyText.slice(0, 3000) + '\n\n...（中间省略）...\n\n' + bodyText.slice(-1000)
        : bodyText

      const prompt = `你是一个专业的小说质量评审与修复 Agent。请对本章做全面检查并输出修改建议。

## 章节信息
- 章号: 第 ${num} 章
- 当前标题: ${oldTitle}
- 字数: ${wordCount}
- 对应大纲: ${outlineInfo}

## 本章时间线事件
${timelineInfo}

## 本章关联伏笔
${foreshadowInfo}

## 本章角色状态变化
${stateChangeInfo}

## 之前已死亡/重伤/退场的角色（不应再出现于本章）
${deadOrGoneChars.length > 0 ? deadOrGoneChars.join('\n') : '无'}

## 前一章末尾（衔接参考）
${prevChapterEnding || '无（第一章）'}

## 前一章审查结论
${prevAuditSummary || '无'}

## 角色
${characters.join('\n') || '无'}

## 章节正文
${reviewContent}

## 评审维度（9 项）
1. **标题质量**：标题是否根据本章核心主题提炼、准确概括核心情节或情绪基调
2. **AI 味**：是否存在 AI 套句（"某种程度上""值得注意的是""不知为何"等）、机械排比、过度修饰
3. **节奏结构**：开头是否快速进入冲突/悬念、场景转换是否自然、章末是否有力
4. **大纲对齐**：正文是否与大纲条目一致（核心事件/钩子是否落地）
5. **字数合规**：是否在合理字数范围（短篇 1200-2500，中篇 2500-5000）
6. **内容跨度**：是否存在跨章节的情节跳跃、信息遗漏、与前文矛盾
7. **角色连续性**：是否存在未介绍就突然出现的角色/人名；已有角色是否保持了行为逻辑和身份一致性；**特别检查：已死亡/重伤/退场的角色是否在本章重新出现且未做任何交代（"死而复生"）**
8. **时间线一致性**：故事内时间是否连贯（无时间跳跃/倒叙无标记）、事件先后是否合理、与前章衔接是否自然
9. **情节线索管理**：伏笔是否有起有落，情节线索是否有头有尾，是否突然出现新设定或无故丢弃旧线索

## 输出格式

请严格按以下 JSON Schema 输出（各字段评分范围见下方说明），不要任何多余文字和 Markdown 代码块标记：

评分范围：
- corrected_content: 只有当 issues 不为空或有建议修改时，必须输出完整修正后的章节正文（含 Markdown 标题行）。没有修改时留空。不要省略此字段——有修改就必须输出完整正文。
- title_score / ai_flavor_score / pacing_score / outline_alignment_score / character_continuity_score / timeline_consistency_score / plot_thread_score: 1 到 10 的整数（10=最优）
- word_count_ok: true 或 false

{
  "review": {
    "title_score": 10,
    "ai_flavor_score": 10,
    "pacing_score": 10,
    "outline_alignment_score": 10,
    "word_count_ok": true,
    "character_continuity_score": 10,
    "timeline_consistency_score": 10,
    "plot_thread_score": 10
  },
  "issues": [],
  "strengths": [],
  "suggested_title": "",
  "needs_trimming": false,
  "trimming_suggestion": "",
  "needs_rewrite": false,
  "rewrite_reason": "",
  "missing_introductions": [],
  "character_state_inconsistencies": [],
  "timeline_gaps": [],
  "dropped_threads": [],
  "summary": "",
  "corrected_content": "完整的修正后章节正文，包含修正后的标题行和内容"
}
`
        log.info(`batch-audit:ch${num} reviewing wordCount=${wordCount}`)

      try {
        const resp = await providerFetch(remoteApiUrl.toString(), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.3,
            max_tokens: 4096,
            response_format: { type: 'json_object' },
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(60000),
        })
        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({}))
          results.push({ chapter: num, oldTitle, error: `HTTP ${resp.status}: ${errData?.error?.message || resp.statusText}` })
          continue
        }
        const data = await resp.json()
        const raw = data?.choices?.[0]?.message?.content || '{}'
        let parsed: any
        try { parsed = JSON.parse(raw) } catch { parsed = {} }
        log.info(`batch-audit:ch${num} api done title_score=${parsed?.review?.title_score || '?'} issues=${(parsed?.issues || []).length}`)

        const review = parsed.review || {}
        const issues = parsed.issues || []
        const suggestedTitle = parsed.suggested_title || ''
        const needsRewrite = parsed.needs_rewrite || false
        const needsTrimming = parsed.needs_trimming || false
        let applied: string[] = []

        // 应用修复：标题和正文统一合并后只写入一次，避免正文修复覆盖标题修复。
        // 目标标题优先级：AI 建议标题 > 大纲预定标题（首行非有效标题行时兜底回填）> 现有标题清洗归一。
        // 之前仅在 AI 主动返回 suggested_title 且 ≠ 当前标题时才改，导致首行是正文（无 # 标题行、
        // oldTitle 退化为「第N章」）的章节标题永远不被修复。现用大纲预定标题主动回填。
        let targetTitle = suggestedTitle || ''
        const cleanOld = cleanChapterTitle(oldTitle, num)
        if (!targetTitle && outlineEntry?.title && (!titleMatch || oldTitle === `第${num}章`)) {
          const cleanOutline = cleanChapterTitle(outlineEntry.title, num)
          if (cleanOutline && cleanOutline !== cleanOld) targetTitle = cleanOutline
        }
        if (!targetTitle && cleanOld !== oldTitle && titleMatch) {
          targetTitle = cleanOld
        }
        const correctedContent = parsed.corrected_content || ''
        let finalContent = fullContent
        if (correctedContent && correctedContent.trim() !== fullContent.trim()) finalContent = correctedContent
        if (targetTitle && targetTitle !== cleanOld) {
          const finalLines = finalContent.split('\n')
          if (/^#\s+/.test(finalLines[0] || '')) finalLines[0] = `# ${targetTitle}`
          else finalLines.unshift(`# ${targetTitle}`)
          finalContent = finalLines.join('\n')
          applied.push(`标题: "${oldTitle}" → "${targetTitle}"`)
        }
        if (finalContent !== fullContent) {
          if (apply) {
            atomicWriteFileSync(filePath, finalContent)
            try { saveChapterPreservingStatus(db, bookId, num, finalContent, targetTitle || oldTitle) } catch (e: any) { log.error('batch-audit:save-content', e) }
          }
          if (correctedContent && correctedContent.trim() !== fullContent.trim()) applied.push('正文修正')
        }

        results.push({
          chapter: num,
          oldTitle,
          newTitle: suggestedTitle || oldTitle,
          review,
          issues,
          strengths: parsed.strengths || [],
          missingIntroductions: parsed.missing_introductions || [],
          characterStateInconsistencies: parsed.character_state_inconsistencies || [],
          timelineGaps: parsed.timeline_gaps || [],
          droppedThreads: parsed.dropped_threads || [],
          applied,
          needsRewrite,
          needsTrimming,
          summary: parsed.summary || '',
          error: undefined,
        })

        // 保存审查结果到数据库
        try {
          db.saveAuditResult(bookId, num, {
            review,
            issues,
            strengths: parsed.strengths,
            suggested_title: suggestedTitle,
            corrected_content: correctedContent,
            missing_introductions: parsed.missing_introductions,
            character_state_inconsistencies: parsed.character_state_inconsistencies,
            timeline_gaps: parsed.timeline_gaps,
            dropped_threads: parsed.dropped_threads,
            needs_rewrite: needsRewrite,
            needs_trimming: needsTrimming,
            summary: parsed.summary,
          }, contentHash)
        } catch (e: any) { log.error('batch-audit:save', e) }
      } catch (e: any) {
        results.push({ chapter: num, oldTitle, error: e.message || '请求失败' })
      }
    }

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
    const skipped = results.filter(r => r.skipped).length
    const errors = results.filter(r => r.error).length
    log.info(`batch-audit:done total=${total} reviewed=${results.length - skipped - errors} skipped=${skipped} errors=${errors} elapsed=${elapsed}s`)

    return {
      success: true,
      canceled: state.auditCanceled,
      total,
      // 统计
      stats: (() => {
        const valid = results.filter(r => !r.error && !r.skipped && r.review)
        const contentFixCandidates = results.filter(r => r.applied?.includes('正文修正')).length
        const titleFixCandidates = results.filter(r => r.applied?.some((item: string) => item.startsWith('标题'))).length
        return {
          reviewed: valid.length,
          contentCorrected: contentFixCandidates,
          titleUpdated: titleFixCandidates,
          contentFixCandidates,
          titleFixCandidates,
          needsRewrite: results.filter(r => r.needsRewrite).length,
          needsTrimming: results.filter(r => r.needsTrimming).length,
          errors: results.filter(r => r.error).length,
          skipped: results.filter(r => r.skipped).length,
          avgTitleScore: +(valid.reduce((s, r) => s + (r.review.title_score || 0), 0) / (valid.length || 1)).toFixed(1),
          avgAiFlavorScore: +(valid.reduce((s, r) => s + (r.review.ai_flavor_score || 0), 0) / (valid.length || 1)).toFixed(1),
          avgPacingScore: +(valid.reduce((s, r) => s + (r.review.pacing_score || 0), 0) / (valid.length || 1)).toFixed(1),
          avgOutlineScore: +(valid.reduce((s, r) => s + (r.review.outline_alignment_score || 0), 0) / (valid.length || 1)).toFixed(1),
          avgCharContinuityScore: +(valid.reduce((s, r) => s + (r.review.character_continuity_score || 0), 0) / (valid.length || 1)).toFixed(1),
          avgTimelineScore: +(valid.reduce((s, r) => s + (r.review.timeline_consistency_score || 0), 0) / (valid.length || 1)).toFixed(1),
          avgPlotThreadScore: +(valid.reduce((s, r) => s + (r.review.plot_thread_score || 0), 0) / (valid.length || 1)).toFixed(1),
          totalMissingIntros: results.reduce((s, r) => s + (r.missingIntroductions?.length || 0), 0),
          totalCharStateInconsistencies: results.reduce((s, r) => s + (r.characterStateInconsistencies?.length || 0), 0),
          totalTimelineGaps: results.reduce((s, r) => s + (r.timelineGaps?.length || 0), 0),
          totalDroppedThreads: results.reduce((s, r) => s + (r.droppedThreads?.length || 0), 0),
        }
      })(),
      results,
    }
  })

  // ── 取消审查 ──
  ipcMain.handle('cancel-audit', async () => {
    state.auditCanceled = true
    return true
  })

  // ── 应用审查修复（不重新调用 LLM，直接从已保存的审查结果中读取并执行）──
  ipcMain.handle('batch-apply-fixes', async (_e: Electron.IpcMainInvokeEvent, bookId: string, chapters?: number[]) => {
    const db = getDB()
    const chDir = getChaptersDir(bookId)
    if (!chDir) return { success: false, error: '未找到章节目录' }

    const chFiles = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
    const chFileByNum = new Map<number, string>()
    for (const f of chFiles) {
      const n = parseInt(f.replace('.md', ''), 10)
      if (!isNaN(n) && !chFileByNum.has(n)) chFileByNum.set(n, f)
    }

    const selectedChapters = new Set((chapters || []).filter((num: number) => Number.isInteger(num) && num > 0))
    const audits = (db.getAuditedChapters(bookId) || [])
      .filter((audit: any) => selectedChapters.size === 0 || selectedChapters.has(audit.chapter))
    let titleUpdated = 0
    let contentFixed = 0
    const applied: any[] = []
    const skipped: any[] = []
    const crypto = require('crypto')

    function skip(chapter: number, reason: string, detail = '') {
      skipped.push({ chapter, reason, detail })
    }

    for (const audit of audits) {
      const num = audit.chapter
      let data: any = {}
      try { data = JSON.parse(audit.review_data || '{}') } catch { data = {} }
      if (data.fix_applied_at) {
        skip(num, 'already_applied', '修复已应用')
        continue
      }
      const suggestedTitle = data.suggested_title || ''
      const correctedContent = data.corrected_content || ''

      if (!suggestedTitle && !correctedContent) {
        skip(num, 'no_fix', '审查记录没有可应用修复')
        continue
      }

      const file = chFileByNum.get(num) || `${num}.md`
      const filePath = join(chDir, file)
      if (!existsSync(filePath)) {
        skip(num, 'missing_file', '章节文件不存在')
        continue
      }

      const originalContent = readFileSync(filePath, 'utf8')
      const currentHash = hashContent(crypto, originalContent)
      if (audit.content_hash && audit.content_hash !== currentHash) {
        skip(num, 'stale', '章节已在审查后变更')
        log.warn(`batch-apply:ch${num} skipped stale audit hash=${audit.content_hash.slice(0,8)} current=${currentHash.slice(0,8)}`)
        continue
      }
      const lines = originalContent.split('\n')
      const firstLine = lines[0] || ''
      const titleMatch = firstLine.match(/^#\s+(.+)/)
      const oldTitle = titleMatch ? titleMatch[1].trim() : ''
      const handledAt = new Date().toISOString()

      function markHandled(chapterChanges: any[], newContent: string) {
        try {
          db.saveAuditResult(bookId, num, {
            ...data,
            fix_applied_at: handledAt,
            applied_changes: chapterChanges,
          }, hashContent(crypto, newContent))
        } catch (e: any) { log.error('batch-apply:mark-handled', e) }
      }

      // 优先应用完整正文修复，避免标题和正文分别写入时互相覆盖。
      if (correctedContent) {
        const preferredTitle = suggestedTitle || getFirstMarkdownTitle(correctedContent) || oldTitle
        const normalizedContent = normalizeChapterMarkdown(correctedContent, preferredTitle, num)
        const correctedTitle = getFirstMarkdownTitle(normalizedContent) || preferredTitle
        const chapterChanges: any[] = []
        if (normalizedContent.trim() !== originalContent.trim()) {
          atomicWriteFileSync(filePath, normalizedContent)
          try { saveChapterPreservingStatus(db, bookId, num, normalizedContent, correctedTitle) } catch (e: any) { log.error('batch-apply:save-content', e) }
          contentFixed++
          chapterChanges.push({ chapter: num, type: 'content', oldTitle, newTitle: correctedTitle })
          if (correctedTitle !== oldTitle) {
            titleUpdated++
            chapterChanges.push({ chapter: num, type: 'title', oldTitle, newTitle: correctedTitle })
          }
          applied.push(...chapterChanges)
          markHandled(chapterChanges, normalizedContent)
          continue
        }

        markHandled([], originalContent)
        skip(num, 'unchanged', '修复建议与当前章节一致，已标记为已处理')
        continue
      }

      if (suggestedTitle && suggestedTitle !== oldTitle) {
        if (titleMatch) lines[0] = `# ${suggestedTitle}`
        else lines.unshift(`# ${suggestedTitle}`)
        const newContent = lines.join('\n')
        atomicWriteFileSync(filePath, newContent)
        try { saveChapterPreservingStatus(db, bookId, num, newContent, suggestedTitle) } catch (e: any) { log.error('batch-apply:save-title', e) }
        titleUpdated++
        applied.push({ chapter: num, type: 'title', oldTitle, newTitle: suggestedTitle })
      }

      const chapterChanges = applied.filter(item => item.chapter === num)
      if (chapterChanges.length) {
        markHandled(chapterChanges, readFileSync(filePath, 'utf8'))
      } else {
        markHandled([], originalContent)
        skip(num, 'unchanged', '修复建议与当前章节一致，已标记为已处理')
      }
    }

    const skipStats = skipped.reduce((acc: any, item: any) => {
      acc[item.reason] = (acc[item.reason] || 0) + 1
      return acc
    }, {})
    log.info(`batch-apply:done bookId=${bookId} titleUpdated=${titleUpdated} contentFixed=${contentFixed} skipped=${skipped.length}`)
    return { success: true, titleUpdated, contentFixed, skippedStale: skipStats.stale || 0, skipped, skipStats, applied }
  })
}

module.exports = { register }
