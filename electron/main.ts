export {}

const { app, BrowserWindow, ipcMain } = require('electron')
const { join } = require('path')
const { existsSync } = require('fs')
const { createLogger, initLogging, flushLogging } = require('./logger')
const { state, getDB, GUI_DATA_DIR, LOG_DIR, getLogSettingsFromDB, saveLogSettingsToDB } = require('./context')
const { register: registerBooks } = require('./ipc/books')
const { register: registerWorkspace } = require('./ipc/workspace')
const { register: registerWriting } = require('./ipc/writing')
const { register: registerSystem } = require('./ipc/system')
const { register: registerCocreate } = require('./ipc/cocreate')

const log = createLogger('main')

// ── 运行环境 ──
const isDev = process.env.NODE_ENV === 'development' || process.argv.includes('--dev')

// ── 窗口创建 ──
function createWindow() {
  log.info('创建主窗口', { isDev })
  state.mainWindow = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1100, minHeight: 700,
    title: 'AINovel',
    backgroundColor: '#1c1c1c',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (isDev) {
    state.mainWindow.loadURL('http://localhost:5173').catch((error: Error) => {
      log.error('主窗口 URL 加载失败', error)
    })
  } else {
    state.mainWindow.loadFile(join(__dirname, '../dist/index.html')).catch((error: Error) => {
      log.error('主窗口文件加载失败', error)
    })
  }

  state.mainWindow.webContents.on('dom-ready', () => {
    log.info('渲染 DOM 已就绪')
  })
  state.mainWindow.webContents.on('did-fail-load', (
    _event: Electron.Event, errorCode: number, errorDescription: string,
    validatedURL: string, isMainFrame: boolean,
  ) => {
    if (!isMainFrame) return
    log.error('渲染页面加载失败', { errorCode, errorDescription, url: validatedURL })
  })
  state.mainWindow.webContents.on('console-message', (...args: any[]) => {
    const detail = args[1]
    const level = typeof detail === 'object' && detail !== null ? detail.level : detail
    const message = typeof detail === 'object' && detail !== null ? detail.message : args[2]
    const numericLevel = Number(level)
    const isError = level === 'error' || numericLevel === 3
    const isWarning = level === 'warning' || numericLevel === 2
    if (!isError && !isWarning) return
    const payload = { message: String(message || '').slice(0, 500), source: detail?.sourceUrl || args[4], line: detail?.lineNumber ?? args[3] }
    if (isError) log.error('渲染控制台错误', payload)
    else log.warn('渲染控制台警告', payload)
  })
  state.mainWindow.on('ready-to-show', () => {
    log.info('主窗口 ready-to-show')
    state.mainWindow?.show()
  })
  state.mainWindow.on('unresponsive', () => {
    log.warn('主窗口无响应')
  })
  state.mainWindow.on('responsive', () => {
    log.info('主窗口恢复响应')
  })
  state.mainWindow.webContents.on('render-process-gone', (_event: any, details: any) => {
    log.error('渲染进程退出', { reason: details?.reason, exitCode: details?.exitCode })
  })
  state.mainWindow.webContents.on('preload-error', (_event: any, preloadPath: string, error: Error) => {
    log.error('preload 加载失败', { file: require('path').basename(preloadPath), error: error?.message || String(error) })
  })
  // 关闭窗口后由 window-all-closed 统一触发退出，避免 close/closed 重复 app.quit
  state.mainWindow.on('closed', () => {
    log.info('主窗口已关闭')
    state.mainWindow = null
  })

  const homeConfig = join(app.getPath('home'), '.ainovel', 'config.json')
  if (existsSync(homeConfig)) state.configPath = homeConfig
}

// ── 生命周期 ──
app.whenReady().then(() => {
  initLogging({
    logDir: LOG_DIR,
    loadSettings: getLogSettingsFromDB,
    saveSettings: saveLogSettingsToDB,
    onEntry: (entry: any) => {
      if (state.mainWindow && !state.mainWindow.isDestroyed()) {
        try { state.mainWindow.webContents.send('log:entry', entry) } catch { /* 广播失败不影响日志写入 */ }
      }
    },
  })
  log.info('应用启动', {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isDev,
  })

  process.on('uncaughtException', (error: Error) => {
    log.error('uncaughtException', error)
  })
  process.on('unhandledRejection', (reason: any) => {
    log.error('unhandledRejection', reason instanceof Error ? reason : String(reason))
  })

  // 注册所有 IPC 模块
  registerBooks(ipcMain)
  registerWorkspace(ipcMain)
  registerWriting(ipcMain)
  registerSystem(ipcMain)
  registerCocreate(ipcMain)
  log.info('All IPC modules registered')

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let quitCleanupStarted = false
let quitCleanupDone = false

// Electron 不会等待 before-quit 的 async Promise，必须 preventDefault 后手动再退出
app.on('before-quit', (event: Electron.Event) => {
  if (quitCleanupDone) return
  event.preventDefault()
  if (quitCleanupStarted) return
  quitCleanupStarted = true
  log.info('开始退出清理')

  const cleanup = (async () => {
    try {
      const { stopAinovelProcess } = require('./ipc/writing')
      if (typeof stopAinovelProcess === 'function') {
        // engineService.stop 最长约 6 秒（SIGTERM 5 秒 + SIGKILL 1 秒），超出后不再阻塞退出
        await Promise.race([
          stopAinovelProcess(),
          new Promise<void>((resolve) => setTimeout(resolve, 6500)),
        ])
      }
    } catch (e) {
      log.warn('before-quit stopAinovelProcess failed', e)
    }
  })()

  cleanup.finally(async () => {
    log.info('退出清理完成，继续退出')
    await flushLogging()
    quitCleanupDone = true
    app.quit()
  })
})
