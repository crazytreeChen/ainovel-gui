#!/usr/bin/env node
/**
 * 版本号同步脚本
 *
 * 用法:
 *   npx tsx scripts/sync-version.ts
 *
 * 功能:
 *   1. 读取 package.json 中的 version 字段 (作为唯一源)
 *   2. 将 package-lock.json 的 version 同步为该版本
 *   3. 将 download.json 的 version、下载地址与 release_date 同步为新版本与当天
 *   4. 回写所有发生变更的文件
 *
 * 约束:
 *   - 不修改 package.json 本身 (package.json 为版本号源)
 *   - electron/ipc/system.ts 直接读取 package.json 版本，无需再写入源码
 *   - 仅在目标文件实际值与期望值不一致时写入 (幂等)
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// ===================== 路径 =====================

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const ROOT = join(__dirname, '..')

const PACKAGE_JSON = join(ROOT, 'package.json')
const PACKAGE_LOCK_JSON = join(ROOT, 'package-lock.json')
const DOWNLOAD_JSON = join(ROOT, 'download.json')

// ===================== 控制台 =====================

const RESET = '\x1b[0m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const RED = '\x1b[31m'
const CYAN = '\x1b[36m'
const BOLD = '\x1b[1m'

function log(msg: string): void {
  console.log(`${CYAN}[sync-version]${RESET} ${msg}`)
}
function ok(msg: string): void {
  console.log(`${GREEN}[sync-version] ✅ ${msg}${RESET}`)
}
function warn(msg: string): void {
  console.log(`${YELLOW}[sync-version] ⚠️  ${msg}${RESET}`)
}
function err(msg: string): void {
  console.log(`${RED}[sync-version] ❌ ${msg}${RESET}`)
}

// ===================== 工具 =====================

function getTodayDate(): string {
  const d = new Date()
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function readPackageVersion(): string {
  const raw = readFileSync(PACKAGE_JSON, 'utf8')
  const pkg = JSON.parse(raw) as { version?: string }
  if (!pkg.version || typeof pkg.version !== 'string') {
    throw new Error('package.json 缺少有效的 version 字段')
  }
  return pkg.version
}

// ===================== download.json =====================

interface DownloadEntry {
  url?: string
  [key: string]: unknown
}

interface DownloadJson {
  version: string
  release_date: string
  release_notes?: string
  downloads?: Record<string, DownloadEntry>
  [key: string]: unknown
}

interface SyncResult<T> {
  changed: boolean
  prev: T
}

function rewriteDownloadUrl(url: string, version: string): string {
  return url
    .replace(/\/releases\/download\/v[^/]+\//, `/releases/download/v${version}/`)
    .replace(/AINovel-[^/-]+-/g, `AINovel-${version}-`)
}

function syncDownloadJson(version: string, today: string): SyncResult<DownloadJson> {
  const raw = readFileSync(DOWNLOAD_JSON, 'utf8')
  const data = JSON.parse(raw) as DownloadJson
  const prev: DownloadJson = JSON.parse(JSON.stringify(data))
  let changed = false

  if (data.version !== version) {
    log(`download.json.version: ${prev.version} → ${version}`)
    data.version = version
    changed = true
  } else {
    log(`download.json.version: ${version} (无变化)`)
  }

  if (data.release_date !== today) {
    log(`download.json.release_date: ${prev.release_date} → ${today}`)
    data.release_date = today
    changed = true
  } else {
    log(`download.json.release_date: ${today} (无变化)`)
  }

  if (data.downloads && typeof data.downloads === 'object') {
    for (const entry of Object.values(data.downloads)) {
      if (!entry || typeof entry.url !== 'string') continue
      const nextUrl = rewriteDownloadUrl(entry.url, version)
      if (nextUrl !== entry.url) {
        entry.url = nextUrl
        changed = true
      }
    }
  }

  if (changed) {
    writeFileSync(DOWNLOAD_JSON, JSON.stringify(data, null, 2) + '\n')
  }
  return { changed, prev }
}

// ===================== package-lock.json =====================

function syncPackageLock(version: string): SyncResult<string> {
  const raw = readFileSync(PACKAGE_LOCK_JSON, 'utf8')
  const lock = JSON.parse(raw) as { version?: string; packages?: Record<string, { version?: string }> }
  const prev = String(lock.version || '')
  let changed = false
  if (lock.version !== version) {
    lock.version = version
    changed = true
  }
  const root = lock.packages?.['']
  if (root && root.version !== version) {
    root.version = version
    changed = true
  }
  if (changed) {
    log(`package-lock.json.version: ${prev} → ${version}`)
    writeFileSync(PACKAGE_LOCK_JSON, JSON.stringify(lock, null, 2) + '\n')
  } else {
    log(`package-lock.json.version: ${version} (无变化)`)
  }
  return { changed, prev }
}

// ===================== 主流程 =====================

function main(): void {
  const version = readPackageVersion()
  const today = getTodayDate()

  console.log('')
  console.log(`${BOLD}${GREEN}═══ 版本号同步 ═══${RESET}`)
  console.log(`  源版本 (package.json): ${BOLD}${version}${RESET}`)
  console.log(`  当天日期:             ${today}`)
  console.log('')

  const lock = syncPackageLock(version)
  const dl = syncDownloadJson(version, today)

  console.log('')
  if (lock.changed || dl.changed) {
    ok('同步完成')
    if (lock.changed) ok('  → package-lock.json')
    if (dl.changed) ok('  → download.json')
  } else {
    ok('所有目标文件已是最新版本，无需修改')
  }
  console.log('')
}

try {
  main()
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e)
  err(msg)
  process.exit(1)
}
