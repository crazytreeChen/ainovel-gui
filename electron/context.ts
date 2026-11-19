export {}
/**
 * Electron 主进程共享上下文
 *
 * 所有 IPC 模块共享的全局状态，避免循环依赖。
 */
const { createLogger } = require('./logger')
const { AppDatabase } = require('./database')
const { join } = require('path')
const { app } = require('electron')
const { existsSync, mkdirSync } = require('fs')

const log = createLogger('ctx')

// ── 全局状态 ──
const state = {
  mainWindow: null,
  ainovelProcess: null,
  outputDir: '',
  configPath: '',
  db: null,
  /** 引擎事件缓冲区（从 stderr 实时捕获，供前端轮询） */
  engineEvents: [],
  /** 当前运行中的书籍 ID，用于运行时文件同步归属 */
  activeWritingBookId: '',
  /** 最近一次创作进程退出码 */
  lastWritingExitCode: null,
  /** 质量审查取消标记 */
  auditCanceled: false,
  runtimeSyncBookId: '',
  runtimeSyncDir: '',
}

// ── 数据库 ──
const home = app.getPath('home')
const GUI_DATA_DIR = join(home, '.ainovel-gui')

function getDB() {
  if (!state.db) {
    if (!existsSync(GUI_DATA_DIR)) mkdirSync(GUI_DATA_DIR, { recursive: true })
    state.db = new AppDatabase(join(GUI_DATA_DIR, 'ainovel.db'))
  }
  return state.db
}

function getEngineBinary() {
  const os = require('os')
  const { join: pJoin, resolve } = require('path')
  const ext = os.platform() === 'win32' ? '.exe' : ''
  const binName = 'ainovel-engine' + ext
  const roots = [
    pJoin(process.resourcesPath || '', 'ainovel-engine'),
    pJoin(__dirname, '..', 'build', 'ainovel-engine', 'bin'),
  ]
  for (const root of roots) {
    const candidate = resolve(root, binName)
    if (existsSync(candidate)) return candidate
  }
  return resolve(roots[1], binName)
}

module.exports = { state, getDB, getEngineBinary, GUI_DATA_DIR, home, log }
