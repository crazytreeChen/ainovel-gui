export {}

/**
 * IPC 路径校验工具
 *
 * 防止渲染进程通过 IPC 提交恶意路径，访问应用允许范围之外的文件系统位置。
 * 任何未落在白名单基目录之下的路径都会被拒绝。
 */
const { app } = require('electron')
const { resolve, sep, dirname, basename } = require('path')
const { realpathSync } = require('fs')
const { state, GUI_DATA_DIR } = require('./context')

const sessionAllowedPaths = new Set<string>()

/** 记录用户通过系统文件对话框明确选中的路径（如封面图片） */
function allowPathForSession(input: string) {
  if (typeof input !== 'string' || !input) return
  try { sessionAllowedPaths.add(realPathForCheck(resolve(input))) } catch {}
}

function getAllowedBases() {
  const bases: string[] = [GUI_DATA_DIR]
  let docs = ''
  try { docs = app.getPath('documents') } catch {}
  if (docs) bases.push(docs)
  if (state.outputDir) bases.push(state.outputDir)
  for (const selected of sessionAllowedPaths) bases.push(selected)
  return bases
}

function isUnder(child: string, parent: string) {
  const c = resolve(child)
  const p = resolve(parent)
  if (process.platform === 'win32') {
    const cl = c.toLowerCase()
    const pl = p.toLowerCase()
    if (cl === pl) return true
    return cl.startsWith(pl + sep.toLowerCase())
  }
  if (c === p) return true
  return c.startsWith(p + sep)
}

function realPathForCheck(input: string): string {
  const resolved = resolve(input)
  try { return realpathSync(resolved) } catch {
    const parent = dirname(resolved)
    if (parent === resolved) return resolved
    return resolve(realPathForCheck(parent), basename(resolved))
  }
}

/**
 * 校验并规范化路径。
 * @param {string} input 待校验的路径
 * @returns {string} 规范化后的绝对路径
 * @throws {Error} 路径为空、包含 `..` 段或不在白名单内
 */
function validatePath(input: string) {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error('路径不能为空')
  }

  const segments = input.split(/[\\/]+/).filter(Boolean)
  if (segments.includes('..')) {
    throw new Error('路径包含非法的 .. 段')
  }

  const resolved = realPathForCheck(resolve(input))
  const bases = getAllowedBases()
  for (const base of bases) {
    const realBase = realPathForCheck(base)
    if (isUnder(resolved, realBase)) return resolved
  }

  throw new Error('路径超出允许范围')
}

function validateBookId(id: string) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('书籍 ID 无效')
  }
  return id
}

module.exports = { validatePath, validateBookId, allowPathForSession }
