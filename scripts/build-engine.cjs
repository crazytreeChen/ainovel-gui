#!/usr/bin/env node
/** 编译用于 GUI 分发的内部创作引擎。 */
const { execFileSync } = require('child_process')
const { chmodSync, existsSync, mkdirSync } = require('fs')
const { dirname, join } = require('path')
const os = require('os')

const BUILD_TIMEOUT_MS = 10 * 60 * 1000
const root = join(__dirname, '..')
const engineDir = join(root, 'engine')
const engineRoot = join(root, 'build', 'ainovel-engine')
const outputDir = join(engineRoot, 'bin')
const outputBin = join(outputDir, os.platform() === 'win32' ? 'ainovel-engine.exe' : 'ainovel-engine')

if (!existsSync(engineDir)) throw new Error(`Engine source not found: ${engineDir}`)
if (process.argv.includes('--check')) {
  if (existsSync(outputBin)) console.log(`Internal engine already exists: ${outputBin}`)
  else console.log('Internal engine is not built; run npm run build:engine before development')
  process.exit(0)
}
execFileSync('go', ['version'], { stdio: 'inherit' })
function compile(bin, env) {
  mkdirSync(dirname(bin), { recursive: true })
  execFileSync('go', ['build', '-ldflags=-s -w', '-o', bin, './cmd/ainovel-engine/'], {
    cwd: engineDir,
    stdio: 'inherit',
    timeout: BUILD_TIMEOUT_MS,
    env,
  })
  if (process.platform !== 'win32') chmodSync(bin, 0o755)
  console.log(`Built internal engine: ${bin}`)
}

const target = process.argv.find(arg => arg.startsWith('--target='))?.slice('--target='.length)
if (target === undefined) {
  compile(outputBin, process.env)
} else {
  const platforms = { mac: 'darwin', win: 'windows', linux: 'linux' }
  const architectures = { x64: 'amd64', arm64: 'arm64', ia32: '386' }
  const host = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
  const targets = target === 'all' ? Object.keys(platforms) : [target === 'host' ? host : target]
  const { build } = require('../package.json')
  for (const platform of targets) {
    if (!Object.hasOwn(platforms, platform)) throw new Error(`不支持的目标平台: ${platform}`)
    const archs = new Set(build[platform].target.flatMap(item => item.arch))
    for (const arch of archs) {
      if (!Object.hasOwn(architectures, arch)) throw new Error(`不支持的架构: ${arch}`)
      const bin = join(engineRoot, platform, arch, platform === 'win' ? 'ainovel-engine.exe' : 'ainovel-engine')
      compile(bin, { ...process.env, GOOS: platforms[platform], GOARCH: architectures[arch], CGO_ENABLED: '0' })
    }
  }
}

