import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readChapterIndex } from '../../electron/chapter-index'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('readChapterIndex', () => {
  it('does not read chapter bodies when SQLite metadata is current', () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'ainovel-chapter-index-'))
    roots.push(root)
    const rows = Array.from({ length: 1000 }, (_, index) => {
      const num = index + 1
      fs.writeFileSync(join(root, `${String(num).padStart(4, '0')}.md`), `# 章节 ${num}\n正文`)
      return {
        num, title: `标题 ${num}`, word_count: 12, status: 'completed',
        updated_at: new Date(Date.now() + 60_000).toISOString(),
      }
    })
    const read = vi.spyOn(fs, 'readFileSync')
    const items = readChapterIndex(root, rows, { onStale: vi.fn(), warn: vi.fn() })
    expect(items).toHaveLength(1000)
    expect(read).not.toHaveBeenCalled()
  })
})
