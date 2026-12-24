export interface ChapterIndexRow {
  num: number
  title: string
  word_count: number
  status: string
  updated_at: string
}
export interface ChapterIndexItem {
  num: number
  title: string
  wordCount: number
  status: string
}

const fs = require('fs')
const { join } = require('path')

export function readChapterIndex(
  dir: string,
  rows: ChapterIndexRow[],
  options: {
    preferredTitle?: (num: number) => string
    titleFromContent?: (content: string, num: number) => string
    onStale: (num: number, content: string, title: string, status: string) => void
    warn: (label: string, error: unknown) => void
  },
): ChapterIndexItem[] {
  const byNum = new Map(rows.map(row => [Number(row.num), row]))
  return fs.readdirSync(dir).filter((file: string) => file.endsWith('.md')).sort().map((file: string) => {
    const num = parseInt(file.replace(/\.md$/i, ''), 10)
    if (!Number.isSafeInteger(num) || num < 1) return null
    const fullPath = join(dir, file)
    const row = byNum.get(num)
    const updatedAt = row?.updated_at ? Date.parse(row.updated_at) : Number.NaN
    try {
      if (row && Number.isFinite(updatedAt) && fs.statSync(fullPath).mtimeMs <= updatedAt) {
        return { num, title: options.preferredTitle?.(num) || row.title || `第${num}章`, wordCount: row.word_count || 0, status: row.status || 'completed' }
      }
    } catch (error) {
      options.warn('stat', error)
    }
    try {
      const content = fs.readFileSync(fullPath, 'utf8')
      const firstLine = content.split('\n')[0] || ''
      const markdownTitle = options.titleFromContent?.(content, num) || firstLine.match(/^#\s+(.+)/)?.[1]?.trim() || `第${num}章`
      const title = options.preferredTitle?.(num) || markdownTitle
      const status = row?.status || 'completed'
      try { options.onStale(num, content, title, status) }
      catch (error) { options.warn('sync-db', error) }
      return { num, title, wordCount: content.length, status }
    } catch (error) {
      options.warn('read', error)
      return { num, title: options.preferredTitle?.(num) || row?.title || `第${num}章`, wordCount: row?.word_count || 0, status: row?.status || 'completed' }
    }
  }).filter((item: ChapterIndexItem | null): item is ChapterIndexItem => item !== null)
}
