export {}

const { validateBookId } = require('./path-validator')

function createWritingEventsHandler({ state, getDB, findActiveBookDir, log }: any) {
  return async (_event: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const targetBookId = bookId || state.activeWritingBookId
    if (!targetBookId) return []
    if (bookId) {
      try { validateBookId(bookId) } catch { return [] }
      if (!getDB().getBook(bookId)) return []
    }
    if (state.engineEvents.length && targetBookId === state.activeWritingBookId) {
      return [...state.engineEvents].slice(-500)
    }
    const book = getDB().getBook(targetBookId)
    if (!book) return []
    const rootDir = book.workspace_dir || state.outputDir
    if (!rootDir) return []
    const bookDir = findActiveBookDir(rootDir)
    if (!bookDir) return []
    const { existsSync, readFileSync } = require('fs')
    const { join } = require('path')
    const primary = join(bookDir, 'meta', 'checkpoints.jsonl')
    const fallback = join(bookDir, 'output', 'meta', 'checkpoints.jsonl')
    const filePath = existsSync(primary) ? primary : existsSync(fallback) ? fallback : ''
    if (!filePath) return []
    try {
      return readFileSync(filePath, 'utf8').split('\n').filter(Boolean).slice(-500).map(mapEventLine)
    } catch (error: any) {
      log.warn('get-events:read', error?.message || error)
      return []
    }
  }
}

function mapEventLine(line: string) {
  try {
    const event = JSON.parse(line)
    return {
      time: event.time || '', category: event.category || 'SYSTEM', summary: event.summary || '',
      detail: event.detail || '', agent: event.agent || '', depth: event.depth || 0,
      level: event.level || 'info', duration: event.duration || 0,
    }
  } catch {
    return { time: '', category: 'SYSTEM', summary: line, detail: '', agent: '', depth: 0, level: 'info', duration: 0 }
  }
}

export { createWritingEventsHandler }
module.exports = { createWritingEventsHandler }
