import { mkdirSync } from 'fs'
import { join } from 'path'

export {}

const MAX_EXPORT_DIRECTORY_ATTEMPTS = 10000

function sanitizeExportName(value: unknown) {
  const normalized = String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
  if (!normalized || /^[. ]+$/.test(normalized)) return '未命名'

  const name = normalized
    .replace(/\.{2,}/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
  const safeName = name && !/^\.+$/.test(name) ? name : '未命名'
  const windowsReserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
  const prefixedName = windowsReserved.test(safeName) ? `_${safeName}` : safeName
  return Array.from(prefixedName).slice(0, 120).join('')
}

function createUniqueExportDirectory(parentDirectory: string, baseName: string) {
  for (let suffix = 0; suffix < MAX_EXPORT_DIRECTORY_ATTEMPTS; suffix++) {
    const name = suffix === 0 ? baseName : `${baseName} (${suffix + 1})`
    const candidate = join(parentDirectory, name)
    try {
      mkdirSync(candidate)
      return candidate
    } catch (error: any) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  throw new Error('无法创建唯一的导出目录')
}

export { sanitizeExportName, createUniqueExportDirectory }
module.exports = { sanitizeExportName, createUniqueExportDirectory }
