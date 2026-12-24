import fs from 'node:fs'
import { join } from 'node:path'

export function isRestoreMaterial(name: string) {
  return /^\.restore-rollback-|^pre-restore-.*\.db(?:-wal|-shm)?$/i.test(name)
}

/** 在同一文件系统暂存新数据；回滚只反向移动已经完成的 rename。 */
export function replaceSnapshot(
  live: string, source: string, closeDB: () => void, openDB: () => void,
  warnCleanup: (error: unknown) => void,
) {
  const work = fs.mkdtempSync(join(live, '.restore-rollback-'))
  const incoming = join(work, 'incoming')
  const original = join(work, 'original')
  const moved: string[] = []
  const installed: string[] = []
  let closed = false
  let openingNew = false
  let keepWork = false
  try {
    fs.mkdirSync(incoming)
    fs.mkdirSync(original)
    const names = fs.readdirSync(source).filter(name => !isRestoreMaterial(name))
    for (const name of names) fs.cpSync(join(source, name), join(incoming, name), { recursive: true, force: false, errorOnExist: true })

    closeDB()
    closed = true
    for (const name of fs.readdirSync(live)) {
      if (isRestoreMaterial(name)) continue
      fs.renameSync(join(live, name), join(original, name))
      moved.push(name)
    }
    for (const name of names) {
      fs.renameSync(join(incoming, name), join(live, name))
      installed.push(name)
    }
    openingNew = true
    openDB()
  } catch (error) {
    if (!closed) throw error
    keepWork = true
    try {
      if (openingNew) {
        closeDB()
        // 打开新库时 SQLite 可能生成原备份包没有的伴随文件。
        for (const name of ['ainovel.db-wal', 'ainovel.db-shm', 'ainovel.db-journal']) {
          if (!installed.includes(name) && fs.existsSync(join(live, name))) installed.push(name)
        }
      }
      for (const name of installed.reverse()) {
        if (fs.existsSync(join(live, name))) fs.renameSync(join(live, name), join(incoming, name))
      }
      for (const name of moved.reverse()) {
        if (fs.lstatSync(join(live, name), { throwIfNoEntry: false })) throw new Error('原位置已被占用')
        fs.renameSync(join(original, name), join(live, name))
      }
      openDB()
    } catch {
      throw new Error('恢复失败且未完整回滚。已保留恢复前数据库快照和回滚目录，请勿继续写入，先备份并人工恢复。')
    }
    keepWork = false
    throw new Error('恢复失败，已回滚到恢复前数据')
  } finally {
    if (!keepWork) {
      try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
      catch (error) { warnCleanup(error) }
    }
  }
}
