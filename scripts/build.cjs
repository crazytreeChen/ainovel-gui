#!/usr/bin/env node

/**
 * AINovel GUI 构建脚本
 * 
 * 构建流程:
 *   1. 生成图标
 *   2. 编译 GUI 内置创作引擎
 *   3. 清理 node_modules 无用文件（减少 asar 体积）
 *   4. 构建渲染进程 (Vite) + 主进程 (tsc)
 *   5. electron-builder 打包分发
 * 
 * 用法:
 *   node scripts/build.cjs          # 构建当前平台
 *   node scripts/build.cjs mac      # 构建 macOS DMG
 *   node scripts/build.cjs win      # 构建 Windows NSIS
 *   node scripts/build.cjs all      # 构建所有平台
 *   node scripts/build.cjs --no-clean # 跳过 node_modules 清理
 * 
 * 环境变量:
 *   GH_TOKEN=xxx      用于上传 release 的 GitHub token
 */

const { execFileSync, execSync } = require('child_process')
const { existsSync, readdirSync, statSync } = require('fs')
const { join } = require('path')
const os = require('os')

const ROOT = join(__dirname, '..')
// 颜色
const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const CYAN = '\x1b[36m'
const RESET = '\x1b[0m'

function log(step, msg) {
  console.log(`${CYAN}[${step}]${RESET} ${msg}`)
}

function warn(msg) {
  console.log(`${YELLOW}[WARN]${RESET} ${msg}`)
}

function error(msg) {
  console.log(`${RED}[ERROR]${RESET} ${msg}`)
}

function run(cmd, opts = {}) {
  console.log(`  $ ${cmd}`)
  return execSync(cmd, { cwd: ROOT, stdio: 'inherit', ...opts })
}

function buildEngine(target) {
  log('engine', 'Building internal engine...')
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build-engine.cjs'), `--target=${target}`], {
    cwd: ROOT,
    stdio: 'inherit',
  })
}

function generateIcons() {
  log('icons', 'Generating application icons...')
  try {
    run('node scripts/generate-icons.cjs')
  } catch {
    warn('Icon generation failed, continuing with placeholder icons')
  }
}

function cleanNodeModules() {
  if (process.argv.includes('--no-clean')) {
    log('clean', 'Skipping node_modules cleanup (--no-clean flag)')
    return
  }
  log('clean', 'Cleaning node_modules (removing dev files from asar)...')
  try {
    run('node scripts/clean-node-modules.cjs')
  } catch {
    warn('node_modules cleanup failed, continuing with original node_modules')
  }
}

function buildApp() {
  log('build', 'Building renderer (Vite)...')
  run('npx vite build')

  log('build', 'Building electron main process...')
  run('npx tsc -p electron/tsconfig.json')
}

function distribute(target) {
  const targets = {
    mac: '--mac',
    win: '--win',
    linux: '--linux',
    all: '--mac --win --linux',
  }

  const flag = targets[target]
  if (!flag) {
    error(`Unknown target: ${target}. Available: mac, win, linux, all`)
    process.exit(1)
  }

  log('dist', `Building distribution for ${target}...`)
  run(`npx electron-builder ${flag}`)
}

function resolveTarget(args, platform) {
  return args.find((arg) => !arg.startsWith('--')) || (platform === 'win32' ? 'win' : 'mac')
}

function main() {
  const target = resolveTarget(process.argv.slice(2), os.platform())

  console.log(`${GREEN}═══════════════════════════════════════${RESET}`)
  console.log(`${GREEN}   AINovel GUI Build Script${RESET}`)
  console.log(`${GREEN}   Target: ${target}${RESET}`)
  console.log(`${GREEN}   Platform: ${os.platform()} ${os.arch()}${RESET}`)
  console.log(`${GREEN}═══════════════════════════════════════${RESET}`)

  generateIcons()
  buildEngine(target)
  cleanNodeModules()
  buildApp()
  distribute(target)

  // 显示产物
  const releaseDir = join(ROOT, 'release')
  if (existsSync(releaseDir)) {
    console.log(`\n${GREEN}✅ Build complete! Artifacts:${RESET}`)
    for (const file of readdirSync(releaseDir)) {
      const sizeMb = (statSync(join(releaseDir, file)).size / (1024 * 1024)).toFixed(1)
      console.log(`  ${file} (${sizeMb} MB)`)
    }
  }
}

if (require.main === module) main()
module.exports = { resolveTarget }
