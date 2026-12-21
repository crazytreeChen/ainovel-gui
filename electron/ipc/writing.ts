export {}

/**
 * 创作控制 IPC（start/resume/pause/stop + 流式输出）
 */
const { state, getDB, getEngineBinary } = require('../context')
const { createLogger } = require('../logger')
const { join } = require('path')
const { existsSync, mkdirSync, readFileSync } = require('fs')
const { validateBookId } = require('../path-validator')
const { writeJson } = require('../book-store')
const { engineService } = require('../engine-service')
const { createPlanningSync } = require('../planning-sync')
const { createRuntimeSync } = require('../runtime-sync')
const { createWritingSnapshotService } = require('../writing-snapshot')
const { createWritingEventsHandler } = require('../writing-events')
const { createWritingProcessService } = require('../writing-process')
const { createWritingStartService } = require('../writing-start')

const log = createLogger('ipc:writing')
const planningSync = createPlanningSync(log)
let pendingUserConfirm = false
const runtimeSync = createRuntimeSync({
  state,
  getDB,
  findActiveBookDir: (dir: string) => findActiveBookDir(dir),
  readStoreJSON: (path: string, dir: string) => readStoreJSON(path, dir),
  planningSync,
  log,
  onPlanningComplete: (bookId: string) => {
    if (pendingUserConfirm || !state.ainovelProcess) return
    pendingUserConfirm = true
    log.info('runtime-sync:planning-complete 规划完成，暂停等待用户确认', { bookId })
    try { state.ainovelProcess.kill('SIGINT') } catch {}
    if (state.mainWindow && !state.mainWindow.isDestroyed()) {
      state.mainWindow.webContents.send('planning-complete', { bookId })
    }
  },
})
const snapshotService = createWritingSnapshotService({
  state,
  getDB,
  findActiveBookDir: (dir: string) => findActiveBookDir(dir),
  readStoreJSON: (path: string, dir?: string) => readStoreJSON(path, dir),
  readStoreJSONAny: (paths: string[], dir?: string) => readStoreJSONAny(paths, dir),
  log,
})
const getEventsHandler = createWritingEventsHandler({ state, getDB, findActiveBookDir: (dir: string) => findActiveBookDir(dir), log })
const writingProcess = createWritingProcessService({
  state,
  engineService,
  runtimeSync,
  log,
  onProcessExited: (code: number | null, bookId: string) => {
    if (!state.mainWindow || state.mainWindow.isDestroyed()) return
    state.mainWindow.webContents.send('process-exited', { code, bookId: bookId || '', pendingUserConfirm })
  },
})
const writingStart = createWritingStartService({
  state, getDB, getEngineBinary, engineService, writingProcess, runtimeSync,
  existsSync, mkdirSync, getDefaultDirectory: () => require('electron').app.getPath('documents'), log,
})

function register(ipcMain: Electron.IpcMain) {
  ipcMain.handle('start-writing', async (_e: Electron.IpcMainInvokeEvent, _prompt: string, bookId: string) => {
    await stopAinovelProcess()
    return writingStart.start({ bookId, args: writingStart.engineArgs(), label: 'start-writing' })
  })

  ipcMain.handle('resume-writing', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    await stopAinovelProcess()
    return writingStart.start({
      bookId, args: writingStart.engineArgs(), label: 'resume-writing',
      normalizeOutput: true, createMissing: false,
    })
  })

  ipcMain.handle('send-input', async (_e: Electron.IpcMainInvokeEvent, text: string) => {
    const now = new Date()
    const timeStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}T${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`

    // 进程正在运行：写入 stdin
    if (state.ainovelProcess && state.ainovelProcess.stdin && state.ainovelProcess.exitCode === null) {
      try {
        // 先 SIGINT 暂停当前工作，再发送干预
        try {
          if (state.ainovelProcess.exitCode === null) {
            state.ainovelProcess.kill('SIGINT')
          }
        } catch (e: any) { /* 进程可能已退出，忽略 */ }
        // 短暂等待让内部引擎进入输入处理状态
        await new Promise(r => setTimeout(r, 100))
        state.ainovelProcess.stdin.write(text + '\n')
        state.engineEvents.push({ time: timeStr, category: 'USER', summary: text.slice(0, 120), detail: text, agent: '', depth: 0, level: 'info', duration: 0 })
        return true
      } catch (e: any) { log.error('send-input', e); return false }
    }

    // 进程未运行（规划暂停/已退出）：保存为 pending_steer，下次恢复时生效
    const bookId = getActiveWritingBookId()
    if (bookId) {
      try {
        const db = getDB()
        const existing = db.getRunMeta(bookId) || {}
        db.saveRunMeta(bookId, { ...existing, pending_steer: text, pending_steer_at: timeStr })
        // 同时写入 JSON 文件，保留运行元数据兼容格式
        const { join: pJoin } = require('path')
        const { homedir } = require('os')
        const dir = pJoin(homedir(), '.ainovel-gui', 'books', bookId)
        const runJsonPath = pJoin(dir, 'meta', 'run.json')
        if (existsSync(runJsonPath)) {
          try {
            const raw = JSON.parse(readFileSync(runJsonPath, 'utf8'))
            raw.pending_steer = text
            raw.pending_steer_at = timeStr
            writeJson(dir, 'meta/run.json', raw)
          } catch (e: any) { /* 文件可能不存在，忽略 */ }
        } else {
          // 创建 meta 目录和 run.json
          writeJson(dir, 'meta/run.json', { pending_steer: text, pending_steer_at: timeStr })
        }
        state.engineEvents.push({ time: timeStr, category: 'USER', summary: text.slice(0, 120), detail: text, agent: '', depth: 0, level: 'info', duration: 0 })
        log.info('send-input:saved-as-pending-steer', { bookId, text: text.slice(0, 60) })
        return true
      } catch (e: any) { log.error('send-input:save-pending-steer', e); return false }
    }

    return false
  })

  ipcMain.handle('pause-writing', async () => {
    if (!state.ainovelProcess || state.ainovelProcess.exitCode !== null) return false
    try { state.ainovelProcess.kill('SIGINT'); return true } catch (e: any) { log.error('pause-writing', e); return false }
  })

  ipcMain.handle('stop-writing', async () => { await stopAinovelProcess(); return true })

  /**
   * 规划完成后用户确认继续
   * 重置 pendingUserConfirm 标志，重新启动内部引擎恢复创作
   */
  ipcMain.handle('confirm-continue-writing', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    // 确保旧进程已清理（规划暂停后进程可能尚未完全退出）
    await stopAinovelProcess()
    pendingUserConfirm = false
    runtimeSync.resetPhase()
    log.info('confirm-continue-writing: 用户确认继续', { bookId })
    // 通过 resume-writing 恢复内部引擎进程
    return writingStart.start({
      bookId, args: writingStart.engineArgs(), label: 'confirm-continue-writing',
      createMissing: false, onExit: () => { pendingUserConfirm = false },
    })
  })

  // ── 运行时读取（快照/事件/章节）──
  ipcMain.handle('get-snapshot', snapshotService.createSnapshotHandler())
  ipcMain.handle('get-events', getEventsHandler)
  ipcMain.handle('clear-events', (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    if (bookId && bookId !== state.activeWritingBookId) return true
    state.engineEvents.length = 0
    return true
  })
  ipcMain.handle('read-chapter', async (_e: Electron.IpcMainInvokeEvent, ch: string, bookId?: string) => {
    if (!/^\d+$/.test(String(ch)) || Number(ch) < 1 || Number(ch) > 1000000) return ''
    const targetBookId = bookId || state.activeWritingBookId
    if (!targetBookId) return ''
    try { validateBookId(targetBookId) } catch { return '' }
    const book = getDB().getBook(targetBookId)
    if (!book) return ''
    const rootDir = book?.workspace_dir || state.outputDir
    if (!rootDir) return ''
    const bookDir = findActiveBookDir(rootDir)
    if (!bookDir) return ''
    const f = join(bookDir, 'chapters', `${String(ch).padStart(2, '0')}.md`)
    if (!existsSync(f)) {
      const fallback1 = join(bookDir, 'output', 'novel', 'chapters', `${String(ch).padStart(2, '0')}.md`)
      if (existsSync(fallback1)) try { return readFileSync(fallback1, 'utf8') } catch (e: any) { return '' }
      const fallback2 = join(rootDir, 'output', 'chapters', `${String(ch).padStart(2, '0')}.md`)
      if (existsSync(fallback2)) try { return readFileSync(fallback2, 'utf8') } catch (e: any) { return '' }
      return ''
    }
    try { return readFileSync(f, 'utf8') } catch (e: any) { return '' }
  })

  ipcMain.handle('list-chapters', async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const targetBookId = bookId || state.activeWritingBookId
    if (!targetBookId) return []
    try { validateBookId(targetBookId) } catch { return [] }
    const book = getDB().getBook(targetBookId)
    if (!book) return []
    const rootDir = book?.workspace_dir || state.outputDir
    if (!rootDir) return []
    const bookDir = findActiveBookDir(rootDir)
    if (!bookDir) return []
    let chDir = join(bookDir, 'chapters')
    if (!existsSync(chDir)) {
      chDir = join(bookDir, 'output', 'novel', 'chapters')
      if (!existsSync(chDir)) return []
    }
    const { readdirSync } = require('fs')
    const files = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
    const progress = readStoreJSON('meta/progress.json', bookDir)
    const titles = progress?.chapterTitles || {}
    return files.map((file: string) => {
      const num = parseInt(file.replace('.md', ''), 10)
      if (isNaN(num)) return null
      const content = readFileSync(join(chDir, file), 'utf8')
      return { num, title: titles[num] || content.split('\n')[0]?.replace(/^#\s*/, '').trim() || `第${num}章`, wordCount: content.length }
    }).filter(Boolean)
  })

  /**
   * "一句话"自动创建书籍并启动 AI 创作
   * 用户只需提供创作 premise，系统自动生成书名、大纲、开始创作
   */
  ipcMain.handle('create-book-auto', async (_e: Electron.IpcMainInvokeEvent, premise: string, style?: string) => {
    const crypto = require('crypto')
    const { join: pJoin } = require('path')
    const { existsSync: fExists, mkdirSync: fMkdir } = require('fs')
    const { homedir } = require('os')
    
    if (!premise || !premise.trim()) return { error: '请输入创作需求' }
    
    // 1. 创建书籍目录
    const id = crypto.randomUUID()
    const bookDir = pJoin(homedir(), '.ainovel-gui', 'books', id)
    if (!fExists(bookDir)) fMkdir(bookDir, { recursive: true })
    
    // 2. 创建 SQLite 书籍记录（使用 premise 前 30 字作为暂用名，后续会自动更新）
    const now = new Date().toISOString()
    const tempName = premise.trim().slice(0, 30) + (premise.trim().length > 30 ? '…' : '')
    const book = {
      id, name: tempName, premise: premise.trim(),
      style: style || 'default', planning_tier: 'short',
      phase: 'init', flow: 'writing', layered: false,
      total_word_count: 0, workspace_dir: bookDir, tags: '',
      created_at: now, updated_at: now, last_opened_at: now,
    }
    getDB().createBook(book)
    log.info('create-book-auto: 书籍创建完成', { id, tempName })
    
    // 3. 停止已有引擎，启动内部创作流程
    await stopAinovelProcess()
    const started = writingStart.start({
      bookId: id,
      cwd: bookDir,
      args: writingStart.engineArgs(['--prompt', premise.trim()]),
      label: 'create-book-auto',
      onExit: () => {
        // 尝试读取生成的书籍名称更新 SQLite
        try {
          const progJson = readStoreJSON('meta/progress.json', bookDir)
          if (progJson?.novel_name) {
            getDB().updateBook(id, { name: progJson.novel_name, phase: progJson.phase || 'init' })
          }
        } catch (e: any) { log.error('create-book-auto:update-name', e) }
      },
    })
    if (!started) {
      const binary = getEngineBinary()
      if (!fExists(binary)) return { error: '未找到内置创作引擎，请重新构建或安装应用', book: { ...book, completedCount: 0 } }
      return { error: '启动创作引擎失败', book: { ...book, completedCount: 0 } }
    }
    log.info('create-book-auto: 内部引擎已启动', { id, bookDir })
    return { book: { ...book, completedCount: 0 }, error: null }
  })
}

// ── 辅助函数 ──

function findActiveBookDir(baseDir?: string) {
  const rootDir = baseDir || state.outputDir
  if (!rootDir) return null
  const { existsSync, readdirSync } = require('fs')
  const { join } = require('path')
  const outputSub = join(rootDir, 'output')
  if (!existsSync(outputSub)) return rootDir
  try {
    const entries = readdirSync(outputSub, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const progressFile = join(outputSub, entry.name, 'meta', 'progress.json')
        if (existsSync(progressFile)) return join(outputSub, entry.name)
      }
    }
  } catch (e: any) { log.error('findActiveBookDir', e) }
  return join(outputSub)
}

function readStoreJSON(relativePath: string, baseDir?: string) {
  const rootDir = baseDir || state.outputDir
  if (!rootDir) return null
  const { existsSync, readFileSync, readdirSync } = require('fs')
  const { join } = require('path')
  const candidates = [join(rootDir, 'output', relativePath), join(rootDir, relativePath)]
  const outputSub = join(rootDir, 'output')
  if (existsSync(outputSub)) {
    try {
      const entries = readdirSync(outputSub, { withFileTypes: true })
      for (const entry of entries) { if (entry.isDirectory()) candidates.push(join(outputSub, entry.name, relativePath)) }
    } catch (e: any) { log.error('readStoreJSON:scan', e) }
  }
  for (const fullPath of candidates) { if (existsSync(fullPath)) { try { return JSON.parse(readFileSync(fullPath, 'utf8')) } catch { return null } } }
  return null
}

function readStoreJSONAny(relativePaths: string[], baseDir?: string) {
  for (const relativePath of relativePaths) {
    const data = readStoreJSON(relativePath, baseDir)
    if (data) return data
  }
  return null
}

function stopAinovelProcess() {
  return writingProcess.stop()
}

function getActiveWritingBookId() {
  return state.activeWritingBookId || ''
}

module.exports = { register, stopAinovelProcess }
