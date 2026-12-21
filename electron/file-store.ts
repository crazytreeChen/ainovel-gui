const { dirname, join } = require('path')
const { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } = require('fs')

/** 原子写入：先写同目录临时文件，再替换目标文件，避免崩溃留下半截数据。 */
function atomicWriteFileSync(filePath: string, content: string | Buffer) {
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tempPath = join(dir, `.${filePath.split(/[\\/]/).pop()}.${process.pid}.${Date.now()}.tmp`)
  try {
    writeFileSync(tempPath, content)
    renameSync(tempPath, filePath)
  } catch (error) {
    try { if (existsSync(tempPath)) unlinkSync(tempPath) } catch {}
    throw error
  }
}

function atomicWriteJsonSync(filePath: string, value: unknown) {
  atomicWriteFileSync(filePath, JSON.stringify(value, null, 2))
}

module.exports = { atomicWriteFileSync, atomicWriteJsonSync }
