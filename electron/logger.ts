/**
 * ainovel-gui Electron 主进程日志工具
 *
 * 统一日志输出，支持：
 * - 模块化标签与动态级别过滤
 * - 文件落盘、按大小轮转与保留期/总量清理
 * - 敏感信息脱敏与长文本截断哈希
 * - 最近 N 条内存环形缓冲与实时广播（供日志控制台消费）
 * - 渲染进程日志上报入口
 */

import type { LogEntry, LogLevel, LogSettings, RendererLogItem } from '../src/shared/logs'

const fs = require('fs')
const path = require('path')
const os = require('os')

interface Logger {
  debug(...args: any[]): void
  info(...args: any[]): void
  warn(...args: any[]): void
  error(...args: any[]): void
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }
const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_FIELD_LEN = 160
const LOG_FILE_RE = /^app(?:-\d{8}-\d{6}(?:-\d+)?)?\.log$/
const PRIVATE_FIELD_RE = /^(?:api[_-]?key|authorization|(?:set-)?cookie|(?:access[_-]?|refresh[_-]?)?token|secret|password|headers|(?:request[_-]?)?body|prompt|cwd|binary|.*(?:dir|path))$/i

const CONSOLE_DEBUG = Boolean(process.env.NODE_ENV === 'development' || process.env.DEBUG)

function defaultLevel(): LogLevel {
  return CONSOLE_DEBUG ? 'debug' : 'info'
}

function normalizeLevel(value: any, fallback: LogLevel): LogLevel {
  const level = String(value || '').toLowerCase() as LogLevel
  return LEVELS.includes(level) ? level : fallback
}

function clampInt(value: any, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function normalizeSettings(raw: any): LogSettings {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    level: normalizeLevel(src.level, defaultLevel()),
    retentionDays: clampInt(src.retentionDays, 1, 365, 14),
    maxTotalMB: clampInt(src.maxTotalMB, 1, 4096, 50),
    consoleBufferLines: clampInt(src.consoleBufferLines, 100, 10000, 2000),
  }
}

let settings: LogSettings = normalizeSettings({})
let logDir = ''
let activeLogPath = ''
let activeBytes = 0
let lastPruneAt = 0
let initialized = false
let nextEntryId = 1
let entries: LogEntry[] = []
let pendingLines: string[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let writeChain: Promise<void> = Promise.resolve()
let writeFailure = ''
let loadSettingsHook: (() => any) | null = null
let saveSettingsHook: ((value: LogSettings) => void) | null = null
let onEntryHook: ((entry: LogEntry) => void) | null = null

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0')
}

function formatDatePart(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function timestamp(): string {
  const now = new Date()
  return `${formatDatePart(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
}

function fileTimestamp(now: Date): string {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function shortHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function redactText(input: string): string {
  let s = String(input ?? '')
  try {
    const home = os.homedir()
    if (home && home.length > 2) {
      s = s.split(home).join('<home>')
      const slashHome = home.replace(/\\/g, '/')
      if (slashHome !== home) s = s.split(slashHome).join('<home>')
      const escapedHome = home.replace(/\\/g, '\\\\')
      if (escapedHome !== home) s = s.split(escapedHome).join('<home>')
    }
  } catch { /* ignore */ }
  // 书籍目录统一替换为 <bookDir>，避免暴露完整本地路径
  s = s.replace(/[^\s"']*[\\/]books[\\/][^\s"'\\/]+/g, '<bookDir>')
  s = s.replace(/(^|[\s("'=])(?:file:\/\/\/|[a-z]:[\\/]|\\\\|\/(?!\/))[^"'\r\n]*/gi, '$1<path>')
  // 凭据模式脱敏
  s = s.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
  s = s.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [REDACTED]')
  s = s.replace(/\b(authorization|(?:set-)?cookie)\b["']?\s*[:=][^\r\n]*/gi, '$1=[REDACTED]')
  s = s.replace(/\b(api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|secret|password)\b(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2[REDACTED]')
  return s
}

function flattenLine(input: string): string {
  return input.replace(/\r?\n/g, ' ↵ ')
}

function summarizeLong(text: string, maxLen = MAX_FIELD_LEN): string {
  const len = text.length
  if (len <= maxLen) return text
  return `<len=${len} sha=${shortHash(text)}>`
}

function formatScalar(value: any): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (value instanceof Error) {
    const name = value.name && value.name !== 'Error' ? `${value.name}: ` : ''
    return redactText(name + (value.message || String(value)))
  }
  if (typeof value === 'string') {
    const safe = redactText(value)
    if (safe.length > MAX_FIELD_LEN || /[\r\n]/.test(safe)) {
      const wrapped = JSON.stringify(summarizeLong(safe))
      return wrapped
    }
    return /\s/.test(safe) ? JSON.stringify(safe) : safe
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  try {
    const json = redactText(JSON.stringify(value))
    if (json.length > 400) return `"<len=${json.length} sha=${shortHash(json)}>"`
    return json
  } catch {
    return '[unserializable]'
  }
}

function formatFields(input: any): string {
  if (input === null || input === undefined) return ''
  if (input instanceof Error) return formatScalar(input)
  if (typeof input !== 'object') return formatScalar(input)
  const parts: string[] = []
  for (const [key, value] of Object.entries(input)) {
    const safeKey = redactText(key).replace(/[^\w.-]/g, '_')
    parts.push(`${safeKey}=${PRIVATE_FIELD_RE.test(key) ? '[REDACTED]' : formatScalar(value)}`)
  }
  return parts.join(' ')
}

function printConsole(level: LogLevel, line: string) {
  if (level === 'error') {
    console.error(line)
  } else if (level === 'warn') {
    console.warn(line)
  } else if (CONSOLE_DEBUG || settings.level === 'debug') {
    console.log(line)
  }
}

function trimBuffer() {
  const max = settings.consoleBufferLines
  if (entries.length > max) entries = entries.slice(entries.length - max)
}

function broadcast(entry: LogEntry) {
  if (!onEntryHook) return
  try { onEntryHook(entry) } catch { /* 广播失败不影响日志写入 */ }
}

function listLogFiles(): { name: string; fullPath: string; size: number; mtimeMs: number }[] {
  if (!logDir) return []
  try {
    if (!fs.existsSync(logDir)) return []
    const result: { name: string; fullPath: string; size: number; mtimeMs: number }[] = []
    for (const name of fs.readdirSync(logDir)) {
      if (!LOG_FILE_RE.test(name)) continue
      const fullPath = path.join(logDir, name)
      try {
        const st = fs.statSync(fullPath)
        if (!st.isFile()) continue
        result.push({ name, fullPath, size: st.size, mtimeMs: st.mtimeMs })
      } catch { /* ignore */ }
    }
    result.sort((a, b) => a.mtimeMs - b.mtimeMs)
    return result
  } catch {
    return []
  }
}

function pruneLogFiles(force = false) {
  if (!logDir) return
  const now = Date.now()
  if (!force && now - lastPruneAt < 60_000) return
  lastPruneAt = now
  try {
    const files = listLogFiles()
    const retentionMs = settings.retentionDays * 24 * 60 * 60 * 1000
    const maxTotalBytes = settings.maxTotalMB * 1024 * 1024
    const activeName = activeLogPath ? path.basename(activeLogPath) : ''
    const remaining: typeof files = []
    for (const file of files) {
      // 当前活跃文件不按保留期删除，避免正在写入的日志被清空；由轮转后自然进入清理
      if (file.name !== activeName && now - file.mtimeMs > retentionMs) {
        try { fs.unlinkSync(file.fullPath) } catch { /* ignore */ }
        continue
      }
      remaining.push(file)
    }
    let total = remaining.reduce((sum, f) => sum + f.size, 0)
    for (const file of remaining) {
      if (total <= maxTotalBytes) break
      if (file.name === activeName) continue
      try {
        fs.unlinkSync(file.fullPath)
        total -= file.size
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function rotateActiveFile() {
  if (!logDir || !activeLogPath) return
  try {
    if (!fs.existsSync(activeLogPath)) {
      activeBytes = 0
      return
    }
    const now = new Date()
    let target = path.join(logDir, `app-${fileTimestamp(now)}.log`)
    let suffix = 1
    while (fs.existsSync(target)) {
      target = path.join(logDir, `app-${fileTimestamp(now)}-${suffix}.log`)
      suffix++
    }
    fs.renameSync(activeLogPath, target)
    activeBytes = 0
    pruneLogFiles(true)
  } catch {
    // 轮转失败时继续追加到原文件，避免丢日志
  }
}

function publishWriteFailure(error: unknown) {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : 'UNKNOWN'
  writeFailure = `应用日志未落盘（${code}），仅保留当前内存记录`
  console.error(`[ERROR] [logger] ${writeFailure}`)
  const time = timestamp()
  const entry: LogEntry = {
    id: nextEntryId++, time, level: 'error', module: 'logger',
    message: writeFailure, fields: '', raw: `${time} [ERROR] [logger] ${writeFailure}`,
  }
  entries.push(entry)
  trimBuffer()
  broadcast(entry)
}

async function writeBatch(lines: string[]) {
  // 关闭设置只阻止接收新日志；此前已接收的批次仍需落盘。
  if (!logDir || !lines.length) return
  try {
    await fs.promises.mkdir(logDir, { recursive: true })
    const text = lines.join('\n') + '\n'
    const bytes = Buffer.byteLength(text, 'utf8')
    const fileLimit = Math.min(MAX_FILE_BYTES, settings.maxTotalMB * 1024 * 1024)
    if (activeBytes > 0 && activeBytes + bytes > fileLimit) rotateActiveFile()
    if (!activeLogPath) activeLogPath = path.join(logDir, 'app.log')
    await fs.promises.appendFile(activeLogPath, text, 'utf8')
    activeBytes += bytes
    const recovered = !!writeFailure
    writeFailure = ''
    if (recovered) {
      const time = timestamp()
      const message = '应用日志落盘已恢复'
      const entry: LogEntry = {
        id: nextEntryId++, time, level: 'info', module: 'logger',
        message, fields: '', raw: `${time} [INFO] [logger] ${message}`,
      }
      entries.push(entry)
      trimBuffer()
      broadcast(entry)
    }
    pruneLogFiles(false)
  } catch (error) {
    if (!writeFailure) publishWriteFailure(error)
  }
}

function queueWrite() {
  const lines = pendingLines.splice(0)
  if (!lines.length) return writeChain
  writeChain = writeChain.then(() => writeBatch(lines), () => writeBatch(lines))
  return writeChain
}

async function flushLogging() {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  await queueWrite()
  while (pendingLines.length) await queueWrite()
}

function appendLine(line: string) {
  if (!settings.enabled || !logDir || !initialized) return
  pendingLines.push(line)
  if (pendingLines.length >= 200) {
    void queueWrite()
    return
  }
  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null
      void queueWrite()
    }, 25)
    flushTimer.unref?.()
  }
}

function emitLine(level: LogLevel, module: string, message: string, fields: string) {
  const safeMessage = flattenLine(redactText(message || ''))
  const cappedMessage = safeMessage.length > 2000
    ? `${safeMessage.slice(0, 2000)}…<len=${safeMessage.length} sha=${shortHash(safeMessage)}>`
    : safeMessage
  const safeFields = fields ? flattenLine(redactText(fields)) : ''
  const time = timestamp()
  const line = `${time} [${level.toUpperCase()}] [${module}] ${cappedMessage}${safeFields ? ' ' + safeFields : ''}`
  printConsole(level, line)

  if (!settings.enabled) return
  if (LEVEL_RANK[level] < LEVEL_RANK[settings.level]) return

  const entry: LogEntry = {
    id: nextEntryId++,
    time,
    level,
    module,
    message: cappedMessage,
    fields: safeFields,
    raw: line,
  }
  entries.push(entry)
  trimBuffer()
  appendLine(line)
  broadcast(entry)
}

function logCreator(module: string): Logger {
  const mod = String(module || 'app')
  function log(level: LogLevel, ...args: any[]) {
    if (!settings.enabled && level !== 'error' && level !== 'warn') return
    if (settings.enabled && LEVEL_RANK[level] < LEVEL_RANK[settings.level]) return
    if (!settings.enabled) {
      // 关闭日志时仅保留控制台 warn/error，且不落盘
      const parts: string[] = []
      const fields: string[] = []
      for (const arg of args) {
        if (arg instanceof Error) parts.push(arg.message || String(arg))
        else if (arg && typeof arg === 'object') fields.push(formatFields(arg))
        else if (arg !== undefined && arg !== null) parts.push(String(arg))
      }
      const line = `${timestamp()} [${level.toUpperCase()}] [${mod}] ${flattenLine(redactText(parts.join(' ') || '(no message)'))}${fields.length ? ' ' + fields.join(' ') : ''}`
      printConsole(level, line)
      return
    }
    const messageParts: string[] = []
    const fieldParts: string[] = []
    for (const arg of args) {
      if (arg instanceof Error) {
        messageParts.push(arg.message || String(arg))
      } else if (typeof arg === 'string' || typeof arg === 'number' || typeof arg === 'boolean') {
        messageParts.push(String(arg))
      } else if (arg && typeof arg === 'object') {
        const formatted = formatFields(arg)
        if (formatted) fieldParts.push(formatted)
      } else if (arg !== undefined && arg !== null) {
        messageParts.push(String(arg))
      }
    }
    emitLine(level, mod, messageParts.join(' '), fieldParts.join(' '))
  }
  return {
    debug: (...args: any[]) => log('debug', ...args),
    info: (...args: any[]) => log('info', ...args),
    warn: (...args: any[]) => log('warn', ...args),
    error: (...args: any[]) => log('error', ...args),
  }
}

/**
 * 初始化日志系统（由 main.ts 在 app ready 后调用）。
 * 传入日志目录、配置读取/保存回调和实时广播回调，避免 logger 反向依赖数据库模块。
 */
function initLogging(options: {
  logDir: string
  loadSettings?: () => any
  saveSettings?: (value: LogSettings) => void
  onEntry?: (entry: LogEntry) => void
}) {
  if (options && options.logDir) {
    logDir = options.logDir
    try { if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true }) } catch { /* ignore */ }
  }
  loadSettingsHook = options?.loadSettings || null
  saveSettingsHook = options?.saveSettings || null
  onEntryHook = options?.onEntry || null
  pendingLines = []
  writeFailure = ''
  if (loadSettingsHook) {
    try {
      const raw = loadSettingsHook()
      if (raw) settings = normalizeSettings(raw)
    } catch { /* 读取失败使用默认配置 */ }
  }
  activeLogPath = logDir ? path.join(logDir, 'app.log') : ''
  activeBytes = 0
  try {
    if (activeLogPath && fs.existsSync(activeLogPath)) activeBytes = fs.statSync(activeLogPath).size
  } catch { activeBytes = 0 }
  lastPruneAt = 0
  pruneLogFiles(true)
  initialized = true
}

function getLogSettings(): LogSettings {
  return { ...settings }
}

function updateLogSettings(patch: Partial<LogSettings>): LogSettings {
  const next = normalizeSettings({ ...settings, ...patch })
  // 保存成功后才应用新的保留策略，避免保存失败却提前清理日志。
  if (!saveSettingsHook) throw new Error('日志配置存储未初始化')
  saveSettingsHook(next)
  settings = next
  trimBuffer()
  pruneLogFiles(true)
  return { ...settings }
}

function getLogDir(): string {
  return logDir
}

function getLogEntries(limit = 2000, sinceId = 0): LogEntry[] {
  const max = clampInt(limit, 1, 10000, 2000)
  if (sinceId > 0) {
    const filtered = entries.filter((entry) => entry.id > sinceId)
    return filtered.slice(-max).map((entry) => ({ ...entry }))
  }
  return entries.slice(-max).map((entry) => ({ ...entry }))
}

function clearLogBuffer() {
  entries = []
}

async function clearLogFiles() {
  if (!logDir) throw new Error('日志目录未初始化')
  await flushLogging()
  pendingLines = []
  writeFailure = ''
  let removed = 0
  if (fs.existsSync(logDir)) {
    if (!fs.lstatSync(logDir).isDirectory()) throw new Error('日志目录无效')
    for (const file of fs.readdirSync(logDir, { withFileTypes: true })) {
      if (!file.isFile() || !LOG_FILE_RE.test(file.name)) continue
      fs.unlinkSync(path.join(logDir, file.name))
      removed++
    }
  }
  activeBytes = 0
  clearLogBuffer()
  return { removed, clearedThroughId: nextEntryId - 1 }
}

function getLogExportText(maxLines = 5000): string {
  const list = entries.slice(-maxLines)
  if (!list.length) return ''
  return list.map((entry) => entry.raw).join('\n') + '\n'
}

function isRendererLogBatch(items: unknown): items is RendererLogItem[] {
  if (!Array.isArray(items) || items.length === 0 || items.length > 200) return false
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    if (!LEVELS.includes(item.level)) return false
    if (typeof item.module !== 'string' || !/^renderer(?::[\w.-]{1,50})?$/.test(item.module)) return false
    if (typeof item.message !== 'string' || item.message.length > 2000 || !item.message.trim()) return false
    if (item.fields !== undefined && (typeof item.fields !== 'string' || item.fields.length > 2000)) return false
  }
  return true
}

function ingestRendererLogs(items: unknown): number {
  if (!isRendererLogBatch(items)) throw new TypeError('前端日志参数无效')
  if (!settings.enabled) return 0
  let count = 0
  for (const item of items) {
    if (LEVEL_RANK[item.level] < LEVEL_RANK[settings.level]) continue
    emitLine(item.level, redactText(item.module), item.message, item.fields ?? '')
    count++
  }
  return count
}

/** 生成传给内置引擎子进程的日志环境变量 */
function getEngineLogEnv(): Record<string, string> {
  return {
    AINOVEL_LOG_ENABLED: settings.enabled ? '1' : '0',
    AINOVEL_LOG_LEVEL: settings.level,
    AINOVEL_LOG_RETENTION_DAYS: String(settings.retentionDays),
    AINOVEL_LOG_MAX_MB: String(settings.maxTotalMB),
  }
}

function getLogWriteHealth() {
  return { ok: !writeFailure, error: writeFailure, pendingLines: pendingLines.length }
}

/** 安全执行一个可能会失败的操作，自动错误日志 */
const safeRun = function<T>(logger: Logger, label: string, fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch (e: any) {
    logger.error(`${label}: ${e?.message || e}`)
    return fallback
  }
}

/** 安全执行异步操作，自动错误日志 */
const safeRunAsync = async function<T>(logger: Logger, label: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn()
  } catch (e: any) {
    logger.error(`${label}: ${e?.message || e}`)
    return fallback
  }
}

export { initLogging, updateLogSettings, getLogSettings, ingestRendererLogs, getLogExportText, clearLogBuffer, flushLogging, getLogWriteHealth }
module.exports = {
  createLogger: logCreator,
  tryOrLog: safeRun,
  tryOrLogAsync: safeRunAsync,
  initLogging,
  getLogSettings,
  updateLogSettings,
  getLogDir,
  getLogEntries,
  clearLogBuffer,
  clearLogFiles,
  flushLogging,
  getLogWriteHealth,
  getLogExportText,
  ingestRendererLogs,
  getEngineLogEnv,
  redactText,
}
