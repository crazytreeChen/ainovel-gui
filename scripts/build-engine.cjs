#!/usr/bin/env node
/** 编译�?GUI 分发的内部创作引擎�?*/
const { execSync } = require('child_process')
const { existsSync, mkdirSync } = require('fs')
const { join } = require('path')
const os = require('os')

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
execSync('go version', { stdio: 'inherit' })
mkdirSync(outputDir, { recursive: true })
execSync(`go build -ldflags="-s -w" -o "${outputBin}" ./cmd/ainovel-engine/`, {
  cwd: engineDir,
  stdio: 'inherit',
  timeout: 120000,
})
if (process.platform !== 'win32') execSync(`chmod +x "${outputBin}"`)
console.log(`Built internal engine: ${outputBin}`)

