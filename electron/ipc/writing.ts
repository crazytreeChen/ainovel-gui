export {}

/**
 * 创作控制 IPC（start/resume/pause/stop + 流式输出）
 */
const { state, getDB, getAinovelBinary } = require('../context')
const { createLogger } = require('../logger')
const { join } = require('path')
const { existsSync, mkdirSync, readFileSync } = require('fs')
const { spawn } = require('child_process')

const log = createLogger('ipc:writing')

/**
 * 解析引擎 stderr 输出并写入 engineEvents，自动跳过连续重复行。
 * headless 模式中同一工具事件可能通过 ensureSubagentToolStarted 和
 * ProgressToolStart 两条路径各输出一次，此处按 category+summary 去重。
 */
function parseStderrLine(line: string) {
  const match = line.match(/\[(\d{2}:\d{2}:\d{2})\]\s+\[(\w+)\]\s+(.*)/)
  if (!match) return
  const summary = match[3].trim()
  // 跳过空白行（引擎偶发输出空事件的防御性过滤）
  if (!summary) return
  const timeStr = match[1]
  const category = match[2]
  // 跳过连续重复行（同 category + 同 summary）
  const prev = state._lastStderrEvent
  if (prev && prev.category === category && prev.summary === summary) return
  state._lastStderrEvent = { category, summary }
  const now = new Date()
  const ts = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}T${timeStr}`
  state.engineEvents.push({ time: ts, category, summary, detail: '', agent: '', depth: 0, level: category === 'ERROR' ? 'error' : category === 'WARN' ? 'warn' : 'info', duration: 0, bookId: state.activeWritingBookId || '' })
}

function parseStderr(text: string) {
  for (const line of text.split('\n').filter(Boolean)) {
    parseStderrLine(line)
  }
  if (state.engineEvents.length > 2000) state.engineEvents.splice(0, state.engineEvents.length - 2000)
}

/** 启动成功判定窗口：spawn 后需保持运行，秒退即失败 */
const STARTUP_HEALTH_MS = 2800

type WritingStartResult = { ok: boolean; error?: string }

/** CLI 真配置路径：output/novel/meta/run.json */
function bookRunJsonPath(cwd: string): string {
  const { join: pJoin } = require('path')
  return pJoin(cwd, 'output', 'novel', 'meta', 'run.json')
}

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

/**
 * 启动 CLI 并等待健康窗口：
 * - 窗口内退出 => ok:false + 真实错误
 * - 窗口后仍存活 => ok:true
 */
function spawnWritingEngine(opts: {
  binary: string
  args: string[]
  cwd: string
  bookId: string
  logLabel: string
}): Promise<WritingStartResult> {
  const { binary, args, cwd, bookId, logLabel } = opts
  return new Promise((resolve) => {
    let startupSettled = false
    let stderrData = ''
    let healthTimer: ReturnType<typeof setTimeout> | null = null

    const settle = (result: WritingStartResult) => {
      if (startupSettled) return
      startupSettled = true
      if (healthTimer) clearTimeout(healthTimer)
      resolve(result)
    }

    let proc: any
    try {
      proc = spawn(binary, args, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      })
    } catch (e: any) {
      resolve({ ok: false, error: e?.message || 'spawn 失败' })
      return
    }

    state.ainovelProcess = proc
    state.outputDir = cwd
    state.activeWritingBookId = bookId || ''
    state.lastWritingExitCode = null

    proc.stderr.on('data', (data: any) => {
      const text = data.toString()
      stderrData += text
      parseStderr(text)
    })

    let streamMode = 'content'
    let streamBuf = ''
    let streamTimer: ReturnType<typeof setTimeout> | null = null
    proc.stdout.on('data', (data: any) => {
      const text = data.toString()
      const clean = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      if (!clean || !state.mainWindow || state.mainWindow.isDestroyed()) return
      const tIdx = clean.indexOf('[T]')
      const cIdx = clean.indexOf('[C]')
      if (tIdx >= 0 || cIdx >= 0) {
        if (streamBuf && streamBuf.trim()) {
          state.mainWindow.webContents.send(
            'stream-output',
            JSON.stringify({ type: streamMode, text: streamBuf.trim() }),
          )
          streamBuf = ''
        }
        if (tIdx >= 0) streamMode = 'thinking'
        if (cIdx >= 0) streamMode = 'content'
        const idx = tIdx >= 0 ? tIdx + 3 : cIdx + 3
        const rest = clean.substring(idx).trim()
        if (rest) streamBuf = rest
      } else {
        streamBuf += clean
      }
      if (streamBuf.length > 100 && streamBuf.trim()) {
        state.mainWindow.webContents.send(
          'stream-output',
          JSON.stringify({ type: streamMode, text: streamBuf.trim() }),
        )
        streamBuf = ''
      }
      if (!streamTimer) {
        streamTimer = setTimeout(() => {
          streamTimer = null
          if (streamBuf && streamBuf.trim()) {
            state.mainWindow.webContents.send(
              'stream-output',
              JSON.stringify({ type: streamMode, text: streamBuf.trim() }),
            )
            streamBuf = ''
          }
        }, 500)
      }
    })

    proc.on('exit', (code: number | null) => {
      state.lastWritingExitCode = code
      state.ainovelProcess = null
      stopRuntimeSync()
      if (code !== 0 && stderrData) {
        log.error(logLabel + ':exit', { code, stderr: stderrData.slice(-2000) })
      }
      if (!startupSettled) {
        const detail = extractCliError(stderrData)
        settle({
          ok: false,
          error: detail || ('引擎启动失败（退出码 ' + (code ?? -1) + '）'),
        })
      }
      sendProcessExited(code)
    })

    proc.on('error', (err: Error) => {
      log.error(logLabel + ':error', err.message)
      state.lastWritingExitCode = -1
      state.ainovelProcess = null
      stopRuntimeSync()
      if (!startupSettled) settle({ ok: false, error: err.message })
      sendProcessExited(-1)
    })

    startRuntimeSync()

    healthTimer = setTimeout(() => {
      if (state.ainovelProcess === proc && proc.exitCode === null) {
        settle({ ok: true })
        return
      }
      if (!startupSettled) {
        const detail = extractCliError(stderrData)
        settle({ ok: false, error: detail || '引擎未能保持运行' })
      }
    }, STARTUP_HEALTH_MS)
  })
}

/** 解析书籍工作目录 */
function resolveBookCwd(bookId: string): string {
  const { join: pJoin } = require('path')
  const { existsSync: fExists, mkdirSync: fMkdir } = require('fs')
  const { homedir } = require('os')
  let cwd = ''
  if (bookId) {
    try {
      const book = getDB().getBook(bookId)
      if (book?.workspace_dir) cwd = book.workspace_dir
    } catch (e: any) {
      log.error('resolveBookCwd:getBook', e)
    }
    if (!cwd) {
      cwd = pJoin(homedir(), '.ainovel-gui', 'books', bookId)
      try { getDB().updateBook(bookId, { workspace_dir: cwd }) } catch {}
    }
  }
  if (!cwd) cwd = state.outputDir || pJoin(homedir(), '.ainovel-gui', 'books', 'default')
  if (!fExists(cwd)) fMkdir(cwd, { recursive: true })
  return cwd
}

/**
 * headless 启动参数：
 * - 引擎 Resume 仅在 label 非空时成立；phase=init/complete 或无 progress 必须带 --prompt
 * - 可恢复阶段：仅 --headless
 * - 新建/init：--headless --prompt <premise|hint>
 */
function buildHeadlessArgs(bookId: string, promptHint?: string): { args: string[]; cwd: string; mode: 'resume' | 'prompt'; phase: string; error?: string } {
  const { join: pJoin } = require('path')
  const { existsSync: fExists, readFileSync: fRead } = require('fs')
  const cwd = resolveBookCwd(bookId)
  const progressCandidates = [
    pJoin(cwd, 'output', 'novel', 'meta', 'progress.json'),
    pJoin(cwd, 'meta', 'progress.json'),
  ]
  let phase = ''
  try {
    for (const progressPath of progressCandidates) {
      if (!fExists(progressPath)) continue
      const progress = JSON.parse(fRead(progressPath, 'utf8'))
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
function register(ipcMain: Electron.IpcMain) {
  ipcMain.handle('start-writing', async (_e: Electron.IpcMainInvokeEvent, _prompt: string, bookId: string): Promise<WritingStartResult> => {
    await stopAinovelProcess()
    const binary = getAinovelBinary()
    if (!existsSync(binary)) {
      return { ok: false, error: '未找到 ainovel-cli 可执行文件: ' + binary }
    }
    const built = buildHeadlessArgs(bookId || '', _prompt || '')
    if (built.error) return { ok: false, error: built.error }
    const cwd = built.cwd
    if (!existsSync(cwd)) mkdirSync(cwd, { recursive: true })
    applyActiveProviderToBook(bookId || '', cwd)
    log.info('start-writing', { bookId, mode: built.mode, phase: built.phase, cwd })
    return spawnWritingEngine({
      binary,
      args: built.args,
      cwd,
      bookId: bookId || '',
      logLabel: 'start-writing',
    })
  })

  ipcMain.handle('resume-writing', async (_e: Electron.IpcMainInvokeEvent, bookId: string): Promise<WritingStartResult> => {
    await stopAinovelProcess()
    const binary = getAinovelBinary()
    if (!existsSync(binary)) {
      return { ok: false, error: '未找到 ainovel-cli 可执行文件: ' + binary }
    }
    const built = buildHeadlessArgs(bookId || '')
    if (built.error) return { ok: false, error: built.error }
    const cwd = built.cwd
    if (!existsSync(cwd)) mkdirSync(cwd, { recursive: true })
    applyActiveProviderToBook(bookId || '', cwd)
    log.info('resume-writing', { bookId, mode: built.mode, phase: built.phase, cwd })
    return spawnWritingEngine({
      binary,
      args: built.args,
      cwd,
      bookId: bookId || '',
      logLabel: 'resume-writing',
    })
  })

  ipcMain.handle('send-input', async (_e: Electron.IpcMainInvokeEvent, text: string, bookIdArg?: string) => {
    const now = new Date()
    const timeStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}T${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`
    const bookId = bookIdArg || getActiveWritingBookId()

    // 进程正在运行：写入 stdin
    if (state.ainovelProcess && state.ainovelProcess.stdin && state.ainovelProcess.exitCode === null) {
      try {
        // 先 SIGINT 暂停当前工作，再发送干预
        try {
          if (state.ainovelProcess.exitCode === null) {
            state.ainovelProcess.kill('SIGINT')
          }
        } catch (e: any) { /* 进程可能已退出，忽略 */ }
        // 短暂等待让 CLI 进入输入处理状态
        await new Promise(r => setTimeout(r, 100))
        state.ainovelProcess.stdin.write(text + '\n')
        state.engineEvents.push({ time: timeStr, category: 'USER', summary: text.slice(0, 120), detail: text, agent: '', depth: 0, level: 'info', duration: 0, bookId: state.activeWritingBookId || bookId || '' })
        return true
      } catch (e: any) { log.error('send-input', e); return false }
    }

    // 进程未运行（规划暂停/已退出）：保存为 pending_steer，下次恢复时生效
    if (bookId) {
      try {
        const db = getDB()
        const existing = db.getRunMeta(bookId) || {}
        db.saveRunMeta(bookId, { ...existing, pending_steer: text, pending_steer_at: timeStr })
        // 只写 CLI 主路径 output/novel/meta/run.json
        const { existsSync: fExists, writeFileSync: fWrite, mkdirSync: fMkdir, readFileSync: fRead } = require('fs')
        const { dirname: fDirname } = require('path')
        const dir = resolveBookCwd(bookId)
        const runJsonPath = bookRunJsonPath(dir)
        if (fExists(runJsonPath)) {
          const raw = JSON.parse(fRead(runJsonPath, 'utf8') || '{}') || {}
          raw.pending_steer = text
          raw.pending_steer_at = timeStr
          fWrite(runJsonPath, JSON.stringify(raw, null, 2), 'utf8')
        } else {
          const metaDir = fDirname(runJsonPath)
          if (!fExists(metaDir)) fMkdir(metaDir, { recursive: true })
          fWrite(runJsonPath, JSON.stringify({ pending_steer: text, pending_steer_at: timeStr }, null, 2), 'utf8')
        }
        state.engineEvents.push({ time: timeStr, category: 'USER', summary: text.slice(0, 120), detail: text, agent: '', depth: 0, level: 'info', duration: 0, bookId: state.activeWritingBookId || bookId || '' })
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
   * 重置 pendingUserConfirm 标志，重新 spawn CLI 恢复创作
   */
  ipcMain.handle('confirm-continue-writing', async (_e: Electron.IpcMainInvokeEvent, bookId: string): Promise<WritingStartResult> => {
    await stopAinovelProcess()
    pendingUserConfirm = false
    lastPhase = ''
    log.info('confirm-continue-writing: 用户确认继续', { bookId })
    const binary = getAinovelBinary()
    if (!existsSync(binary)) {
      return { ok: false, error: '未找到 ainovel-cli 可执行文件: ' + binary }
    }
    const built = buildHeadlessArgs(bookId || '')
    if (built.error) return { ok: false, error: built.error }
    const cwd = built.cwd
    if (!existsSync(cwd)) mkdirSync(cwd, { recursive: true })
    applyActiveProviderToBook(bookId || '', cwd)
    return spawnWritingEngine({
      binary,
      args: built.args,
      cwd,
      bookId: bookId || '',
      logLabel: 'confirm-continue-writing',
    })
  })

  // 模型切换后：同步当前启用模型到指定书籍（run_meta + run.json）
  ipcMain.handle('apply-provider-to-book', async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const id = bookId || state.activeWritingBookId || ''
    if (!id) return false
    try {
      const cwd = resolveBookCwd(id)
      applyActiveProviderToBook(id, cwd)
      return true
    } catch (e: any) {
      log.error('apply-provider-to-book', e)
      return false
    }
  })

  // ── 运行时读取（快照/事件/章节）──
  ipcMain.handle('get-snapshot', createSnapshotHandler())
  ipcMain.handle('get-events', createEventsHandler())
  ipcMain.handle('clear-events', () => {
    state.engineEvents.length = 0
    return true
  })
  ipcMain.handle('read-chapter', async (_e: Electron.IpcMainInvokeEvent, ch: string, bookId?: string) => {
    const bookDir = resolveBookDirReadOnly(bookId || state.activeWritingBookId || undefined)
    if (!bookDir) return ''
    const candidates = [
      join(bookDir, 'chapters', `${String(ch).padStart(2, '0')}.md`),
      join(bookDir, 'output', 'novel', 'chapters', `${String(ch).padStart(2, '0')}.md`),
      join(bookDir, 'output', 'chapters', `${String(ch).padStart(2, '0')}.md`),
    ]
    for (const f of candidates) {
      if (existsSync(f)) {
        try { return readFileSync(f, 'utf8') } catch (e: any) { return '' }
      }
    }
    return ''
  })

  ipcMain.handle('list-chapters', async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const targetId = bookId || state.activeWritingBookId || ''
    const bookDir = resolveBookDirReadOnly(targetId || undefined)
    if (!bookDir) return []
    let chDir = join(bookDir, 'chapters')
    if (!existsSync(chDir)) {
      chDir = join(bookDir, 'output', 'novel', 'chapters')
      if (!existsSync(chDir)) return []
    }
    const { readdirSync } = require('fs')
    const files = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
    const progress = readStoreJSONAny(
      ['meta/progress.json', 'output/novel/meta/progress.json', 'progress.json'],
      bookDir,
    )
    const titles = progress?.chapterTitles || progress?.chapter_titles || {}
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
    
    // 3. 停止已有进程，启动 CLI 带 --prompt
    await stopAinovelProcess()
    const binary = getAinovelBinary()
    if (!fExists(binary)) return { error: '未找到 ainovel-cli 二进制文件', book: { ...book, completedCount: 0 } }
    
    const args = ['--headless', '--prompt', premise.trim()]
    if (state.configPath) args.push('--config', state.configPath)
    
    try {
      state.outputDir = bookDir
      state.activeWritingBookId = id
      state.lastWritingExitCode = null
      state.ainovelProcess = spawn(binary, args, {
        cwd: bookDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      })
      
      // 收集 stderr（事件日志）
      let stderrData = ''
      state.ainovelProcess.stderr.on('data', (data: any) => {
        const text = data.toString(); stderrData += text
        parseStderr(text)
      })
      
      // 处理 stdout（流式输出）
      let streamBuf = '', streamMode = 'content'
      let streamTimer: ReturnType<typeof setTimeout> | null = null
      state.ainovelProcess.stdout.on('data', (data: any) => {
        const text = data.toString()
        const clean = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        if (!clean || !state.mainWindow || state.mainWindow.isDestroyed()) return
        const tIdx = clean.indexOf('[T]'), cIdx = clean.indexOf('[C]')
        if (tIdx >= 0 || cIdx >= 0) {
          if (streamBuf && streamBuf.trim()) { state.mainWindow.webContents.send('stream-output', JSON.stringify({ type: streamMode, text: streamBuf.trim() })); streamBuf = '' }
          if (tIdx >= 0) streamMode = 'thinking'
          if (cIdx >= 0) streamMode = 'content'
          const idx = tIdx >= 0 ? tIdx + 3 : cIdx + 3
          const rest = clean.substring(idx).trim()
          if (rest) streamBuf = rest
        } else { streamBuf += clean }
        if (streamBuf.length > 100 && streamBuf.trim()) { state.mainWindow.webContents.send('stream-output', JSON.stringify({ type: streamMode, text: streamBuf.trim() })); streamBuf = '' }
        if (!streamTimer) { streamTimer = setTimeout(() => { streamTimer = null; if (streamBuf && streamBuf.trim()) { state.mainWindow.webContents.send('stream-output', JSON.stringify({ type: streamMode, text: streamBuf.trim() })); streamBuf = '' } }, 500) }
      })
      
      state.ainovelProcess.on('exit', (code: number | null) => {
        state.lastWritingExitCode = code
        stopRuntimeSync(); state.ainovelProcess = null
        if (code !== 0 && stderrData) log.error('create-book-auto:exit', { code, stderr: stderrData.slice(-2000) })
        sendProcessExited(code)
        // 尝试读取生成的书籍名称更新 SQLite
        try {
          const progJson = readStoreJSON('meta/progress.json')
          if (progJson?.novel_name) {
            getDB().updateBook(id, { name: progJson.novel_name, phase: progJson.phase || 'init' })
          }
        } catch (e: any) { log.error('create-book-auto:update-name', e) }
      })
      state.ainovelProcess.on('error', (err: Error) => {
        log.error('create-book-auto:error', err.message)
        state.lastWritingExitCode = -1
        stopRuntimeSync(); state.ainovelProcess = null
        sendProcessExited(-1)
      })
      
      startRuntimeSync()
      const health = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        let settled = false
        const done = (r: { ok: boolean; error?: string }) => {
          if (settled) return
          settled = true
          clearTimeout(t)
          resolve(r)
        }
        const t = setTimeout(() => {
          if (state.ainovelProcess && state.ainovelProcess.exitCode === null) done({ ok: true })
          else done({ ok: false, error: extractCliError(stderrData) || '引擎未能保持运行' })
        }, STARTUP_HEALTH_MS)
        const proc = state.ainovelProcess
        if (!proc) {
          done({ ok: false, error: '引擎进程未创建' })
          return
        }
        if (proc.exitCode !== null) {
          done({ ok: false, error: extractCliError(stderrData) || ('引擎退出码 ' + proc.exitCode) })
          return
        }
        proc.once('exit', (code: number | null) => {
          done({
            ok: false,
            error: extractCliError(stderrData) || ('引擎启动失败（退出码 ' + (code ?? -1) + '）'),
          })
        })
      })
      if (!health.ok) {
        log.error('create-book-auto:startup-failed', health.error)
        return { book: null, error: health.error || '引擎启动失败' }
      }
      log.info('create-book-auto: CLI 已启动', { id, bookDir })
      return { book: { ...book, completedCount: 0 }, error: null }
    } catch (e: any) {
      log.error('create-book-auto:spawn', e)
      return { error: e.message || '启动创作引擎失败', book: { ...book, completedCount: 0 } }
    }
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

function getBookForSnapshot(bookId?: string) {
  const db = getDB()
  // 指定 bookId 时只查该书，禁止回落到其它书籍（切书串数据的根因之一）
  if (bookId) {
    return db.getBook(bookId) || null
  }
  if (state.activeWritingBookId) {
    const book = db.getBook(state.activeWritingBookId)
    if (book) return book
  }
  return null
}

/** 只读解析书籍目录，不创建、不回落到上一本书的 outputDir */
function resolveBookDirReadOnly(bookId?: string): string | null {
  if (!bookId) {
    if (state.activeWritingBookId) return resolveBookDirReadOnly(state.activeWritingBookId)
    return state.outputDir || null
  }
  try {
    const book = getDB().getBook(bookId)
    if (book?.workspace_dir) return book.workspace_dir
  } catch (e: any) {
    log.error('resolveBookDirReadOnly:getBook', e)
  }
  try {
    const { join: pJoin } = require('path')
    const { homedir } = require('os')
    const { existsSync: fExists } = require('fs')
    const candidate = pJoin(homedir(), '.ainovel-gui', 'books', bookId)
    if (fExists(candidate)) return candidate
  } catch {}
  return null
}

function getBookRuntimeDir(bookId?: string) {
  const id = bookId || state.activeWritingBookId || ''
  if (!id) return state.outputDir || null
  // 当前正在写作的书：优先进程 cwd / outputDir
  if (state.activeWritingBookId && id === state.activeWritingBookId) {
    return findActiveBookDir() || state.outputDir || resolveBookDirReadOnly(id)
  }
  // 其它书：绝不能回落到 state.outputDir（那是上一本的目录）
  return resolveBookDirReadOnly(id)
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

  // 单一真源：书籍 cwd 下 CLI 路径 output/novel/meta/run.json
  let root = cwd || ''
  if (!root) {
    try {
      const book = getDB().getBook(bookId)
      if (book?.workspace_dir) root = book.workspace_dir
    } catch {}
  }
  if (!root) root = resolveBookCwd(bookId)

  const { existsSync: fExists, mkdirSync: fMkdir, readFileSync: fRead, writeFileSync: fWrite } = require('fs')
  const { dirname: fDirname } = require('path')
  const runPath = bookRunJsonPath(root)
  try {
    let data: any = {}
    if (fExists(runPath)) {
      data = JSON.parse(fRead(runPath, 'utf8') || '{}') || {}
    } else {
      const dir = fDirname(runPath)
      if (!fExists(dir)) fMkdir(dir, { recursive: true })
    }
    data.provider = cur.provider || data.provider || ''
    data.model = cur.model || data.model || ''
    if (!data.started_at) data.started_at = new Date().toISOString()
    fWrite(runPath, JSON.stringify(data, null, 2), 'utf8')
    log.info('applyActiveProviderToBook:run.json', { bookId, runPath, provider: data.provider, model: data.model })
  } catch (e: any) {
    log.warn('applyActiveProviderToBook:run.json', e?.message || e)
  }
}

function createSnapshotHandler() {
  return async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const snap = createEmptySnapshot()
    const activeBook = getBookForSnapshot(bookId)
    const activeBookId = activeBook?.id || bookId || ''
    const processAlive = state.ainovelProcess !== null && state.ainovelProcess.exitCode === null
    // 仅当查看的书就是当前写作书时，才显示 running
    const isThisBookRunning = processAlive && !!activeBookId && activeBookId === (state.activeWritingBookId || '')
    snap.runtimeState = isThisBookRunning ? 'running' : 'idle'
    snap.isRunning = isThisBookRunning
    try {
      if (activeBook) {
        snap.novelName = activeBook.name || ''; snap.style = activeBook.style || ''
        snap.phase = activeBook.phase || 'init'; snap.totalWordCount = activeBook.totalWordCount || 0; snap.completedCount = activeBook.completedCount || 0
      }
    } catch (e: any) { log.error('snapshot:book', e) }
    if (activeBookId) {
      if (isThisBookRunning) { fillRunningSnapshot(snap, activeBookId) }
      else { fillDbSnapshot(snap, activeBookId) }
      try { applyUsageSnapshot(snap, getDB().getUsageStats(activeBookId)) } catch (e: any) { log.error('snapshot:usage', e) }
      snap.statusLabel = deriveStatusLabel(snap)
      fillFallbackData(snap, activeBookId)
    }
    // 运行中：显示本书 run 模型；空闲：显示全局当前启用
    {
      const cur = getActiveProviderDisplay()
      if (!isThisBookRunning && cur.provider) {
        snap.provider = cur.name || cur.provider
        if (cur.model) snap.modelName = cur.model
      } else if (snap.provider) {
        try {
          const cfg = getDB().getConfig('provider_config') || {}
          const p = cfg.providers?.[snap.provider]
          if (p?.name) snap.provider = p.name
        } catch {}
      } else if (cur.provider) {
        snap.provider = cur.name || cur.provider
        if (cur.model) snap.modelName = cur.model
      }
    }
    return snap
  }
}

function loadCheckpointEvents(bookDir: string) {
  const { existsSync, readFileSync } = require('fs')
  const { join } = require('path')
  const candidates = [
    join(bookDir, 'meta', 'checkpoints.jsonl'),
    join(bookDir, 'output', 'meta', 'checkpoints.jsonl'),
    join(bookDir, 'output', 'novel', 'meta', 'checkpoints.jsonl'),
  ]
  const finalPath = candidates.find((p: string) => existsSync(p))
  if (!finalPath) return []
  try {
    const raw = readFileSync(finalPath, 'utf8')
    return raw.split('\n').filter(Boolean).slice(-500).map((line: string) => {
      try {
        const p = JSON.parse(line)
        return { time: p.time || '', category: p.category || 'SYSTEM', summary: p.summary || '', detail: p.detail || '', agent: p.agent || '', depth: p.depth || 0, level: p.level || 'info', duration: p.duration || 0, bookId: p.bookId || '' }
      } catch (e: any) {
        return { time: '', category: 'SYSTEM', summary: line, detail: '', agent: '', depth: 0, level: 'info', duration: 0, bookId: '' }
      }
    })
  } catch (e: any) {
    log.warn('get-events:read', e?.message || e)
    return []
  }
}

function createEventsHandler() {
  return async (_e: Electron.IpcMainInvokeEvent, bookId?: string) => {
    const targetId = bookId || state.activeWritingBookId || ''
    // 内存事件：按 bookId 过滤，避免切书后仍显示上一本日志
    if (state.engineEvents.length > 0) {
      const filtered = state.engineEvents.filter((ev: any) => {
        if (!targetId) return true
        if (!ev.bookId) return targetId === (state.activeWritingBookId || '')
        return ev.bookId === targetId
      })
      if (filtered.length > 0) return filtered.slice(-500)
    }
    const bookDir = resolveBookDirReadOnly(targetId || undefined)
    if (!bookDir) return []
    return loadCheckpointEvents(bookDir)
  }
}

function applyProgressSnapshot(snap: any, progress: any) {
  if (!progress) return
  const contextPercent = progress.context_percent ?? progress.contextPercent
  const contextTokens = progress.context_tokens ?? progress.contextTokens
  const contextWindow = progress.context_window ?? progress.contextWindow
  const cacheRead = progress.cache_read ?? progress.cacheRead ?? progress.cache_read_tokens
  const cacheWrite = progress.cache_write ?? progress.cacheWrite ?? progress.cache_write_tokens
  if (contextPercent !== undefined) snap.contextPercent = Number(contextPercent) || 0
  if (contextTokens !== undefined) snap.contextTokens = Number(contextTokens) || 0
  if (contextWindow !== undefined) snap.contextWindow = Number(contextWindow) || 0
  if (cacheRead !== undefined) snap.cacheReadTokens = Number(cacheRead) || 0
  if (cacheWrite !== undefined) snap.cacheWriteTokens = Number(cacheWrite) || 0
}

function applyUsageSnapshot(snap: any, usage: any) {
  if (!usage) return
  snap.totalInputTokens = usage.total_input || 0
  snap.totalOutputTokens = usage.total_output || 0
  snap.totalCostUSD = usage.total_cost || 0
  snap.totalSavedUSD = usage.total_saved || 0
  snap.cacheReadTokens = usage.cache_read || 0
  snap.cacheWriteTokens = usage.cache_write || 0
}

function syncRuntimeMetaAndUsage(bookId: string, snap: any) {
  if (!bookId) return
  const runtimeDir = getBookRuntimeDir(bookId)
  try {
    const meta = readStoreJSONAny(['run.json', 'meta/run.json'], runtimeDir || undefined)
    if (meta) getDB().saveRunMeta(bookId, meta)
  } catch (e: any) { log.error('snapshot:sync-run-meta', e) }
  try {
    const usage = readStoreJSONAny(['usage.json', 'meta/usage.json'], runtimeDir || undefined)
    if (usage) getDB().saveUsageStats(bookId, usage)
  } catch (e: any) { log.error('snapshot:sync-usage', e) }
  try {
    const meta = getDB().getRunMeta(bookId)
    if (meta) {
      snap.provider = meta.provider || snap.provider || ''
      snap.modelName = meta.model || snap.modelName || ''
      snap.pendingSteer = meta.pending_steer || snap.pendingSteer || ''
    }
  } catch (e: any) { log.error('snapshot:apply-run-meta', e) }
  try { applyUsageSnapshot(snap, getDB().getUsageStats(bookId)) } catch (e: any) { log.error('snapshot:apply-usage', e) }
}

function fillRunningSnapshot(snap: any, bookId: string) {
  const runtimeDir = getBookRuntimeDir(bookId)
  const progress = readStoreJSONAny(['progress.json', 'meta/progress.json'], runtimeDir || undefined)
  if (progress) {
    if (progress.novel_name) snap.novelName = progress.novel_name
    snap.phase = progress.phase || snap.phase; snap.flow = progress.flow || ''
    const completed = progress.completed_chapters || []
    snap.completedCount = completed.length > 0 ? completed.length : snap.completedCount
    snap.totalChapters = progress.total_chapters || 0; snap.totalWordCount = progress.total_word_count || snap.totalWordCount
    snap.inProgressChapter = progress.in_progress_chapter || 0; snap.currentChapter = progress.current_chapter || 0
    // pending_rewrites 可能是 []int 或 []PendingRewrite 对象数组，统一提取章节号
    const rawPending = progress.pending_rewrites || []
    snap.pendingRewrites = Array.isArray(rawPending)
      ? rawPending.map((p: any) => typeof p === 'object' ? p.chapter : p).filter((n: any) => typeof n === 'number' && n > 0)
      : []
    snap.rewriteReason = progress.rewrite_reason || ''
    snap.layered = progress.layered || false
    applyProgressSnapshot(snap, progress)
    if (progress.current_volume && progress.current_arc) snap.currentVolumeArc = `第${progress.current_volume}卷·第${progress.current_arc}弧`
    if (completed.length > 0) {
      const last = completed[completed.length - 1]; const wc = (progress.chapter_word_counts || {})[last] || ''
      snap.lastCommitSummary = `第${last}章 ${wc}字`
    }
  }

  // 补充大纲列表：优先从 DB chapters 表（已由 startRuntimeSync 同步），合并 outline_entries
  try {
    if (bookId) {
      const dbChapters = getDB().listChapters(bookId)
      if (dbChapters?.length) {
        snap.outline = dbChapters.slice(-30).map((c: any) => ({
          chapter: c.num, title: c.title || `第${c.num}章`, coreEvent: '',
        }))
      }
      // 从 outline_entries 补充 coreEvent 和大纲独有条目
      const dbEntries = getDB().getOutlineEntries(bookId)
      if (dbEntries?.length) {
        const chMap = new Map<number, any>(snap.outline.map((o: any) => [o.chapter, o]))
        for (const e of dbEntries) {
          const ch = e.chapter || 0
          let existing = chMap.get(ch)
          if (existing) {
            if (e.core_event) existing.coreEvent = e.core_event
          } else {
            chMap.set(ch, { chapter: ch, title: e.title || '', coreEvent: e.core_event || '' })
          }
        }
        snap.outline = Array.from(chMap.values()).sort((a: any, b: any) => a.chapter - b.chapter).slice(-30)
      }
      // 如果 outline 为空（还未开始写章节），从分层大纲 arc_chapters 提取规划章节
      if (!snap.outline || snap.outline.length === 0) {
        const arcChs = getDB().getArcChapters(bookId)
        if (arcChs?.length) {
          snap.outline = arcChs.slice(-30).map((ac: any, idx: number) => ({
            chapter: idx + 1,
            title: ac.title || `第${idx + 1}章`,
            coreEvent: ac.core_event || '',
          }))
          snap.totalOutlineCount = arcChs.length
          snap.layered = true
        }
      }
      snap.totalOutlineCount = snap.outline.length
    }
  } catch (e: any) { log.error('fillRunningSnapshot:outline', e) }
  syncRuntimeMetaAndUsage(bookId, snap)
}

function fillDbSnapshot(snap: any, bookId: string) {
  try {
    if (!bookId) return
    try { const fullBook = getDB().getBook(bookId); if (fullBook?.premise) snap.premise = fullBook.premise.slice(0, 200) } catch (e: any) { log.error('snapshot:premise', e) }
    try { const chars = getDB().getCharacters(bookId); if (chars?.length) snap.characters = chars.map((c: any) => c.name + (c.role ? `（${c.role}）` : '')) } catch (e: any) { log.error('snapshot:chars', e) }
    try {
      const dbChapters = getDB().listChapters(bookId)
      if (dbChapters?.length) {
        snap.outline = dbChapters.slice(-30).map((c: any) => ({
          chapter: c.num, title: c.title || `第${c.num}章`, coreEvent: '',
        }))
      }
      const entries = getDB().getOutlineEntries(bookId)
      if (entries?.length) {
        const chMap = new Map<number, any>(snap.outline.map((o: any) => [o.chapter, o]))
        for (const e of entries) {
          const ch = e.chapter || 0
          const existing = chMap.get(ch)
          if (existing) { if (e.core_event) existing.coreEvent = e.core_event }
          else { chMap.set(ch, { chapter: ch, title: e.title || '', coreEvent: e.core_event || '' }) }
        }
        snap.outline = Array.from(chMap.values()).sort((a: any, b: any) => a.chapter - b.chapter).slice(-30)
      }
      // 如果 outline 为空，从分层大纲 arc_chapters 提取规划章节
      if (!snap.outline || snap.outline.length === 0) {
        const arcChs = getDB().getArcChapters(bookId)
        if (arcChs?.length) {
          snap.outline = arcChs.slice(-30).map((ac: any, idx: number) => ({
            chapter: idx + 1,
            title: ac.title || `第${idx + 1}章`,
            coreEvent: ac.core_event || '',
          }))
          snap.totalOutlineCount = arcChs.length
          snap.layered = true
        }
      }
      snap.totalOutlineCount = snap.outline.length
    } catch (e: any) { log.error('snapshot:outline', e) }
    try { const compass = getDB().getCompass(bookId); if (compass) { snap.compassDirection = compass.endingDirection || ''; snap.compassScale = compass.estimatedScale || '' } } catch (e: any) { log.error('snapshot:compass', e) }
    try { const reviews = getDB().getReviews(bookId); if (reviews?.length) { const last = reviews[reviews.length - 1]; snap.lastReviewSummary = last.summary ? `第${last.chapter}章: ${last.summary.slice(0, 80)}` : '' } } catch (e: any) { log.error('snapshot:reviews', e) }
    try { applyUsageSnapshot(snap, getDB().getUsageStats(bookId)) } catch (e: any) { log.error('snapshot:usage', e) }
    try { const meta = getDB().getRunMeta(bookId); if (meta) { snap.provider = meta.provider || ''; snap.modelName = meta.model || ''; snap.pendingSteer = meta.pending_steer || '' } } catch (e: any) { log.error('snapshot:meta', e) }
    try {
      const prog = getDB().database.prepare('SELECT * FROM progress WHERE book_id=?').get(bookId)
      if (prog) {
        snap.layered = !!prog.layered
        if (prog.total_chapters > 0) snap.totalChapters = prog.total_chapters
        snap.completedCount = (() => { try { return JSON.parse(prog.completed_chapters || '[]').length } catch { return 0 } })()
        snap.flow = prog.flow || snap.flow
        snap.inProgressChapter = prog.in_progress_chapter || 0
        snap.currentChapter = prog.current_chapter || 0
      }
    } catch (e: any) { log.error('snapshot:prog', e) }
    try {
      const runtimeDir = getBookRuntimeDir(bookId)
      const progress = readStoreJSONAny(['progress.json', 'meta/progress.json'], runtimeDir || undefined)
      applyProgressSnapshot(snap, progress)
    } catch (e: any) { log.error('snapshot:progress-json', e) }
    syncRuntimeMetaAndUsage(bookId, snap)
  } catch (e: any) { log.error('snapshot:db', e) }
}

function fillFallbackData(snap: any, bookId: string) {
  try {
    if (!bookId) return
    try { const fullBook = getDB().getBook(bookId); if (fullBook?.premise && !snap.premise) snap.premise = fullBook.premise.slice(0, 200) } catch (e: any) { log.error('snapshot:fallback-premise', e) }
    try { const chars = getDB().getCharacters(bookId); if (chars?.length && !snap.characters.length) snap.characters = chars.map((c: any) => c.name + (c.role ? `（${c.role}）` : '')) } catch (e: any) { log.error('snapshot:fallback-chars', e) }
    try { if (!snap.outline.length) {
      const dbChapters = getDB().listChapters(bookId)
      if (dbChapters?.length) {
        snap.outline = dbChapters.slice(-30).map((c: any) => ({ chapter: c.num, title: c.title || `第${c.num}章`, coreEvent: '' }))
      }
      const dbEntries = getDB().getOutlineEntries(bookId)
      if (dbEntries?.length) {
        const chMap = new Map<number, any>(snap.outline.map((o: any) => [o.chapter, o]))
        for (const e of dbEntries) {
          const ch = e.chapter || 0
          const existing = chMap.get(ch)
          if (existing) { if (e.core_event) existing.coreEvent = e.core_event }
          else { chMap.set(ch, { chapter: ch, title: e.title || '', coreEvent: e.core_event || '' }) }
        }
        snap.outline = Array.from(chMap.values()).sort((a: any, b: any) => a.chapter - b.chapter).slice(-30)
      }
      snap.totalOutlineCount = snap.outline.length
    } } catch (e: any) { log.error('snapshot:fallback-outline', e) }
    try { if (!snap.compassDirection) { const compass = getDB().getCompass(bookId); if (compass) { snap.compassDirection = compass.endingDirection || ''; snap.compassScale = compass.estimatedScale || '' } } } catch (e: any) { log.error('snapshot:fallback-compass', e) }
    try { if (!snap.lastReviewSummary) { const reviews = getDB().getReviews(bookId); if (reviews?.length) { const last = reviews[reviews.length - 1]; snap.lastReviewSummary = last.summary ? `第${last.chapter}章: ${last.summary.slice(0, 80)}` : '' } } } catch (e: any) { log.error('snapshot:fallback-review', e) }
    try { if (!snap.totalInputTokens && !snap.totalOutputTokens) applyUsageSnapshot(snap, getDB().getUsageStats(bookId)) } catch (e: any) { log.error('snapshot:fallback-usage', e) }
    try { const meta = getDB().getRunMeta(bookId); if (meta) { if (!snap.provider) snap.provider = meta.provider || ''; if (!snap.modelName) snap.modelName = meta.model || '' } } catch (e: any) { log.error('snapshot:fallback-meta', e) }
    try {
      const runtimeDir = getBookRuntimeDir(bookId)
      const progress = readStoreJSONAny(['progress.json', 'meta/progress.json'], runtimeDir || undefined)
      applyProgressSnapshot(snap, progress)
    } catch (e: any) { log.error('snapshot:fallback-progress-json', e) }
    syncRuntimeMetaAndUsage(bookId, snap)
  } catch (e: any) { log.error('snapshot:fallback', e) }
}

function createEmptySnapshot() {
  return {
    novelName: '', provider: '', modelName: '', style: '', phase: '', flow: '', runtimeState: 'idle',
    isRunning: false, completedCount: 0, totalChapters: 0, totalWordCount: 0, inProgressChapter: 0,
    currentChapter: 0, pendingRewrites: [], rewriteReason: '', layered: false, currentVolumeArc: '',
    premise: '', outline: [], totalOutlineCount: 0, characters: [], compassDirection: '', compassScale: '',
    totalInputTokens: 0, totalOutputTokens: 0, totalCostUSD: 0, totalSavedUSD: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, contextPercent: 0, contextTokens: 0, contextWindow: 0,
    lastCommitSummary: '', lastReviewSummary: '', pendingSteer: '',
    statusLabel: 'READY', agents: [], recentSummaries: [],
  }
}

function deriveStatusLabel(snap: any) {
  if (snap.phase === 'complete') return 'COMPLETE'
  if (!snap.isRunning) return 'READY'
  if (snap.flow === 'reviewing') return 'REVIEW'
  if (snap.flow === 'rewriting') return 'REWRITE'
  return 'RUNNING'
}

function stopAinovelProcess() {
  return new Promise<void>((resolve) => {
    if (!state.ainovelProcess || state.ainovelProcess.exitCode !== null) { resolve(); return }
    const proc = state.ainovelProcess
    let sigtermTimer: ReturnType<typeof setTimeout> | null = null
    let sigkillTimer: ReturnType<typeof setTimeout> | null = null
    let settled = false

    const onExit = () => {
      if (settled) return
      settled = true
      if (sigtermTimer) clearTimeout(sigtermTimer)
      if (sigkillTimer) clearTimeout(sigkillTimer)
      resolve()
    }

    try {
      proc.kill('SIGTERM')
      proc.on('exit', onExit)
      sigtermTimer = setTimeout(() => {
        if (settled) return
        try {
          proc.kill('SIGKILL')
          sigkillTimer = setTimeout(onExit, 1000)
        } catch {
          log.warn('stopAinovelProcess: SIGKILL failed, process may have already exited')
          onExit()
        }
      }, 5000)
    } catch {
      log.warn('stopAinovelProcess: process may have already exited')
      onExit()
    }
  }).then(() => {
    state.ainovelProcess = null
    state.engineEvents.length = 0
    delete state._lastStderrEvent
    stopRuntimeSync()
  })
}

function getActiveWritingBookId() {
  // 禁止回落到「书库第一本」，否则会把指令/元数据写到错误书籍
  return state.activeWritingBookId || ''
}

function sendProcessExited(code: number | null) {
  if (!state.mainWindow || state.mainWindow.isDestroyed()) return
  state.mainWindow.webContents.send('process-exited', {
    code,
    bookId: state.activeWritingBookId || '',
    pendingUserConfirm,
  })
}

let snapshotTimer: ReturnType<typeof setInterval> | null = null
let runtimeSyncActive = false
let chapterCache: { files: string[]; mtime: number } | null = null
/** JSON 规划文件 mtime 缓存，key=文件名，value=mtimeMs */
let planFileCache: Record<string, number> = {}
/** 上一轮同步时的 phase，用于检测 phase 跃迁 */
let lastPhase = ''
/** 是否已暂停等待用户确认继续写作（避免重复暂停） */
let pendingUserConfirm = false
/** 从大纲数据提取的预定章节标题。
 *  - plannedChapterTitles：按大纲条目顺序的数组（保留兼容）。
 *  - plannedTitleByChapter：按真实章节号索引的映射，用于章节同步时精确匹配，
 *    避免"数组索引 == 章节号-1"假设在写超规划/章节号不连续时错位。 */
let plannedChapterTitles: string[] = []
let plannedTitleByChapter = new Map<number, string>()

/** 按章节号查预定标题：优先用真实章节号映射（避免数组索引与章节号错位），
 *  降级用旧的顺序数组（num-1 索引）以兼容。 */
function lookupPlannedTitle(num: number): string {
  if (num > 0) {
    const byChapter = plannedTitleByChapter.get(num)
    if (byChapter) return byChapter
    if (num <= plannedChapterTitles.length) return plannedChapterTitles[num - 1]
  }
  return ''
}

/** 首行是否更像正文而非标题：以中文句末标点结尾，或含句中标点且较长。 */
function firstLineLooksLikeContent(s: string): boolean {
  if (!s) return false
  if (/[。！？]$/.test(s)) return true
  return s.length > 14 && /[，。！？、；：]/.test(s)
}

function startRuntimeSync() {
  if (runtimeSyncActive) return
  runtimeSyncActive = true

  // 立即执行一次全量同步，不等 10s 定时器
  try { doRuntimeSync() } catch (e: any) { log.error('runtime-sync:immediate', e) }

  snapshotTimer = setInterval(() => doRuntimeSync(), 10000)
}

/** 执行一轮运行时同步：进度 + 规划文件 + 推送到渲染进程 */
function doRuntimeSync() {
  if (!state.mainWindow || state.mainWindow.isDestroyed()) return
  if (!state.outputDir || state.outputDir.trim() === '') { return }
  const { existsSync, readFileSync, readdirSync, statSync } = require('fs')
  const { join } = require('path')
  const bookDir = findActiveBookDir()
  if (!bookDir) return
  const db = getDB()
  const bookId = getActiveWritingBookId()

  // 先同步规划数据，确保章节同步前已建立"章节号 → 标题"映射，
  // 否则首轮扫描会用到空的映射、回退到错误的标题来源。
  try { syncPlanningData(bookDir, db, bookId) } catch (e: any) { log.error('runtime-sync:planning', e) }

  // 自动导入新章节（带目录 mtime 缓存，避免每次全扫）
  const chDir = join(bookDir, 'chapters')
  if (existsSync(chDir)) {
    try {
      const currentMtime = statSync(chDir).mtimeMs
      if (chapterCache && chapterCache.mtime === currentMtime) {
        // 目录未变更，跳过扫描
      } else {
        const files = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
        for (const file of files) {
          const num = parseInt(file.replace('.md', ''), 10)
          if (!isNaN(num)) {
            const content = readFileSync(join(chDir, file), 'utf8')
            const planned = lookupPlannedTitle(num)
            const fromContent = content.split('\n')[0]?.replace(/^#\s*/, '').trim() || ''
            // 优先用预定标题；预定缺失时，仅当首行"像标题"（非正文句子）才采用，
            // 否则降级为"第N章"，避免重写后正文首句被当成章节名显示。
            const title = planned || (fromContent && !firstLineLooksLikeContent(fromContent) ? fromContent : `第${num}章`)
            db.saveChapter(bookId, num, content, title)
            if (planned && planned !== fromContent) {
              log.debug('runtime-sync:chapters 使用预定标题', { num, planned, fromContent })
            }
          }
        }
        chapterCache = { files, mtime: currentMtime }
      }
    } catch (e: any) { log.error('runtime-sync:chapters', e) }
  }

  // 同步 drafts/ 草稿和计划 → SQLite（运行时实时同步，避免前端打开章节时拿到旧数据）
  const draftDir = join(bookDir, 'drafts')
  if (existsSync(draftDir)) {
    try {
      const currentMtime = statSync(draftDir).mtimeMs
      const draftCacheKey = 'drafts_dir'
      if (planFileCache[draftCacheKey] !== currentMtime) {
        const files = readdirSync(draftDir)
        for (const file of files) {
          if (file.endsWith('.draft.md')) {
            const num = parseInt(file.replace('.draft.md', ''), 10)
            if (!isNaN(num)) {
              const content = readFileSync(join(draftDir, file), 'utf8')
              db.saveDraft(bookId, num, content)
            }
          } else if (file.endsWith('.plan.json')) {
            const num = parseInt(file.replace('.plan.json', ''), 10)
            if (!isNaN(num)) {
              try {
                const plan = JSON.parse(readFileSync(join(draftDir, file), 'utf8'))
                db.saveChapterPlan(bookId, plan)
              } catch { /* 文件可能正在写入中 */ }
            }
          }
        }
        planFileCache[draftCacheKey] = currentMtime
      }
    } catch (e: any) { log.debug('runtime-sync:drafts', e?.message || e) }
  }

  // 同步 progress.json → SQLite progress 表
  if (bookId) {
    try {
      const progJson = readStoreJSON('meta/progress.json')
      if (progJson) {
        const completed = JSON.stringify(progJson.completed_chapters || [])
        const wcMap = JSON.stringify(progJson.chapter_word_counts || {})
        db.database.prepare(`INSERT OR REPLACE INTO progress 
          (book_id, novel_name, phase, current_chapter, total_chapters, completed_chapters, 
           total_word_count, chapter_word_counts, in_progress_chapter, flow, 
           pending_rewrites, rewrite_reason, current_volume, current_arc, layered,
           reopened_from_complete, strand_history, hook_history) 
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(
            bookId,
            progJson.novel_name || '',
            progJson.phase || 'init',
            progJson.current_chapter || 0,
            progJson.total_chapters || 0,
            completed,
            progJson.total_word_count || 0,
            wcMap,
            progJson.in_progress_chapter || 0,
            progJson.flow || 'writing',
            JSON.stringify(progJson.pending_rewrites || []),
            progJson.rewrite_reason || '',
            progJson.current_volume || 0,
            progJson.current_arc || 0,
            progJson.layered ? 1 : 0,
            progJson.reopened_from_complete ? 1 : 0,
            JSON.stringify(progJson.strand_history || []),
            JSON.stringify(progJson.hook_history || []),
          )
        // 书名自动更新
        if (progJson.novel_name) {
          const curBook = db.getBook(bookId)
          if (curBook && curBook.name !== progJson.novel_name) {
            db.updateBook(bookId, { name: progJson.novel_name })
          }
        }
      }

      // 规划完成检测
      try {
        const curPhase = progJson?.phase || ''
        const isPlanningPhase = ['init', 'premise', 'outline'].includes(lastPhase)
        const justEnteredWriting = curPhase === 'writing' && isPlanningPhase
        if (justEnteredWriting && !pendingUserConfirm && state.ainovelProcess) {
          pendingUserConfirm = true
          log.info('runtime-sync:planning-complete 规划完成，暂停等待用户确认', { bookId })
          try { state.ainovelProcess.kill('SIGINT') } catch {}
          if (state.mainWindow && !state.mainWindow.isDestroyed()) {
            state.mainWindow.webContents.send('planning-complete', { bookId })
          }
        }
        lastPhase = curPhase || ''
      } catch (e: any) { log.error('runtime-sync:phase-detect', e) }
    } catch (e: any) { log.error('runtime-sync:progress', e) }
  }

  // 推送最新快照到渲染进程
  try {
    if (bookId && state.mainWindow && !state.mainWindow.isDestroyed()) {
      state.mainWindow.webContents.send('runtime-update', {
        type: 'sync',
        timestamp: Date.now(),
      })
    }
  } catch (e: any) { log.error('runtime-sync:push', e) }
}

function stopRuntimeSync() {
  runtimeSyncActive = false
  if (snapshotTimer) { clearInterval(snapshotTimer); snapshotTimer = null }
  // 清空文件缓存，确保下次启动时重新同步
  planFileCache = {}
  plannedChapterTitles = []
  plannedTitleByChapter.clear()
}

/**
 * 从 CLI 输出目录同步规划数据到 SQLite
 * 涵盖：大纲、卷弧、指南针、角色、配角、时间线、伏笔、关系、
 *       世界观、风格规则、评审、摘要、仿写画像、用户规则、用户指令
 * 使用 mtime 缓存避免重复扫描
 */
function syncPlanningData(bookDir: string, db: any, bookId: string) {
  if (!bookId || !bookDir) return
  const { existsSync, readFileSync, readdirSync, statSync } = require('fs')
  const { join } = require('path')

  const planFiles: { key: string; path: string; save: (data: any) => void }[] = [
    // 大纲（扁平）
    {
      key: 'outline', path: join(bookDir, 'outline.json'),
      save: (data: any) => { if (data?.length) db.saveOutlineEntries(bookId, data) },
    },
    // 分层大纲（卷+弧）— CLI 输出用 index 字段，需归一化到 idx
    {
      key: 'layered_outline', path: join(bookDir, 'layered_outline.json'),
      save: (data: any) => {
        if (data?.length) {
          // 归一化：index → idx（CLI 输出用 index，DB schema 用 idx）
          const normalized = data.map((v: any) => ({
            ...v,
            idx: v.idx ?? v.index ?? 0,
            arcs: (v.arcs || []).map((a: any) => ({
              ...a,
              idx: a.idx ?? a.index ?? 0,
              chapters: (a.chapters || []).map((c: any) => ({
                ...c,
                chapter: c.chapter ?? 0,
              })),
            })),
          }))
          db.saveVolumes(bookId, normalized)
          const allArcs: any[] = []; const allArcChapters: any[] = []
          for (const v of normalized) {
            for (const a of (v.arcs || [])) {
              allArcs.push({ volume_idx: v.idx, idx: a.idx, title: a.title, goal: a.goal, estimated_chapters: a.estimatedChapters || 0 })
              for (const ac of (a.chapters || [])) allArcChapters.push({ volume_idx: v.idx, arc_idx: a.idx, chapter: ac.chapter || 0, title: ac.title, core_event: ac.coreEvent || '', hook: ac.hook || '', scenes: ac.scenes || [] })
            }
          }
          if (allArcs.length) db.saveArcs(bookId, allArcs)
          if (allArcChapters.length) db.saveArcChapters(bookId, allArcChapters)
          // 按卷/弧顺序提取预定章节标题，供写入章节时使用
          plannedChapterTitles = allArcChapters.map((ac: any) => ac.title || '')
          // 同时建立"章节号 → 标题"映射，供章节同步时按真实章节号精确匹配
          plannedTitleByChapter = new Map(
            allArcChapters
              .filter((ac: any) => (ac.chapter || 0) > 0)
              .map((ac: any) => [ac.chapter as number, (ac.title || '') as string])
          )
          log.info('runtime-sync:plan 已提取预定章节标题', { count: plannedChapterTitles.length })
        }
      },
    },
    // 指南针
    {
      key: 'compass', path: join(bookDir, 'meta', 'compass.json'),
      save: (data: any) => { if (data) db.saveCompass(bookId, data) },
    },
    // 角色
    {
      key: 'characters', path: join(bookDir, 'characters.json'),
      save: (data: any) => { if (data?.length) db.saveCharacters(bookId, data) },
    },
    // 配角名册
    {
      key: 'cast', path: join(bookDir, 'meta', 'cast_ledger.json'),
      save: (data: any) => { if (data?.length) db.saveCastEntries(bookId, data) },
    },
    // 时间线
    {
      key: 'timeline', path: join(bookDir, 'timeline.json'),
      save: (data: any) => { if (data?.length) db.saveTimelineEvents(bookId, data) },
    },
    // 伏笔
    {
      key: 'foreshadow', path: join(bookDir, 'foreshadow_ledger.json'),
      save: (data: any) => { if (data?.length) db.saveForeshadowEntries(bookId, data) },
    },
    // 关系
    {
      key: 'relationships', path: join(bookDir, 'relationship_state.json'),
      save: (data: any) => { if (data?.length) db.saveRelationshipEntries(bookId, data) },
    },
    // 状态变化
    {
      key: 'state_changes', path: join(bookDir, 'meta', 'state_changes.json'),
      save: (data: any) => { if (data?.length) db.saveStateChanges(bookId, data) },
    },
    // 世界观规则
    {
      key: 'world_rules', path: join(bookDir, 'world_rules.json'),
      save: (data: any) => { if (data?.length) db.saveWorldRules(bookId, data) },
    },
    // 风格规则
    {
      key: 'style_rules', path: join(bookDir, 'meta', 'style_rules.json'),
      save: (data: any) => { if (data) db.saveStyleRules(bookId, data) },
    },
    // 仿写画像
    {
      key: 'simulation_profile', path: join(bookDir, 'meta', 'simulation_profile.json'),
      save: (data: any) => { if (data) db.saveSimulationProfile(bookId, data) },
    },
    // 用户规则（引擎写入 meta/user_rules.json）
    {
      key: 'user_rules', path: join(bookDir, 'meta', 'user_rules.json'),
      save: (data: any) => { if (data) db.saveUserRules(bookId, data) },
    },
  ]

  for (const pf of planFiles) {
    try {
      if (!existsSync(pf.path)) continue
      const mtime = statSync(pf.path).mtimeMs
      const cached = planFileCache[pf.key]
      if (cached === mtime) continue // 未变更，跳过
      const raw = readFileSync(pf.path, 'utf8')
      const data = JSON.parse(raw)
      pf.save(data)
      planFileCache[pf.key] = mtime
      log.info('runtime-sync:plan', { key: pf.key, bookId })
    } catch (e: any) {
      // JSON 解析失败等静默跳过（CLI 正在写入中的半成品文件）
      log.debug('runtime-sync:plan-skip', { key: pf.key, error: e.message })
    }
  }

  // 评审（reviews/ 目录下的独立 JSON 文件）
  try {
    const reviewDir = join(bookDir, 'reviews')
    if (existsSync(reviewDir)) {
      const files = readdirSync(reviewDir).filter((f: string) => f.endsWith('.json')).sort()
      if (files.length > 0) {
        const cacheKey = 'reviews_dir'
        const dirMtime = statSync(reviewDir).mtimeMs
        if (planFileCache[cacheKey] !== dirMtime) {
          const reviews = files.map((f: string) => {
            try { return JSON.parse(readFileSync(join(reviewDir, f), 'utf8')) } catch { return null }
          }).filter(Boolean)
          if (reviews.length) db.saveReviews(bookId, reviews)
          planFileCache[cacheKey] = dirMtime
          log.info('runtime-sync:plan', { key: 'reviews', bookId, count: reviews.length })
        }
      }
    }
  } catch (e: any) { log.debug('runtime-sync:plan-skip', { key: 'reviews', error: e.message }) }

  // 摘要（summaries/ 目录下的独立 JSON 文件）
  try {
    const summaryDir = join(bookDir, 'summaries')
    if (existsSync(summaryDir)) {
      const files = readdirSync(summaryDir).filter((f: string) => f.endsWith('.json')).sort()
      if (files.length > 0) {
        const cacheKey = 'summaries_dir'
        const dirMtime = statSync(summaryDir).mtimeMs
        if (planFileCache[cacheKey] !== dirMtime) {
          const summaries = files.map((f: string) => {
            try {
              const s: any = JSON.parse(readFileSync(join(summaryDir, f), 'utf8'))
              if (s.chapter) return { type: 'chapter', ref_key: String(s.chapter), summary: s.summary || '', characters: s.characters || [], key_events: s.keyEvents || s.key_events || [] }
              if (s.arc !== undefined) return { type: 'arc', ref_key: `arc-v${String(s.volume).padStart(2,'0')}a${String(s.arc).padStart(2,'0')}`, summary: s.summary || '', characters: [], key_events: s.keyEvents || s.key_events || [] }
              if (s.volume && s.arc === undefined) return { type: 'volume', ref_key: `vol-v${String(s.volume).padStart(2,'0')}`, summary: s.summary || '', characters: [], key_events: s.keyEvents || s.key_events || [] }
              return null
            } catch { return null }
          }).filter(Boolean)
          if (summaries.length) db.saveSummaries(bookId, summaries)
          planFileCache[cacheKey] = dirMtime
          log.info('runtime-sync:plan', { key: 'summaries', bookId, count: summaries.length })
        }
      }
    }
  } catch (e: any) { log.debug('runtime-sync:plan-skip', { key: 'summaries', error: e.message }) }

  // 用户指令（meta/user_directives.json）
  try {
    const userDirPath = join(bookDir, 'meta', 'user_directives.json')
    const cacheKey = 'user_directives'
    if (existsSync(userDirPath)) {
      const mtime = statSync(userDirPath).mtimeMs
      if (planFileCache[cacheKey] !== mtime) {
        const raw = readFileSync(userDirPath, 'utf8')
        const data = JSON.parse(raw)
        if (data?.length) db.saveUserDirectives(bookId, data)
        planFileCache[cacheKey] = mtime
        log.info('runtime-sync:plan', { key: 'user_directives', bookId })
      }
    }
  } catch (e: any) { log.debug('runtime-sync:plan-skip', { key: 'user_directives', error: e.message }) }
}

module.exports = { register, stopAinovelProcess, applyActiveProviderToBook, getActiveProviderDisplay }
