#!/usr/bin/env node
/** 编译�?GUI 分发的内部创作引擎�?*/
const { execFileSync } = require('child_process')
const { chmodSync, existsSync, mkdirSync } = require('fs')
const { join } = require('path')
const os = require('os')

const BUILD_TIMEOUT_MS = 10 * 60 * 1000
const root = join(__dirname, '..')
const engineDir = join(root, 'engine')
const outputDir = join(root, 'build', 'ainovel-engine', 'bin')
const outputBin = join(outputDir, os.platform() === 'win32' ? 'ainovel-engine.exe' : 'ainovel-engine')

if (!existsSync(engineDir)) throw new Error(`Engine source not found: ${engineDir}`)
if (process.argv.includes('--check')) {
  if (existsSync(outputBin)) console.log(`Internal engine already exists: ${outputBin}`)
  else console.log('Internal engine is not built; run npm run build:engine before development')
  process.exit(0)
}
execFileSync('go', ['version'], { stdio: 'inherit' })
mkdirSync(outputDir, { recursive: true })
execFileSync('go', ['build', '-ldflags=-s -w', '-o', outputBin, './cmd/ainovel-engine/'], {
  cwd: engineDir,
  stdio: 'inherit',
  timeout: BUILD_TIMEOUT_MS,
})
if (process.platform !== 'win32') chmodSync(outputBin, 0o755)
console.log(`Built internal engine: ${outputBin}`)

