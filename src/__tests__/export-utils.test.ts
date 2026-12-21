import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { createUniqueExportDirectory, sanitizeExportName } from '../../electron/export-utils'

let tempDirectory = ''

afterEach(() => {
  if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true })
  tempDirectory = ''
})

describe('sanitizeExportName', () => {
  it('removes path syntax and invalid filename characters', () => {
    const safeName = sanitizeExportName('../../outside\\folder:name')

    expect(safeName).not.toMatch(/[<>:"/\\|?*\x00-\x1f]/)
    expect(safeName).not.toContain('..')
  })

  it('handles empty names and Windows reserved device names', () => {
    expect(sanitizeExportName('...')).toBe('未命名')
    expect(sanitizeExportName('CON')).toBe('_CON')
    expect(sanitizeExportName('nul.txt')).toBe('_nul.txt')
  })

  it('limits long Unicode names without splitting surrogate pairs', () => {
    const safeName = sanitizeExportName('书'.repeat(130))

    expect(Array.from(safeName)).toHaveLength(120)
  })

  it('creates a new export directory instead of clearing an existing one', () => {
    tempDirectory = mkdtempSync(join(tmpdir(), 'ainovel-export-'))
    const first = createUniqueExportDirectory(tempDirectory, 'Book_完整项目')
    const marker = join(first, 'keep.txt')
    writeFileSync(marker, 'existing export')

    const second = createUniqueExportDirectory(tempDirectory, 'Book_完整项目')

    expect(second).not.toBe(first)
    expect(readdirSync(first)).toContain('keep.txt')
    expect(readdirSync(tempDirectory)).toContain('Book_完整项目 (2)')
  })
})
