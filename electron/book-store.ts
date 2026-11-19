export {}

const { existsSync, readFileSync } = require('fs')
const { join, resolve, sep } = require('path')
const { atomicWriteFileSync, atomicWriteJsonSync } = require('./file-store')
const { validateBookId, validatePath } = require('./path-validator')

function resolveBookDir(bookId: string, workspaceDir: string | null | undefined, guiDataDir: string) {
  validateBookId(bookId)
  if (workspaceDir) return validatePath(workspaceDir)
  return join(guiDataDir, 'books', bookId)
}

function resolveStorePath(dir: string, relativePath: string) {
  if (!relativePath || relativePath.includes('\0')) throw new Error('Invalid store path')
  const root = resolve(dir)
  const target = resolve(root, relativePath)
  if (target !== root && !target.startsWith(`${root}${sep}`)) throw new Error('Store path escapes book directory')
  return target
}

function readJson(dir: string, relativePath: string) {
  const filePath = resolveStorePath(dir, relativePath)
  if (!existsSync(filePath)) return null
  try { return JSON.parse(readFileSync(filePath, 'utf8')) } catch { return null }
}

function readText(dir: string, relativePath: string) {
  const filePath = resolveStorePath(dir, relativePath)
  if (!existsSync(filePath)) return null
  try { return readFileSync(filePath, 'utf8') } catch { return null }
}

function writeJson(dir: string, relativePath: string, data: unknown) {
  atomicWriteJsonSync(resolveStorePath(dir, relativePath), data)
}

function writeText(dir: string, relativePath: string, content: string) {
  atomicWriteFileSync(resolveStorePath(dir, relativePath), content)
}

module.exports = { resolveBookDir, readJson, readText, writeJson, writeText }
