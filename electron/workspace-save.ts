import type { ArcOutline, ChapterVersion, OutlineEntry, OutlineSaveData, StoryCompass, VolumeOutline } from '../src/shared/workspace-save'

export const outlineSyncKey = (id: string) => `outline_sync_pending:${id}`
export const chapterSyncKey = (id: string, num: number, version: ChapterVersion) => `chapter_sync_pending:${id}:${num}:${version}`
export type OutlineFile = 'outline' | 'layered_outline' | 'compass' | 'premise'

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}
function isEntry(value: unknown): value is OutlineEntry {
  return isRecord(value) && isIndex(value.chapter) && value.chapter > 0 && typeof value.title === 'string' &&
    typeof value.coreEvent === 'string' && typeof value.hook === 'string' && isTextList(value.scenes)
}
function isArc(value: unknown): value is ArcOutline {
  return isRecord(value) && isIndex(value.index) && typeof value.title === 'string' && typeof value.goal === 'string' &&
    (value.estimatedChapters === undefined || isIndex(value.estimatedChapters)) &&
    Array.isArray(value.chapters) && value.chapters.every(isEntry)
}
function isVolume(value: unknown): value is VolumeOutline {
  return isRecord(value) && isIndex(value.index) && typeof value.title === 'string' && typeof value.theme === 'string' &&
    Array.isArray(value.arcs) && value.arcs.every(isArc)
}
function isCompass(value: unknown): value is StoryCompass {
  return isRecord(value) && typeof value.endingDirection === 'string' && isTextList(value.openThreads) &&
    typeof value.estimatedScale === 'string' && isIndex(value.lastUpdated)
}
export function isOutlineSaveData(value: unknown): value is OutlineSaveData {
  return isRecord(value) && Object.keys(value).length > 0 && Object.entries(value).every(([key, field]) => {
    switch (key) {
      case 'outline': return Array.isArray(field) && field.every(isEntry)
      case 'layeredOutline': return Array.isArray(field) && field.every(isVolume)
      case 'compass': return field === null || isCompass(field)
      case 'premise': return typeof field === 'string'
      default: return false
    }
  })
}

export function pendingOutlineFiles(db: { getConfig(key: string): unknown }, id: string): OutlineFile[] {
  const value = db.getConfig(outlineSyncKey(id))
  if (value === null) return []
  if (!Array.isArray(value) || !value.every(v => v === 'outline' || v === 'layered_outline' || v === 'compass' || v === 'premise')) {
    throw new Error('大纲文件同步记录无效')
  }
  return value
}

export function flushOutlineFiles(
  db: { getConfig(key: string): unknown; database: { prepare(sql: string): { run(key: string): unknown } } },
  id: string, write: (file: OutlineFile) => void,
) {
  const files = pendingOutlineFiles(db, id)
  for (const file of files) write(file)
  if (files.length) db.database.prepare('DELETE FROM config WHERE key = ?').run(outlineSyncKey(id))
}
