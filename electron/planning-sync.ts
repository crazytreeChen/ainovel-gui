import { pendingOutlineFiles } from './workspace-save'

const { existsSync, readFileSync, readdirSync, statSync } = require('fs')
const { join } = require('path')

function createPlanningSync(log: any) {
  const fileMtimes: Record<string, string | number> = {}
  let plannedChapterTitles: string[] = []
  let plannedTitleByChapter = new Map<number, string>()

  function sync(bookDir: string, db: any, bookId: string) {
    if (!bookId || !bookDir) return
    log.debug('runtime-sync:planning-sync', { bookId })

    const planFiles: { key: string; path: string; save: (data: any) => void }[] = [
      { key: 'outline', path: join(bookDir, 'outline.json'), save: (data) => { if (data?.length) db.saveOutlineEntries(bookId, data) } },
      {
        key: 'layered_outline', path: join(bookDir, 'layered_outline.json'),
        save: (data) => {
          if (!data?.length) return
          const normalized = data.map((volume: any) => ({
            ...volume,
            idx: volume.idx ?? volume.index ?? 0,
            arcs: (volume.arcs || []).map((arc: any) => ({
              ...arc,
              idx: arc.idx ?? arc.index ?? 0,
              chapters: (arc.chapters || []).map((chapter: any) => ({ ...chapter, chapter: chapter.chapter ?? 0 })),
            })),
          }))
          db.saveVolumes(bookId, normalized)
          const allArcs: any[] = []
          const allChapters: any[] = []
          for (const volume of normalized) {
            for (const arc of volume.arcs || []) {
              allArcs.push({ volume_idx: volume.idx, idx: arc.idx, title: arc.title, goal: arc.goal, estimated_chapters: arc.estimatedChapters ?? arc.estimated_chapters ?? 0 })
              for (const chapter of arc.chapters || []) {
                allChapters.push({ volume_idx: volume.idx, arc_idx: arc.idx, chapter: chapter.chapter || 0, title: chapter.title, core_event: chapter.coreEvent ?? chapter.core_event ?? '', hook: chapter.hook || '', scenes: chapter.scenes || [] })
              }
            }
          }
          if (allArcs.length) db.saveArcs(bookId, allArcs)
          if (allChapters.length) db.saveArcChapters(bookId, allChapters)
          plannedChapterTitles = allChapters.map((chapter) => chapter.title || '')
          plannedTitleByChapter = new Map(allChapters.filter((chapter) => chapter.chapter > 0).map((chapter) => [chapter.chapter, chapter.title || '']))
          log.info('runtime-sync:plan 已提取预定章节标题', { bookId, count: plannedChapterTitles.length })
        },
      },
      { key: 'compass', path: join(bookDir, 'meta', 'compass.json'), save: (data) => { if (data) db.saveCompass(bookId, data) } },
      { key: 'characters', path: join(bookDir, 'characters.json'), save: (data) => { if (data?.length) db.saveCharacters(bookId, data) } },
      { key: 'cast', path: join(bookDir, 'meta', 'cast_ledger.json'), save: (data) => { if (data?.length) db.saveCastEntries(bookId, data) } },
      { key: 'timeline', path: join(bookDir, 'timeline.json'), save: (data) => { if (data?.length) db.saveTimelineEvents(bookId, data) } },
      { key: 'foreshadow', path: join(bookDir, 'foreshadow_ledger.json'), save: (data) => { if (data?.length) db.saveForeshadowEntries(bookId, data) } },
      { key: 'relationships', path: join(bookDir, 'relationship_state.json'), save: (data) => { if (data?.length) db.saveRelationshipEntries(bookId, data) } },
      { key: 'state_changes', path: join(bookDir, 'meta', 'state_changes.json'), save: (data) => { if (data?.length) db.saveStateChanges(bookId, data) } },
      { key: 'world_rules', path: join(bookDir, 'world_rules.json'), save: (data) => { if (data?.length) db.saveWorldRules(bookId, data) } },
      { key: 'style_rules', path: join(bookDir, 'meta', 'style_rules.json'), save: (data) => { if (data) db.saveStyleRules(bookId, data) } },
      { key: 'simulation_profile', path: join(bookDir, 'meta', 'simulation_profile.json'), save: (data) => { if (data) db.saveSimulationProfile(bookId, data) } },
      { key: 'user_rules', path: join(bookDir, 'meta', 'user_rules.json'), save: (data) => { if (data) db.saveUserRules(bookId, data) } },
    ]

    // GUI 已提交但未同步的文件不是最新版本，不能重新导入覆盖主库。
    const pending: ReadonlySet<string> = new Set(pendingOutlineFiles(db, bookId))
    for (const file of planFiles) {
      if (!pending.has(file.key)) syncJsonFile(file, bookDir, bookId)
    }
    syncReviews(bookDir, bookId, db)
    syncSummaries(bookDir, bookId, db)
    syncUserDirectives(bookDir, bookId, db)
  }

  function syncJsonFile(file: { key: string; path: string; save: (data: any) => void }, bookDir: string, bookId: string) {
    const cacheKey = `${bookDir}:${file.key}`
    try {
      if (!existsSync(file.path)) return
      const mtime = statSync(file.path).mtimeMs
      if (fileMtimes[cacheKey] === mtime) return
      file.save(JSON.parse(readFileSync(file.path, 'utf8')))
      fileMtimes[cacheKey] = mtime
      log.info('runtime-sync:plan', { key: file.key, bookId })
    } catch (error: any) {
      log.debug('runtime-sync:plan-skip', { key: file.key, error: error?.message || error })
    }
  }

  function syncDirectoryFiles(dir: string, cacheName: string, bookId: string, save: (rows: any[]) => void) {
    if (!existsSync(dir)) return
    const files = readdirSync(dir).filter((file: string) => file.endsWith('.json')).sort()
    if (!files.length) return
    const key = `${dir}:${cacheName}`
    const signature = files.map((file: string) => `${file}:${statSync(join(dir, file)).mtimeMs}`).join('|')
    if (fileMtimes[key] === signature) return
    const rows = files.map((file: string) => {
      try { return JSON.parse(readFileSync(join(dir, file), 'utf8')) } catch { return null }
    }).filter(Boolean)
    if (rows.length) save(rows)
    fileMtimes[key] = signature
    log.info('runtime-sync:plan', { key: cacheName, bookId, count: rows.length })
  }

  function syncReviews(bookDir: string, bookId: string, db: any) {
    try { syncDirectoryFiles(join(bookDir, 'reviews'), 'reviews', bookId, (rows) => db.saveReviews(bookId, rows)) }
    catch (error: any) { log.debug('runtime-sync:plan-skip', { key: 'reviews', error: error?.message || error }) }
  }

  function mapSummary(summary: any) {
    if (summary.chapter) return { type: 'chapter', ref_key: String(summary.chapter), summary: summary.summary || '', characters: summary.characters || [], key_events: summary.keyEvents || summary.key_events || [] }
    if (summary.arc !== undefined) return { type: 'arc', ref_key: `arc-v${String(summary.volume).padStart(2, '0')}a${String(summary.arc).padStart(2, '0')}`, summary: summary.summary || '', characters: [], key_events: summary.keyEvents || summary.key_events || [] }
    if (summary.volume && summary.arc === undefined) return { type: 'volume', ref_key: `vol-v${String(summary.volume).padStart(2, '0')}`, summary: summary.summary || '', characters: [], key_events: summary.keyEvents || summary.key_events || [] }
    return null
  }

  function syncSummaries(bookDir: string, bookId: string, db: any) {
    try {
      syncDirectoryFiles(join(bookDir, 'summaries'), 'summaries', bookId, (rows) => {
        const summaries = rows.map(mapSummary).filter(Boolean)
        if (summaries.length) db.saveSummaries(bookId, summaries)
      })
    } catch (error: any) { log.debug('runtime-sync:plan-skip', { key: 'summaries', error: error?.message || error }) }
  }

  function syncUserDirectives(bookDir: string, bookId: string, db: any) {
    const path = join(bookDir, 'meta', 'user_directives.json')
    const key = `${bookDir}:user_directives`
    try {
      if (!existsSync(path)) return
      const mtime = statSync(path).mtimeMs
      if (fileMtimes[key] === mtime) return
      const directives = JSON.parse(readFileSync(path, 'utf8'))
      if (directives?.length) db.saveUserDirectives(bookId, directives)
      fileMtimes[key] = mtime
      log.info('runtime-sync:plan', { key: 'user_directives', bookId })
    } catch (error: any) { log.debug('runtime-sync:plan-skip', { key: 'user_directives', error: error?.message || error }) }
  }

  function lookupTitle(chapter: number) {
    if (chapter <= 0) return ''
    return plannedTitleByChapter.get(chapter) || plannedChapterTitles[chapter - 1] || ''
  }

  function reset() {
    for (const key of Object.keys(fileMtimes)) delete fileMtimes[key]
    plannedChapterTitles = []
    plannedTitleByChapter.clear()
  }

  return { sync, lookupTitle, reset }
}

export { createPlanningSync }
module.exports = { createPlanningSync }
