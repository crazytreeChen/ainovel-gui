import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { replaceSnapshot } from '../../electron/restore-snapshot'

const directories: string[] = []
function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), 'ainovel-restore-test-'))
  directories.push(root)
  const live = join(root, 'live')
  const source = join(root, 'source')
  for (const [dir, text] of [[live, '原件'], [source, '新件']]) {
    fs.mkdirSync(join(dir, 'books'), { recursive: true })
    fs.writeFileSync(join(dir, 'books', 'chapter.md'), text)
    fs.writeFileSync(join(dir, 'ainovel.db'), text)
  }
  return { live, source }
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

it.each(['copy', 'move-old', 'install-new'])('第二个条目在 %s 失败时保留原数据库与书籍', stage => {
  const { live, source } = fixture()
  const copy = fs.cpSync
  const rename = fs.renameSync
  let count = 0
  vi.spyOn(fs, 'cpSync').mockImplementation((from, to, options) => {
    if (stage === 'copy' && ++count === 2) throw new Error('复制中断')
    return copy(from, to, options)
  })
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    const movingOld = dirname(String(from)) === live && basename(dirname(String(to))) === 'original'
    const installing = basename(dirname(String(from))) === 'incoming'
    if (((stage === 'move-old' && movingOld) || (stage === 'install-new' && installing)) && ++count === 2) {
      throw new Error('移动中断')
    }
    rename(from, to)
  })
  const close = vi.fn()
  expect(() => replaceSnapshot(live, source, close, vi.fn(), vi.fn())).toThrow()
  if (stage === 'copy') expect(close).not.toHaveBeenCalled()
  expect(fs.readFileSync(join(live, 'ainovel.db'), 'utf8')).toBe('原件')
  expect(fs.readFileSync(join(live, 'books', 'chapter.md'), 'utf8')).toBe('原件')
})

it('回迁失败时保留回滚目录和在线备份，不把半恢复状态报告成成功', () => {
  const { live, source } = fixture()
  fs.writeFileSync(join(live, 'pre-restore-1.db'), '备份')
  const rename = fs.renameSync
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    const parent = basename(dirname(String(from)))
    if (parent === 'incoming' || parent === 'original') throw new Error('文件被占用')
    rename(from, to)
  })
  const open = vi.fn()
  expect(() => replaceSnapshot(live, source, vi.fn(), open, vi.fn())).toThrow('未完整回滚')
  expect(open).not.toHaveBeenCalled()
  const recovery = fs.readdirSync(live).find(name => name.startsWith('.restore-rollback-'))
  if (!recovery) throw new Error('缺少恢复材料')
  expect(fs.readFileSync(join(live, recovery, 'original', 'books', 'chapter.md'), 'utf8')).toBe('原件')
  expect(fs.readFileSync(join(live, 'pre-restore-1.db'), 'utf8')).toBe('备份')
})
