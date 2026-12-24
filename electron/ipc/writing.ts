export {}

/**
 * 创作控制 IPC（start/resume/pause/stop + 流式输出）
 */
const { state, getDB, getEngineBinary, GUI_DATA_DIR } = require('../context')
const { createLogger } = require('../logger')
const { join } = require('path')
const { existsSync, mkdirSync, readFileSync } = require('fs')
const { validateBookId } = require('../path-validator')
const { resolveBookDir, readJson, writeJson } = require('../book-store')
const { engineService } = require('../engine-service')
const { createPlanningSync } = require('../planning-sync')
const { createRuntimeSync } = require('../runtime-sync')
const { createWritingSnapshotService } = require('../writing-snapshot')
const { createWritingEventsHandler } = require('../writing-events')
const { createWritingProcessService } = require('../writing-process')
const { createWritingStartService } = require('../writing-start')
const { readChapterIndex } = require('../chapter-index')

const log = createLogger('ipc:writing')

/** 启动成功判定窗口：spawn 后需保持运行，秒退即失败 */
const STARTUP_HEALTH_MS = 2800

type WritingStartResult = { ok: boolean; error?: string; runId?: string }
const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** 是否已暂停等待用户确认继续写作（避免重复暂停） */
let pendingUserConfirm = false
let services: {
  planningSync: any
  runtimeSync: any
  writingProcess: any
  writingStart: any
  snapshotService: any
  getEventsHandler: (event: Electron.IpcMainInvokeEvent, bookId?: string) => Promise<any[]>
} | null = null

/** 从 stderr / last-error 提取真实失败原因 */
function extractCliError(stderrData: string): string {
  const { join: pJoin } = require('path')
  const { existsSync: fExists, readFileSync: fRead } = require('fs')
  const { homedir } = require('os')
  const lines = String(stderrData || '')
    .split(/\r?\n/)
    .map((l: string) => l.trim())
    .filter(Boolean)

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (/error:\s*/i.test(line) || /config error/i.test(line) || /失败|错误/.test(line)) {
      return line.replace(/^\[.*?\]\s*/, '').slice(0, 300)
    }
  }

  try {
    const lastErrPath = pJoin(homedir(), '.ainovel', 'last-error.log')
    if (fExists(lastErrPath)) {
      const content = fRead(lastErrPath, 'utf8').trim()
      const last = content.split(/\r?\n/).filter(Boolean).pop() || ''
      if (last) return last.replace(/^\[[^\]]*\]\s*/, '').replace(/^error:\s*/i, 'error: ').slice(0, 300)
    }
  } catch {}

  if (lines.length) return lines.slice(-2).join(' | ').slice(0, 300)
  return ''
}

/** CLI 真配置路径：output/novel/meta/run.json */
function bookRunJsonPath(cwd: string): string {
  return join(cwd, 'output', 'novel', 'meta', 'run.json')
}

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
      for (const entry of entries) {
        if (entry.isDirectory()) candidates.push(join(outputSub, entry.name, relativePath))
      }
    } catch (e: any) { log.error('readStoreJSON:scan', e) }
  }
  for (const fullPath of candidates) {
    if (existsSync(fullPath)) {
      try { return JSON.parse(readFileSync(fullPath, 'utf8')) } catch { return null }
    }
  }
  return null
}

function readStoreJSONAny(relativePaths: string[], baseDir?: string) {
  for (const relativePath of relativePaths) {
    const data = readStoreJSON(relativePath, baseDir)
    if (data) return data
  }
  return null
}

/** 只读解析书籍目录，不创建、不回落到上一本书的 outputDir */
function resolveBookDirReadOnly(bookId?: string): string | null {
  if (!bookId) {
    if (state.activeWritingBookId) return resolveBookDirReadOnly(state.activeWritingBookId)
    return state.outputDir || null
  }
  try { validateBookId(bookId) } catch { return null }
  try {
    const book = getDB().getBook(bookId)
    if (book) return resolveBookDir(bookId, book.workspace_dir, GUI_DATA_DIR)
  } catch (e: any) {
    log.error('resolveBookDirReadOnly:getBook', e)
  }
  try {
    const candidate = join(GUI_DATA_DIR, 'books', bookId)
    if (existsSync(candidate)) return candidate
  } catch {}
  return null
}

/** 解析书籍工作目录；只允许受管目录或用户已配置的工作目录 */
function resolveBookCwd(bookId: string, ensureDir = true): string {
  let cwd = ''
  if (bookId) {
    validateBookId(bookId)
    const db = getDB()
    const book = db.getBook(bookId)
    if (!book) throw new Error('未找到书籍')
    cwd = resolveBookDir(bookId, book.workspace_dir, GUI_DATA_DIR)
    if (!book.workspace_dir) {
      try { db.updateBook(bookId, { workspace_dir: cwd }) } catch (e: any) { log.warn('resolveBookCwd:update-workspace', e?.message || e) }
    }
  } else {
    cwd = state.outputDir || join(GUI_DATA_DIR, 'books', 'default')
  }
  if (ensureDir && !existsSync(cwd)) mkdirSync(cwd, { recursive: true })
  return cwd
}

/** 当前全局启用的 provider/model（模型管理/切换弹窗写入） */
function getActiveProviderDisplay(): { provider: string; model: string; name: string } {
  try {
    const cfg = getDB().getConfig('provider_config') || {}
    const key = String(cfg.provider || '')
    const p = (cfg.providers && key) ? cfg.providers[key] : null
    const name = String((p && p.name) || key || '')
    const model = String(cfg.model || (p && p.model) || '')
    return { provider: key, model, name: name || key }
  } catch {
    return { provider: '', model: '', name: '' }
  }
}

/**
 * 开始/继续写作前：把当前启用模型写入书籍 run_meta + run.json，
 * 避免 CLI/顶栏继续用上一轮的 custom-xxx 残留。
 */
function applyActiveProviderToBook(bookId: string, cwd?: string) {
  if (!bookId) return
  try { validateBookId(bookId) } catch { return }
  const cur = getActiveProviderDisplay()
  if (!cur.provider && !cur.model) return

  try {
    const db = getDB()
    const existing = db.getRunMeta(bookId) || {}
    db.saveRunMeta(bookId, {
      ...existing,
      provider: cur.provider || existing.provider || '',
      model: cur.model || existing.model || '',
      started_at: existing.started_at || new Date().toISOString(),
    })
  } catch (e: any) {
    log.warn('applyActiveProviderToBook:db', e?.message || e)
  }

  let root = cwd || ''
  if (!root) {
    try {
      const book = getDB().getBook(bookId)
      if (book) root = resolveBookDir(bookId, book.workspace_dir, GUI_DATA_DIR)
    } catch (e: any) {
      log.warn('applyActiveProviderToBook:resolve-root', e?.message || e)
    }
  }
  if (!root) {
    try { root = resolveBookCwd(bookId) } catch (e: any) {
      log.warn('applyActiveProviderToBook:cwd', e?.message || e)
      return
    }
  }

  const runPath = bookRunJsonPath(root)
  try {
    const data = readJson(root, 'output/novel/meta/run.json') || {}
    data.provider = cur.provider || data.provider || ''
    data.model = cur.model || data.model || ''
    if (!data.started_at) data.started_at = new Date().toISOString()
    writeJson(root, 'output/novel/meta/run.json', data)
    log.info('applyActiveProviderToBook:run.json', { bookId, runPath, provider: data.provider, model: data.model })
  } catch (e: any) {
    log.warn('applyActiveProviderToBook:run.json', e?.message || e)
  }
}

/**
 * headless 启动参数：
 * - 引擎 Resume 仅在 label 非空时成立；phase=init/complete 或无 progress 必须带 --prompt
 * - 可恢复阶段：仅 --headless
 * - 新建/init：--headless --prompt <premise|hint>
 */
function buildHeadlessArgs(bookId: string, promptHint?: string, ensureDir = true): { args: string[]; cwd: string; mode: 'resume' | 'prompt'; phase: string; error?: string } {
  const cwd = resolveBookCwd(bookId, ensureDir)
  const progressCandidates = [
    join(cwd, 'output', 'novel', 'meta', 'progress.json'),
    join(cwd, 'meta', 'progress.json'),
  ]
  let phase = ''
  try {
    for (const progressPath of progressCandidates) {
      if (!existsSync(progressPath)) continue
      const progress = JSON.parse(readFileSync(progressPath, 'utf8'))
      phase = String(progress?.phase || '').trim()
      break
    }
  } catch (e: any) {
    log.warn('buildHeadlessArgs:progress-parse', e?.message || e)
  }

  // 与 engine/internal/host/resume.go 对齐：
  // - 无 progress / phase=complete -> 不可 resume，必须 --prompt
  // - phase=init 仍可 resume（引擎 label="恢复"），前提是 progress.json 真实存在
  const canResume = !!phase && phase !== 'complete'

  const args = ['--headless']
  if (state.configPath) args.push('--config', state.configPath)

  if (canResume) {
    log.info('buildHeadlessArgs', { bookId, mode: 'resume', phase, cwd })
    return { args, cwd, mode: 'resume', phase }
  }

  let prompt = (promptHint || '').trim()
  if (!prompt && bookId) {
    try {
      const book = getDB().getBook(bookId)
      // 仅使用 premise，不用书名冒充需求
      prompt = String(book?.premise || '').trim()
    } catch {}
  }
  if (!prompt) {
    log.error('buildHeadlessArgs:missing-prompt', { bookId, phase: phase || 'none', cwd })
    return {
      args: [],
      cwd,
      mode: 'prompt' as const,
      phase: phase || 'none',
      error: '无法启动：没有可恢复会话，且未提供创作提示词（premise/prompt）',
    }
  }
  args.push('--prompt', prompt)
  log.info('buildHeadlessArgs', { bookId, mode: 'prompt', phase: phase || 'none', cwd, promptLen: prompt.length })
  return { args, cwd, mode: 'prompt' as const, phase: phase || 'none' }
}

function handlePlanningComplete(bookId: string) {
  if (pendingUserConfirm) return
  if (!state.ainovelProcess || state.ainovelProcess.exitCode !== null) return
  pendingUserConfirm = true
  log.info('runtime-sync:planning-complete 规划完成，暂停等待用户确认', { bookId, pid: state.ainovelProcess?.pid })
  try { state.ainovelProcess.kill('SIGINT') } catch (e: any) { log.warn('planning-complete:kill-sigint', e?.message || e) }
  if (state.mainWindow && !state.mainWindow.isDestroyed()) {
    state.mainWindow.webContents.send('planning-complete', { bookId })
  }
}

function sendProcessExited(code: number | null, bookId?: string, runId?: string) {
  if (!state.mainWindow || state.mainWindow.isDestroyed()) return
  state.mainWindow.webContents.send('process-exited', {
    code,
    bookId: bookId || state.activeWritingBookId || '',
    runId: runId || '',
    pendingUserConfirm,
  })
}

function getServices() {
  if (services) return services
  const planningSync = createPlanningSync(log)
  const runtimeSync = createRuntimeSync({
    state,
    getDB,
    findActiveBookDir,
    readStoreJSON,
    planningSync,
    log,
    onPlanningComplete: (bookId: string) => handlePlanningComplete(bookId),
  })
  const writingProcess = createWritingProcessService({
    state,
    engineService,
    runtimeSync,
    log,
    onProcessExited: (code: number | null, bookId?: string, runId?: string) => sendProcessExited(code, bookId, runId),
  })
  const writingStart = createWritingStartService({
    state,
    getDB,
    getEngineBinary,
    engineService,
    writingProcess,
    runtimeSync,
    existsSync,
    mkdirSync,
    getDefaultDirectory: () => state.outputDir || join(GUI_DATA_DIR, 'books', 'default'),
    log,
  })
  const snapshotService = createWritingSnapshotService({
    state,
    getDB,
    findActiveBookDir,
    readStoreJSON,
    readStoreJSONAny,
    log,
  })
  const getEventsHandler = createWritingEventsHandler({
    state,
    getDB,
    findActiveBookDir,
    log,
  })
  services = { planningSync, runtimeSync, writingProcess, writingStart, snapshotService, getEventsHandler }
  return services
}

function waitForStartup(proc: any, label: string): Promise<WritingStartResult> {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    if (!proc) {
      log.warn(`${label}:health no-process`)
      resolve({ ok: false, error: '引擎进程未创建' })
      return
    }
    log.info(`${label}:health-start`, { pid: proc.pid, windowMs: STARTUP_HEALTH_MS })
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (result: WritingStartResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      proc.removeListener('exit', onExit)
      proc.removeListener('error', onError)
      log.info(`${label}:health-result`, { pid: proc?.pid, ok: result.ok, ms: Date.now() - startedAt, error: result.error || undefined })
      resolve(result)
    }
    const lastStderr = () => {
      try { return getServices().writingProcess.getLastStderr() || '' } catch { return '' }
    }
    const onExit = (code: number | null) => {
      const detail = extractCliError(lastStderr())
      finish({ ok: false, error: detail || `引擎启动失败（退出码 ${code ?? -1}）` })
    }
    const onError = (error: Error) => {
      finish({ ok: false, error: error?.message || '引擎启动失败' })
    }
    if (proc.exitCode !== null) {
      onExit(proc.exitCode)
      return
    }
    proc.once('exit', onExit)
    proc.once('error', onError)
    timer = setTimeout(() => {
      if (state.ainovelProcess === proc && proc.exitCode === null) {
        finish({ ok: true })
        return
      }
      const detail = extractCliError(lastStderr())
      finish({ ok: false, error: detail || `${label} 启动后未能保持运行` })
    }, STARTUP_HEALTH_MS)
  })
}

async function launchWriting(opts: {
  bookId?: string
  prompt?: string
  label: string
  createMissing?: boolean
  normalizeOutput?: boolean
  runId?: string
}): Promise<WritingStartResult> {
  const { bookId = '', prompt = '', label, runId, createMissing = true, normalizeOutput = false } = opts
  const startedAt = Date.now()
  try {
    if (bookId) validateBookId(bookId)
    log.info(`${label}:launch`, { bookId, promptLen: prompt.length, createMissing, normalizeOutput })
    pendingUserConfirm = false
    await stopAinovelProcess()
    log.info(`${label}:previous-stopped`, { ms: Date.now() - startedAt })
    const binary = getEngineBinary()
    if (!existsSync(binary)) {
      log.error(`${label}:binary-missing`, { binary })
      return { ok: false, error: '未找到创作引擎可执行文件: ' + binary }
    }
    const built = buildHeadlessArgs(bookId, prompt, createMissing)
    if (built.error) return { ok: false, error: built.error }
    const cwd = built.cwd
    if (createMissing && !existsSync(cwd)) mkdirSync(cwd, { recursive: true })
    applyActiveProviderToBook(bookId, cwd)
    const { writingStart, runtimeSync, writingProcess } = getServices()
    runtimeSync.resetPhase()
    const started = writingStart.start({
      bookId,
      cwd,
      args: built.args,
      label,
      runId,
      createMissing,
      normalizeOutput,
    })
    if (!started) {
      const detail = extractCliError(writingProcess.getLastStderr() || '')
      log.error(`${label}:start-failed`, { bookId, ms: Date.now() - startedAt, detail })
      return { ok: false, error: detail || '启动创作引擎失败' }
    }
    log.info(label, { bookId, mode: built.mode, phase: built.phase, cwd, argsCount: built.args.length, pid: state.ainovelProcess?.pid })
    const health = await waitForStartup(state.ainovelProcess, label)
    log.info(`${label}:launch-done`, { bookId, ok: health.ok, ms: Date.now() - startedAt, error: health.error || undefined })
    return health.ok ? { ...health, runId: state.activeWritingRunId } : health
  } catch (e: any) {
    log.error(`${label}:exception`, e)
    return { ok: false, error: e?.message || '启动创作引擎失败' }
  }
}

function register(ipcMain: Electron.IpcMain) {
  const { snapshotService, getEventsHandler } = getServices()

  ipcMain.handle('start-writing', async (_e: Electron.IpcMainInvokeEvent, prompt: string, bookId?: string, runId?: string): Promise<WritingStartResult> => {
    if (typeof prompt !== 'string') return { ok: false, error: '创作提示词无效' }
    if (bookId !== undefined && typeof bookId !== 'string') return { ok: false, error: '书籍 ID 无效' }
    if (runId !== undefined && (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId))) return { ok: false, error: '运行标识无效' }
    return launchWriting({ bookId: bookId || '', prompt, runId, label: 'start-writing', createMissing: true })
  })

  ipcMain.handle('resume-writing', async (_e: Electron.IpcMainInvokeEvent, bookId: string, runId?: string): Promise<WritingStartResult> => {
    if (typeof bookId !== 'string' || !bookId) return { ok: false, error: '书籍 ID 无效' }
    if (runId !== undefined && (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId))) return { ok: false, error: '运行标识无效' }
    return launchWriting({ bookId, runId, label: 'resume-writing', createMissing: false, normalizeOutput: true })
  })

  ipcMain.handle('send-input', async (_e: Electron.IpcMainInvokeEvent, text: string, bookIdArg?: string) => {
    if (typeof text !== 'string') return false
    if (bookIdArg !== undefined && typeof bookIdArg !== 'string') return false
    if (bookIdArg) {
      try { validateBookId(bookIdArg) } catch { return false }
    }
    const now = new Date()
    const timeStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}T${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`
    const bookId = bookIdArg || getActiveWritingBookId()

    // 进程正在运行：写入 stdin
    const proc = state.ainovelProcess
    if (proc && proc.stdin && proc.exitCode === null) {
      try {
        log.info('send-input:process', { bookId, pid: proc.pid, len: text.length })
        // 先 SIGINT 暂停当前工作，再发送干预
        try {
          if (proc.exitCode === null) proc.kill('SIGINT')
        } catch { /* 进程可能已退出，忽略 */ }
        // 短暂等待让内部引擎进入输入处理状态
        await new Promise(r => setTimeout(r, 100))
        if (proc.exitCode === null && proc.stdin && state.ainovelProcess === proc) {
          proc.stdin.write(text + '\n')
          state.engineEvents.push({ time: timeStr, category: 'USER', summary: text.slice(0, 120), detail: text, agent: '', depth: 0, level: 'info', duration: 0, bookId: state.activeWritingBookId || bookId || '' })
          log.info('send-input:stdin-written', { pid: proc.pid, len: text.length })
          return true
        }
        log.warn('send-input:process-gone-during-wait', { pid: proc.pid, alive: proc.exitCode === null, same: state.ainovelProcess === proc })
      } catch (e: any) { log.error('send-input', e); return false }
    }

    // 进程未运行（规划暂停/已退出）：保存为 pending_steer，下次恢复时生效
    if (bookId) {
      try {
        const db = getDB()
        const existing = db.getRunMeta(bookId) || {}
        db.saveRunMeta(bookId, { ...existing, pending_steer: text })
        const dir = resolveBookCwd(bookId)
        const raw = readJson(dir, 'output/novel/meta/run.json') || {}
        raw.pending_steer = text
        raw.pending_steer_at = timeStr
        writeJson(dir, 'output/novel/meta/run.json', raw)
        state.engineEvents.push({ time: timeStr, category: 'USER', summary: text.slice(0, 120), detail: text, agent: '', depth: 0, level: 'info', duration: 0, bookId: state.activeWritingBookId || bookId || '' })
        log.info('send-input:saved-as-pending-steer', { bookId, len: text.length })
        return true
      } catch (e: any) { log.error('send-input:save-pending-steer', e); return false }
    }

    log.warn('send-input:no-target', { hasBookId: !!bookId })
    return false
  })

  ipcMain.handle('pause-writing', async () => {
    if (!state.ainovelProcess || state.ainovelProcess.exitCode !== null) return false
    try {
      log.info('pause-writing:kill-sigint', { pid: state.ainovelProcess.pid })
      state.ainovelProcess.kill('SIGINT')
      return true
    } catch (e: any) { log.error('pause-writing', e); return false }
  })

  ipcMain.handle('stop-writing', async () => { log.info('stop-writing'); await stopAinovelProcess(); return true })

  /**
   * 规划完成后用户确认继续
   * 重置 pendingUserConfirm 标志，重新启动内部引擎恢复创作
   */
  ipcMain.handle('confirm-continue-writing', async (_e: Electron.IpcMainInvokeEvent, bookId: string, runId?: string): Promise<WritingStartResult> => {
    if (typeof bookId !== 'string' || !bookId) return { ok: false, error: '书籍 ID 无效' }
    if (runId !== undefined && (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId))) return { ok: false, error: '运行标识无效' }
    log.info('confirm-continue-writing: 用户确认继续', { bookId })
    return launchWriting({ bookId, runId, label: 'confirm-continue-writing', createMissing: false, normalizeOutput: true })
  })

  // 模型切换后：同步当前启用模型到指定书籍（run_meta + run.json）
  ipcMain.handle('apply-provider-to-book', async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const id = bookId || state.activeWritingBookId || ''
    if (!id) return false
    try {
      validateBookId(id)
      const cwd = resolveBookCwd(id)
      applyActiveProviderToBook(id, cwd)
      return true
    } catch (e: any) {
      log.error('apply-provider-to-book', e)
      return false
    }
  })

  // ── 运行时读取（快照/事件/章节）──
  ipcMain.handle('get-snapshot', snapshotService.createSnapshotHandler())
  ipcMain.handle('get-events', getEventsHandler)
  ipcMain.handle('clear-events', (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    if (bookId) {
      try { validateBookId(bookId) } catch { return true }
      if (bookId !== state.activeWritingBookId) return true
    }
    state.engineEvents.length = 0
    return true
  })
  ipcMain.handle('list-chapters', async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    if (bookId) {
      try { validateBookId(bookId) } catch { return [] }
    }
    const targetId = bookId || state.activeWritingBookId || ''
    const bookDir = resolveBookDirReadOnly(targetId || undefined)
    if (!bookDir) return []
    let chDir = join(bookDir, 'chapters')
    if (!existsSync(chDir)) {
      chDir = join(bookDir, 'output', 'novel', 'chapters')
      if (!existsSync(chDir)) return []
    }
    const progress = readStoreJSONAny(
      ['meta/progress.json', 'output/novel/meta/progress.json', 'progress.json'],
      bookDir,
    )
    const titles = progress?.chapterTitles || progress?.chapter_titles || {}
    const db = getDB()
    let rows = []
    try { rows = db.listChapters(targetId) || [] }
    catch (error) { log.warn('list-chapters:db', error) }
    return readChapterIndex(chDir, rows, {
      preferredTitle: (num: number) => String(titles[num] || ''),
      titleFromContent: (content: string) => content.split('\n')[0]?.replace(/^#\s*/, '').trim() || '',
      onStale: (num: number, content: string, title: string, status: string) => db.saveChapter(targetId, num, content, title, status),
      warn: (stage: string, error: unknown) => log.warn(`list-chapters:${stage}`, error),
    })
  })

  /**
   * "一句话"自动创建书籍并启动 AI 创作
   * 用户只需提供创作 premise，系统自动生成书名、大纲、开始创作
   */
  ipcMain.handle('create-book-auto', async (_e: Electron.IpcMainInvokeEvent, premise: string, style?: string, runId?: string) => {
    if (typeof premise !== 'string' || !premise.trim()) return { error: '请输入创作需求' }
    if (style !== undefined && typeof style !== 'string') return { error: '写作风格无效' }
    if (runId !== undefined && (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId))) return { error: '运行标识无效' }
    const crypto = require('crypto')
    const id = crypto.randomUUID()
    const bookDir = join(GUI_DATA_DIR, 'books', id)
    const now = new Date().toISOString()
    const tempName = premise.trim().slice(0, 30) + (premise.trim().length > 30 ? '…' : '')
    const book = {
      id, name: tempName, premise: premise.trim(),
      style: style || 'default', planning_tier: 'short',
      phase: 'init', flow: 'writing', layered: false,
      total_word_count: 0, workspace_dir: bookDir, tags: '',
      created_at: now, updated_at: now, last_opened_at: now,
    }

    try {
      if (!existsSync(bookDir)) mkdirSync(bookDir, { recursive: true })
      getDB().createBook(book)
      log.info('create-book-auto: 书籍创建完成', { id, tempName })

      pendingUserConfirm = false
      await stopAinovelProcess()
      const binary = getEngineBinary()
      if (!existsSync(binary)) return { error: '未找到创作引擎可执行文件: ' + binary }
      applyActiveProviderToBook(id, bookDir)
      const { writingStart, runtimeSync } = getServices()
      runtimeSync.resetPhase()
      const started = writingStart.start({
        bookId: id,
        runId,
        cwd: bookDir,
        args: writingStart.engineArgs(['--prompt', premise.trim()]),
        label: 'create-book-auto',
        onExit: () => {
          try {
            const progJson = readStoreJSON('meta/progress.json', bookDir)
            if (progJson?.novel_name) {
              getDB().updateBook(id, { name: progJson.novel_name, phase: progJson.phase || 'init' })
            }
          } catch (e: any) { log.error('create-book-auto:update-name', e) }
        },
      })
      if (!started) {
        return { error: '启动创作引擎失败' }
      }
      const health = await waitForStartup(state.ainovelProcess, 'create-book-auto')
      if (!health.ok) {
        log.error('create-book-auto:startup-failed', health.error)
        return { error: health.error || '引擎启动失败' }
      }
      log.info('create-book-auto: 内部引擎已启动', { id, bookDir })
      return { book: { ...book, completedCount: 0, totalWordCount: 0, createdAt: now, lastOpenedAt: now, workspaceDir: bookDir }, runId: state.activeWritingRunId, error: null }
    } catch (e: any) {
      log.error('create-book-auto', e)
      return { error: e?.message || '启动创作引擎失败' }
    }
  })
}

function stopAinovelProcess() {
  return getServices().writingProcess.stop()
}

function getActiveWritingBookId() {
  // 禁止回落到「书库第一本」，否则会把指令/元数据写到错误书籍
  return state.activeWritingBookId || ''
}

module.exports = { register, stopAinovelProcess, applyActiveProviderToBook, getActiveProviderDisplay }
