import type { LogSettings } from '../../src/shared/logs'
import { isRestoreMaterial, replaceSnapshot } from '../restore-snapshot'

/**
 * 系统 IPC（模型/配置/更新/诊断/目录/封面）
 */
const { state, getDB, getEngineBinary, GUI_DATA_DIR, LOG_DIR, home } = require('../context')
const { validatePath, validateBookId, allowPathForSession } = require('../path-validator')
const {
  createLogger, getLogSettings, updateLogSettings, getLogEntries,
  clearLogFiles, getLogExportText, ingestRendererLogs, getLogDir, getLogWriteHealth,
} = require('../logger')
const { join, dirname, resolve, extname, sep } = require('path')
const { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync, cpSync, unlinkSync, statSync, realpathSync, renameSync, createWriteStream } = require('fs')
const { execFileSync } = require('child_process')
const { atomicWriteFileSync, atomicWriteJsonSync } = require('../file-store')
const { engineService } = require('../engine-service')
const { sanitizeExportName, createUniqueExportDirectory } = require('../export-utils')
const os = require('os')
const { fetchModels, generateImage } = require('../provider-service')
const { version: APP_VERSION } = require('../../package.json')

const log = createLogger('ipc:system')

const CONFIG_PATH = join(home, '.ainovel', 'config.json')
const coverExts = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']

// download-update URL 白名单：仅允许 GitHub 官方 releases 路径，防止 SSRF
const ALLOWED_DOWNLOAD_HOST = 'github.com'
const RELEASE_REPO = 'crazytreeChen/ainovel-gui'
const ALLOWED_DOWNLOAD_PATH_PREFIX = `/${RELEASE_REPO}/releases/download/`
const ALLOWED_REDIRECT_HOSTS = new Set([
  ALLOWED_DOWNLOAD_HOST,
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
])
const MAX_UPDATE_BYTES = 1024 * 1024 * 1024

function validateDownloadUrl(url: string) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' &&
           !parsed.username && !parsed.password &&
           parsed.hostname === ALLOWED_DOWNLOAD_HOST &&
           parsed.pathname.startsWith(ALLOWED_DOWNLOAD_PATH_PREFIX)
  } catch { return false }
}

function validateUpdateRedirectUrl(url: string) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    if (parsed.hostname === ALLOWED_DOWNLOAD_HOST) return parsed.pathname.startsWith(ALLOWED_DOWNLOAD_PATH_PREFIX)
    return ALLOWED_REDIRECT_HOSTS.has(parsed.hostname)
  } catch { return false }
}

async function fetchUpdateResponse(url: string, timeoutMs: number, maxRedirects = 5) {
  let current = url
  for (let i = 0; i <= maxRedirects; i++) {
    const response = await fetch(current, {
      redirect: 'manual',
      headers: { 'User-Agent': 'ainovel-gui' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error('更新下载返回了空重定向地址')
      const next = new URL(location, current).toString()
      if (!validateUpdateRedirectUrl(next)) throw new Error('更新下载重定向地址不在白名单内')
      current = next
      continue
    }
    return { response, finalUrl: current }
  }
  throw new Error('更新下载重定向次数过多')
}

function isPathInside(child: string, parent: string) {
  const c = resolve(child)
  const p = resolve(parent)
  if (process.platform === 'win32') {
    const cl = c.toLowerCase()
    const pl = p.toLowerCase()
    if (cl === pl) return true
    return cl.startsWith(pl + sep.toLowerCase())
  }
  if (c === p) return true
  return c.startsWith(p + sep)
}

function findChaptersDir(bookDir: string): string {
  const candidates = [
    join(bookDir, 'chapters'),
    join(bookDir, 'output', 'novel', 'chapters'),
    join(bookDir, 'output', 'chapters'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  const outputDir = join(bookDir, 'output')
  if (existsSync(outputDir)) {
    try {
      for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const candidate = join(outputDir, entry.name, 'chapters')
        if (existsSync(candidate)) return candidate
      }
    } catch (e: any) { log.warn('findChaptersDir', e?.message || e) }
  }
  return ''
}

const ALLOWED_INSTALL_EXTS = ['.dmg', '.exe', '.appimage', '.deb']
function validateInstallPath(filePath: string) {
  if (typeof filePath !== 'string' || !filePath) return false
  const downloadsDir = require('electron').app.getPath('downloads')
  const resolved = resolve(filePath)
  if (!isPathInside(resolved, downloadsDir) || resolve(resolved) === resolve(downloadsDir)) return false
  const ext = extname(resolved).toLowerCase()
  if (!ALLOWED_INSTALL_EXTS.includes(ext)) return false
  if (!existsSync(resolved)) return false
  try {
    if (!isPathInside(realpathSync(resolved), realpathSync(downloadsDir))) return false
  } catch { return false }
  return true
}

function register(ipcMain: Electron.IpcMain) {
  // ── 目录管理 ──
  ipcMain.handle('select-directory', async () => {
  const { dialog } = require('electron')
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: '选择小说工作目录', message: '选择作品数据目录' })
    if (result.canceled || result.filePaths.length === 0) return null
    state.outputDir = result.filePaths[0]
    allowPathForSession(state.outputDir)
    return state.outputDir
  })

  ipcMain.handle('open-directory', async (_e: Electron.IpcMainInvokeEvent, dir: string) => {
    const safeDir = validatePath(dir)
    if (!existsSync(safeDir)) mkdirSync(safeDir, { recursive: true })
    const err = await require('electron').shell.openPath(safeDir)
    if (err) {
      log.error('open-directory', err)
      throw new Error(err)
    }
    return true
  })

  // ── 内置引擎检查 ──
  ipcMain.handle('check-binary', async () => {
    try {
      const binary = getEngineBinary()
      if (!existsSync(binary)) return { available: false, version: '', path: binary }
      const version = execFileSync(binary, ['--version'], { encoding: 'utf8', shell: false }).trim()
      return { available: true, version, path: binary }
    } catch (e: any) { log.warn('check-binary', e?.message || e); return { available: false, version: '', path: '' } }
  })

  // ── 诊断 ──
  ipcMain.handle('run-diag', async () => {
    const binary = getEngineBinary()
    const cwd = state.outputDir || require('electron').app.getPath('documents')
    try { return await engineService.run(binary, ['--headless'], cwd, 60000) }
    catch (e: any) { return e.stdout || e.stderr || e.message || '诊断执行失败' }
  })

  ipcMain.handle('read-diag-report', async () => {
    if (!state.outputDir) return ''
    const f = join(state.outputDir, 'output', 'meta', 'diag-export.md')
    if (!existsSync(f)) return ''
    return readFileSync(f, 'utf8')
  })

  ipcMain.handle('run-simulate', async (_e: Electron.IpcMainInvokeEvent, bookId: string) => {
    const binary = getEngineBinary()
    let cwd = state.outputDir || require('electron').app.getPath('documents')
    if (bookId) {
      try {
        validateBookId(bookId)
        const book = getDB().getBook(bookId)
        if (book?.workspace_dir) cwd = validatePath(book.workspace_dir)
      } catch (e: any) { log.error('run-simulate:getBook', e); return e?.message || '仿写分析执行失败' }
    }
    try { return await engineService.run(binary, ['--headless', '--prompt', '/simulate'], cwd, 120000) }
    catch (e: any) { return e.stdout || e.stderr || e.message || '仿写分析执行失败' }
  })

  ipcMain.handle('run-export', async (_e: Electron.IpcMainInvokeEvent, bookId: string, args: string) => {
    try {
      try { validateBookId(bookId) } catch { return '导出失败: 无效的书籍 ID' }
      if (typeof args !== 'string') return '导出失败: 导出参数无效'
      // 解析 args：/format txt [/metadata] [/chapters range]
      const parts = (args || '').split(/\s+/).filter(Boolean)
      const fmtIdx = parts.indexOf('/format')
      const fmt = fmtIdx >= 0 && fmtIdx + 1 < parts.length ? parts[fmtIdx + 1] : 'txt'
      const hasMeta = parts.includes('/metadata')
      const chIdx = parts.indexOf('/chapters')
      const chRange = chIdx >= 0 && chIdx + 1 < parts.length ? parts[chIdx + 1] : 'all'
      if (!['txt', 'epub', 'markdown', 'full'].includes(fmt)) return `导出失败: 不支持的格式 ${fmt}`

      const db = getDB()
      if (!db) return '导出失败: 数据库未初始化'

      const book = db.getBook(bookId)
      if (!book) return '导出失败: 未找到书籍'

      const { resolveBookDir } = require('../book-store')
      const bookDir = resolveBookDir(bookId, book.workspace_dir, GUI_DATA_DIR)
      if (!existsSync(bookDir)) mkdirSync(bookDir, { recursive: true })

      // 读取章节列表和内容
      const chapters = (db.listChapters(bookId) || []) as any[]
      const completedChapters = chapters.filter(c => c.status === 'completed' || c.status === 'draft')
      if (completedChapters.length === 0) {
        // 尝试从 JSON 文件中读取章节
        const chDir = findChaptersDir(bookDir)
        if (chDir) {
          const files = readdirSync(chDir).filter((f: string) => f.endsWith('.md')).sort()
          for (const f of files) {
            const num = parseInt(f.replace('.md', ''), 10)
            if (!isNaN(num)) {
              const content = readFileSync(join(chDir, f), 'utf8')
              const title = content.split('\n')[0]?.replace(/^#\s*/, '').trim() || `第${num}章`
              completedChapters.push({ num, title, content, word_count: content.length, status: 'completed' })
            }
          }
        }
      }
      if (completedChapters.length === 0) return '导出失败: 没有已完成的章节'

      // 填充每章的 content（listChapters 不返回 content）
      for (const ch of completedChapters) {
        if (!ch.content) {
          try {
            const full = db.getChapter(bookId, ch.num)
            ch.content = full?.content || ''
          } catch (e: any) { ch.content = '' }
        }
        // 尝试从 JSON 文件补充
        if (!ch.content) {
          const chDir = findChaptersDir(bookDir)
          if (chDir) {
            let chFile = join(chDir, `${String(ch.num).padStart(2, '0')}.md`)
            if (!existsSync(chFile)) {
              const matched = readdirSync(chDir).find((f: string) => f.endsWith('.md') && parseInt(f.replace(/\.md$/i, ''), 10) === ch.num)
              if (matched) chFile = join(chDir, matched)
            }
            if (existsSync(chFile)) ch.content = readFileSync(chFile, 'utf8')
          }
        }
        ch.title = ch.title || `第${ch.num}章`
      }

      // 处理章节范围过滤
      let exportChapters = completedChapters
      if (chRange !== 'all') {
        const [fromStr, toStr] = chRange.split('-')
        const fromN = parseInt(fromStr, 10)
        const toN = parseInt(toStr, 10)
        if (!isNaN(fromN)) exportChapters = completedChapters.filter(c => c.num >= fromN && c.num <= (isNaN(toN) ? fromN : toN))
      }

      const bookName = sanitizeExportName(book.name)

      // ── 弹出保存对话框让用户选择位置 ──
      const { dialog } = require('electron')
      if (fmt === 'full') {
        // 完整项目导出到目录
        const dirResult = await dialog.showOpenDialog({
          title: '选择导出目录',
          properties: ['openDirectory', 'createDirectory'],
        })
        if (dirResult.canceled || dirResult.filePaths.length === 0) return '导出已取消'
        const outDir = createUniqueExportDirectory(dirResult.filePaths[0], `${bookName}_完整项目`)
        // 拷贝 bookDir 下所有文件
        if (existsSync(bookDir)) {
          for (const f of readdirSync(bookDir)) {
            const src = join(bookDir, f)
            const dst = join(outDir, f)
            try {
              const st = statSync(src)
              if (st.isDirectory()) cpSync(src, dst, { recursive: true })
              else copyFileSync(src, dst)
            } catch (e: any) { log.warn('export-full:copy', e?.message || e) }
          }
        }
        // 写章节到 chapters/ 子目录
        const chOutDir = join(outDir, 'chapters')
        if (!existsSync(chOutDir)) mkdirSync(chOutDir, { recursive: true })
        for (const ch of exportChapters) {
          atomicWriteFileSync(join(chOutDir, `${String(ch.num).padStart(2, '0')}.md`), ch.content || '')
        }
        atomicWriteJsonSync(join(outDir, 'book.json'), { id: bookId, name: bookName, premise: book.premise || '', style: book.style || 'default' })
        return `导出成功: ${outDir}`
      }

      const extMap: Record<string, string> = { txt: '.txt', markdown: '.md', epub: '.epub' }
      const ext = extMap[fmt] || '.txt'
      const filterName: Record<string, string> = { txt: 'TXT 文本', markdown: 'Markdown', epub: 'EPUB 电子书' }
      const saveResult = await dialog.showSaveDialog({
        title: '导出小说',
        defaultPath: `${bookName}${ext}`,
        filters: [{ name: filterName[fmt] || '文件', extensions: [fmt === 'markdown' ? 'md' : fmt] }],
      })
      if (saveResult.canceled || !saveResult.filePath) return '导出已取消'
      const outPath = saveResult.filePath

      // ── TXT / Markdown ──
      if (fmt === 'txt' || fmt === 'markdown') {
        const lines: string[] = []
        if (fmt === 'markdown') {
          lines.push(`# ${bookName}`)
          if (book.premise) lines.push('', `> ${book.premise}`, '')
        } else {
          lines.push(`《${bookName}》`)
          if (book.premise) lines.push('', book.premise, '')
          lines.push('', '='.repeat(40), '')
        }
        for (const ch of exportChapters) {
          if (fmt === 'markdown') lines.push('', `## ${ch.title}`, '')
          else lines.push('', ch.title, '-'.repeat(20), '')
          if (ch.content) lines.push(ch.content)
        }
        if (hasMeta) {
          const totalWC = exportChapters.reduce((s: number, c: any) => s + (c.word_count || c.content?.length || 0), 0)
          lines.push('', '---', `章节数: ${exportChapters.length}  总字数: ${totalWC}  导出时间: ${new Date().toLocaleString('zh-CN')}`)
        }
        atomicWriteFileSync(outPath, lines.join('\n'))
        return `导出成功: ${outPath}`
      }

      // ── EPUB ──
      if (fmt === 'epub') {
        const { ZipArchive } = require('archiver')
        const fse = require('fs')
        // 清理 EPUB 标题标记（# 标题行），保留纯文本
        function stripTitleMarkers(text: string): string {
          return text.replace(/^#+\s*/gm, '').trim()
        }
        // 转义 XHTML 特殊字符
        function xhtmlEscape(text: string): string {
          return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
        }
        // 将 Markdown 段落转换为 XHTML 段落
        function mdToHtml(text: string): string {
          const lines = text.split('\n')
          const html: string[] = []
          let inPara = false
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed) {
              if (inPara) { html.push('</p>'); inPara = false }
              continue
            }
            // 标题
            if (/^#{1,6}\s/.test(trimmed)) {
              if (inPara) { html.push('</p>'); inPara = false }
              const level = trimmed.match(/^#+/)![0].length
              const title = xhtmlEscape(trimmed.replace(/^#+\s*/, ''))
              html.push(`<h${level}>${title}</h${level}>`)
              continue
            }
            // 分隔线
            if (/^[-*_]{3,}$/.test(trimmed)) {
              if (inPara) { html.push('</p>'); inPara = false }
              html.push('<hr/>')
              continue
            }
            if (!inPara) { html.push('<p>'); inPara = true }
            // 加粗/斜体
            let processed = xhtmlEscape(trimmed)
            processed = processed.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            processed = processed.replace(/\*(.+?)\*/g, '<em>$1</em>')
            html.push(processed)
          }
          if (inPara) html.push('</p>')
          return html.join('\n')
        }

        const safeName = bookName
        const stream = fse.createWriteStream(outPath)
        const archive = new ZipArchive({ zlib: { level: 9 } })
        const exportDone = new Promise<void>((resolveExport, rejectExport) => {
          stream.once('close', () => resolveExport())
          stream.once('error', (err: Error) => rejectExport(err))
          archive.once('error', (err: Error) => rejectExport(err))
        })
        archive.pipe(stream)

        // mimetype 必须第一个添加且不压缩（EPUB 规范）
        archive.append('application/epub+zip', { name: 'mimetype', store: true })

        // META-INF/container.xml
        archive.append(
          `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
          { name: 'META-INF/container.xml' }
        )

        // CSS
        archive.append(
          `body { font-family: serif; line-height: 1.8; margin: 1em 2em; }
h1 { text-align: center; margin: 2em 0 1em; font-size: 1.6em; }
h2 { text-align: center; margin: 1.5em 0 0.8em; font-size: 1.3em; }
p { text-indent: 2em; margin: 0; }
hr { margin: 1.5em 0; }`,
          { name: 'OEBPS/stylesheet.css' }
        )

        // 生成 chapter XHTML
        const chapterFiles: string[] = []
        for (let i = 0; i < exportChapters.length; i++) {
          const ch = exportChapters[i]
          const fn = `chapter-${String(i + 1).padStart(3, '0')}.xhtml`
          chapterFiles.push(fn)
          const bodyLines: string[] = []
          // 使用 h1 而非 h2（EPUB 视觉层级）
          bodyLines.push(`<h1>${xhtmlEscape(ch.title || `第${ch.num}章`)}</h1>`)
          if (ch.content) bodyLines.push(mdToHtml(ch.content))
          archive.append(
            `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>${xhtmlEscape(ch.title || `第${ch.num}章`)}</title>
<link rel="stylesheet" type="text/css" href="stylesheet.css"/></head>
<body>
${bodyLines.join('\n')}
</body>
</html>`,
            { name: `OEBPS/${fn}` }
          )
        }

        // content.opf
        const uid = `urn:uuid:${bookId || safeName}`
        const manifestItems = chapterFiles.map((fn, i) =>
          `    <item id="ch${i + 1}" href="${fn}" media-type="application/xhtml+xml"/>`
        ).join('\n')
        const spineOrder = chapterFiles.map((_, i) =>
          `    <itemref idref="ch${i + 1}"/>`
        ).join('\n')
        archive.append(
          `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${uid}</dc:identifier>
    <dc:title>${xhtmlEscape(bookName)}</dc:title>
    <dc:language>zh-CN</dc:language>
    <dc:creator>AINovel</dc:creator>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="css" href="stylesheet.css" media-type="text/css"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${manifestItems}
  </manifest>
  <spine>
${spineOrder}
  </spine>
</package>`,
          { name: 'OEBPS/content.opf' }
        )

        // nav.xhtml（EPUB3 导航）
        const navItems = exportChapters.map((ch, i) =>
          `          <li><a href="chapter-${String(i + 1).padStart(3, '0')}.xhtml">${xhtmlEscape(ch.title || `第${ch.num}章`)}</a></li>`
        ).join('\n')
        archive.append(
          `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目录</title></head>
<body>
  <nav epub:type="toc">
    <h1>目录</h1>
    <ol>
${navItems}
    </ol>
  </nav>
</body>
</html>`,
          { name: 'OEBPS/nav.xhtml' }
        )

        await Promise.all([archive.finalize(), exportDone])
        return `导出成功: ${outPath}`
      }

      return `导出失败: 不支持的格式 ${fmt}`
    } catch (e: any) {
      log.error('run-export:error', e?.message || e)
      return '导出失败: ' + (e?.message || '未知错误')
    }
  })

  // ── 配置管理 ──
  const CONFIG_VALUE_KEYS = new Set(['writing_daily_goal', 'writing_weekly_goal'])
  ipcMain.handle('save-config-value', async (_e: Electron.IpcMainInvokeEvent, key: string, value: any) => {
    if (typeof key !== 'string' || !CONFIG_VALUE_KEYS.has(key)) return false
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false
    getDB().setConfig(key, Math.floor(value))
    return true
  })
  ipcMain.handle('load-config-value', async (_e: Electron.IpcMainInvokeEvent, key: string) => {
    if (typeof key !== 'string' || !CONFIG_VALUE_KEYS.has(key)) return null
    return getDB().getConfig(key)
  })

  // ── 应用日志 ──
  const LOG_NUMBER_BOUNDS = {
    retentionDays: [1, 365],
    maxTotalMB: [1, 4096],
    consoleBufferLines: [100, 10000],
  }
  function sanitizeLogPatch(raw: unknown): Partial<LogSettings> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const patch: Partial<LogSettings> = {}
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'enabled') {
        if (typeof value !== 'boolean') return null
        patch.enabled = value
      } else if (key === 'level') {
        if (value !== 'debug' && value !== 'info' && value !== 'warn' && value !== 'error') return null
        patch.level = value
      } else if (key === 'retentionDays' || key === 'maxTotalMB' || key === 'consoleBufferLines') {
        const [min, max] = LOG_NUMBER_BOUNDS[key]
        if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return null
        patch[key] = value
      } else {
        return null
      }
    }
    return Object.keys(patch).length ? patch : null
  }

  ipcMain.handle('log:get-config', async () => ({ settings: getLogSettings(), health: getLogWriteHealth() }))

  ipcMain.handle('log:set-config', async (_e: Electron.IpcMainInvokeEvent, patch: unknown) => {
    const safe = sanitizeLogPatch(patch)
    if (!safe) return { ok: false, error: '日志配置无效', settings: getLogSettings() }
    try {
      const settings = updateLogSettings(safe)
      log.info('日志配置已更新', { settings })
      return { ok: true, settings }
    } catch (error) {
      log.error('log:set-config', error)
      return { ok: false, error: '日志配置保存失败，请重试', settings: getLogSettings() }
    }
  })

  ipcMain.handle('log:get-tail', async (_e: Electron.IpcMainInvokeEvent, limit = 2000, sinceId = 0) => {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000 || !Number.isSafeInteger(sinceId) || sinceId < 0) {
      throw new TypeError('日志查询范围无效')
    }
    return { entries: getLogEntries(limit, sinceId), settings: getLogSettings(), health: getLogWriteHealth() }
  })

  ipcMain.handle('log:clear', async () => {
    try {
      return { ok: true, ...await clearLogFiles() }
    } catch (error) {
      log.error('log:clear', error)
      return { ok: false, error: '日志未能全部清空，请检查文件占用和目录权限后重试' }
    }
  })

  ipcMain.handle('log:open-dir', async () => {
    try {
      const dir = validatePath(getLogDir() || LOG_DIR)
      if (!isPathInside(dir, LOG_DIR)) return { ok: false, error: '日志目录无效' }
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const err = await require('electron').shell.openPath(dir)
      if (err) throw new Error(err)
      return { ok: true }
    } catch (error) {
      log.error('log:open-dir', error)
      return { ok: false, error: '打开日志目录失败，请检查目录权限' }
    }
  })

  ipcMain.handle('log:export', async () => {
    try {
      const text = getLogExportText(5000)
      if (!text) return { success: false, error: '当前没有可导出的日志' }
      const { dialog } = require('electron')
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      const result = await dialog.showSaveDialog({
        title: '导出应用日志',
        defaultPath: `ainovel-logs-${stamp}.log`,
        filters: [{ name: '日志文件', extensions: ['log', 'txt'] }],
      })
      if (result.canceled) return { success: false, canceled: true }
      if (!result.filePath) return { success: false, error: '未获取到日志保存位置，请重试' }
      atomicWriteFileSync(result.filePath, text)
      const lines = text.split('\n').length - 1
      log.info('应用日志已导出', { lines })
      return { success: true, lines }
    } catch (error) {
      log.error('log:export', error)
      return { success: false, error: '导出日志失败，请检查保存位置或写入权限' }
    }
  })

  ipcMain.handle('log:write', async (_e: Electron.IpcMainInvokeEvent, items: unknown) => ingestRendererLogs(items))

  // ── 模型管理 ──
  ipcMain.handle('fetch-models', async (_e: Electron.IpcMainInvokeEvent, baseUrl: string, apiKey: string, protocol: string) => {
    return fetchModels(baseUrl, apiKey, protocol)
  })

  function sanitizeProviderConfig(config: any) {
    if (!config || typeof config !== 'object') return config
    if (config.roles && typeof config.roles === 'object') {
      const valid = new Set(['coordinator', 'architect', 'writer', 'editor'])
      const cleaned: Record<string, any> = {}
      for (const [k, v] of Object.entries(config.roles)) {
        if (valid.has(k)) cleaned[k] = v
      }
      if (Object.keys(cleaned).length > 0) config.roles = cleaned
      else delete config.roles
    }
    delete config.role_models
    return config
  }

  ipcMain.handle('load-provider-config', async () => {
    try {
      const config = getDB().getConfig('provider_config')
      if (config) return sanitizeProviderConfig(config)
    } catch (e: any) { log.error('load-provider-config:db', e) }
    if (!existsSync(CONFIG_PATH)) return null
    try {
      const jsonConfig = sanitizeProviderConfig(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')))
      getDB().setConfig('provider_config', jsonConfig)
      return jsonConfig
    } catch (e: any) { log.error('load-provider-config:file', e); return null }
  })

  ipcMain.handle('save-provider-config', async (_e: Electron.IpcMainInvokeEvent, config: any) => {
    try {
      config = sanitizeProviderConfig(config || {})
    } catch (e: any) {
      log.warn('save-provider-config:sanitize', e?.message || e)
      return false
    }
    try { getDB().setConfig('provider_config', config) } catch (e: any) { log.error('save-provider-config:db', e); return false }
    const dir = dirname(CONFIG_PATH)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    atomicWriteJsonSync(CONFIG_PATH, config)
    return true
  })

  // ── 图片生成 ──
  // 支持多种图片接口格式，通过 image_format 配置切换：
  //   "openai"  — OpenAI DALL·E 标准格式（response_format 在顶层）
  //   "agnes"   — Agnes AI / LiteLLM 格式（response_format 在 extra_body 内 + return_base64）
  //   未设置    — 自动兼容模式（优先尝试 agnes 格式）
  ipcMain.handle('generate-image', async (_e: Electron.IpcMainInvokeEvent, providerKey: string, model: string, prompt: string, options?: { size?: string; style?: string }) => {
    try {
      const config = getDB().getConfig('provider_config')
      if (!config) return { error: '未配置任何 Provider，请先在模型管理中设置' }
      const key = providerKey || config.image_provider || ''
      const mdl = model || config.image_model || ''
      if (!key) return { error: '未配置图片生成 Provider，请先在模型管理中设置图片生成模型' }
      if (!mdl) return { error: '未配置图片生成模型，请先在模型管理中选择图片模型' }
      if (!config?.providers?.[key]) return { error: `Provider "${key}" 未配置` }
      const p = config.providers[key]
      if (!p.api_key) return { error: `Provider "${key}" API Key 未设置` }
      const imageFormat = config.image_format || 'agnes'
      return generateImage(p, mdl, prompt, options, imageFormat)
    } catch (e: any) { return { error: e.message || '图片生成失败' } }
  })

  ipcMain.handle('save-image-provider-config', async (_e: Electron.IpcMainInvokeEvent, imageProvider: string, imageModel: string, imageFormat?: string) => {
    try {
      const config = getDB().getConfig('provider_config') || {}
      config.image_provider = imageProvider
      config.image_model = imageModel
      if (imageFormat) config.image_format = imageFormat
      getDB().setConfig('provider_config', config)
      return true
    } catch (e: any) { log.error('save-image-provider-config', e); return false }
  })

  // ── 封面图片 ──
  ipcMain.handle('select-cover-image', async () => {
    const { dialog } = require('electron')
    const result = await dialog.showOpenDialog({ properties: ['openFile'], title: '选择封面图片', filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] })
    if (result.canceled || result.filePaths.length === 0) return null
    allowPathForSession(result.filePaths[0])
    return result.filePaths[0]
  })

  ipcMain.handle('save-book-cover', async (_e: Electron.IpcMainInvokeEvent, id: string, imagePath: string) => {
    try { validateBookId(id) } catch { return false }
    const { join: pJoin } = require('path')
    const dir = pJoin(GUI_DATA_DIR, 'books', id)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    // 支持 base64 data URL（AI 生成的图片）
    if (typeof imagePath === 'string' && imagePath.startsWith('data:image/')) {
      const match = imagePath.match(/^data:image\/(png|jpeg|jpg|gif|webp);base64,(.+)$/)
      if (!match) { log.error('save-cover:invalid base64 format'); return false }
      const ext = '.' + match[1].replace('jpeg', 'jpg')
      const dest = pJoin(dir, 'cover' + ext)
      for (const e of coverExts) { const old = pJoin(dir, 'cover' + e); if (old !== dest && existsSync(old)) try { unlinkSync(old) } catch (e: any) { log.error('save-cover:unlink', e) } }
      try { atomicWriteFileSync(dest, Buffer.from(match[2], 'base64')); return true } catch (e: any) { log.error('save-cover:write', e); return e.message }
    }
    // 原有逻辑：本地文件路径
    const safeImagePath = validatePath(imagePath)
    if (!existsSync(safeImagePath)) { log.error('save-cover: image not found:', safeImagePath); return false }
    const ext = coverExts.find(e => safeImagePath.toLowerCase().endsWith(e)) || '.png'
    const dest = pJoin(dir, 'cover' + ext)
    for (const e of coverExts) { const old = pJoin(dir, 'cover' + e); if (old !== dest && existsSync(old)) try { unlinkSync(old) } catch (e: any) { log.error('save-cover:unlink', e) } }
      try { copyFileSync(safeImagePath, dest); return true } catch (e: any) { log.error('save-cover:copy', e); return e.message }
  })

  ipcMain.handle('get-book-cover', async (_e: Electron.IpcMainInvokeEvent, id: string) => {
    try { validateBookId(id) } catch { return null }
    const { join: pJoin } = require('path')
    const dir = validatePath(pJoin(GUI_DATA_DIR, 'books', id))
    if (!existsSync(dir)) return null
    for (const ext of coverExts) {
      const coverFile = pJoin(dir, 'cover' + ext)
      if (existsSync(coverFile)) {
        const data = readFileSync(coverFile)
        const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : ext === '.webp' ? 'image/webp' : 'image/bmp'
        return `data:${mime};base64,${data.toString('base64')}`
      }
    }
    return null
  })

  // ── 自动更新 ──
  ipcMain.handle('check-update', async () => {
    try {
      const apiUrl = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`
      const apiResp = await fetch(apiUrl, { headers: { 'Accept': 'application/vnd.github.v3+json', 'User-Agent': 'ainovel-gui' }, redirect: 'error', signal: AbortSignal.timeout(10000) })
      if (!apiResp.ok) return { available: false, error: '无法获取最新版本信息 (HTTP ' + apiResp.status + ')' }
      const release = await apiResp.json()
      const latestVersion = (release.tag_name || '').replace(/^v/, '') || '0.0.0'
      const available = semverGt(latestVersion, APP_VERSION)
      // 尝试获取下载清单 — 404 时仍有版本信息
      let download = null
      try {
        const manifestUrl = `https://github.com/${RELEASE_REPO}/releases/download/v${latestVersion}/download.json`
        if (validateDownloadUrl(manifestUrl)) {
          const { response: manifestResp } = await fetchUpdateResponse(manifestUrl, 5000)
          if (manifestResp.ok) {
            const manifest = await manifestResp.json()
            const platform = os.platform() === 'darwin' ? 'mac' : os.platform() === 'win32' ? 'win' : 'linux'
            download = manifest.downloads?.[`${platform}-${os.arch()}`]
          }
        }
      } catch { /* manifest not available, show version info only */ }
      const safeUrl = typeof download?.url === 'string' && validateDownloadUrl(download.url) ? download.url : ''
      const rawSha = typeof download?.sha256 === 'string' ? download.sha256.trim().toLowerCase() : ''
      const safeSha = /^[a-f0-9]{64}$/.test(rawSha) ? rawSha : ''
      return {
        available,
        currentVersion: APP_VERSION,
        latestVersion,
        url: safeUrl,
        notes: release.body || '',
        releaseDate: release.published_at || '',
        size: Number(download?.size) || 0,
        sha256: safeSha,
      }
    } catch (e: any) { return { available: false, error: e.message || '检查更新失败' } }
  })

  ipcMain.handle('download-update', async (_e: Electron.IpcMainInvokeEvent, url: string, expectedSha256: string) => {
    let tempPath = ''
    try {
      if (!validateDownloadUrl(url)) return { success: false, error: `URL 不在白名单内，仅允许 https://github.com/${RELEASE_REPO}/releases/download/ 路径` }
      const expected = typeof expectedSha256 === 'string' ? expectedSha256.trim().toLowerCase() : ''
      if (!/^[a-f0-9]{64}$/.test(expected)) return { success: false, error: '缺少有效的 SHA256 校验值' }
      const crypto = require('crypto')
      const destDir = require('electron').app.getPath('downloads')
      const parsedUrl = new URL(url)
      let filename = ''
      try { filename = decodeURIComponent(parsedUrl.pathname.split('/').pop() || '') } catch { filename = '' }
      if (!filename || filename === '.' || filename === '..' || /[\\/:*?"<>|\0]/.test(filename)) {
        return { success: false, error: '更新包文件名无效' }
      }
      const destPath = join(destDir, filename)
      tempPath = `${destPath}.part-${process.pid}-${Date.now()}`
      const { response } = await fetchUpdateResponse(url, 600000)
      if (!response.ok) return { success: false, error: 'HTTP ' + response.status }
      if (!response.body) return { success: false, error: '下载响应无内容' }
      const totalSize = parseInt(response.headers.get('content-length') || '0')
      const body = response.body as any
      const hash = crypto.createHash('sha256')
      const stream = createWriteStream(tempPath)
      let streamError: Error | null = null
      stream.on('error', (err: Error) => { streamError = err })
      const writeChunk = (buf: Buffer) => new Promise<void>((resolve, reject) => {
        if (streamError) { reject(streamError); return }
        if (stream.write(buf)) { resolve(); return }
        const onDrain = () => { cleanup(); resolve() }
        const onError = (err: Error) => { cleanup(); reject(err) }
        const cleanup = () => {
          stream.off('drain', onDrain)
          stream.off('error', onError)
        }
        stream.once('drain', onDrain)
        stream.once('error', onError)
      })
      let downloaded = 0
      try {
        for await (const chunk of body) {
          const buf = Buffer.from(chunk)
          downloaded += buf.length
          if (downloaded > MAX_UPDATE_BYTES) throw new Error('更新包体积超出限制')
          hash.update(buf)
          await writeChunk(buf)
          if (state.mainWindow && !state.mainWindow.isDestroyed()) {
            state.mainWindow.webContents.send('download-progress', {
              percent: totalSize > 0 ? Math.round((downloaded / totalSize) * 100) : 0,
              bytesPerSecond: 0, downloaded, total: totalSize,
            })
          }
        }
        if (streamError) throw streamError
        await new Promise<void>((resolve, reject) => {
          const onError = (err: Error) => reject(err)
          stream.once('error', onError)
          stream.end(() => { stream.off('error', onError); resolve() })
        })
        if (streamError) throw streamError
      } catch (e) {
        stream.destroy()
        throw e
      }
      const actualHash = hash.digest('hex')
      if (actualHash !== expected) {
        try { unlinkSync(tempPath) } catch {}
        tempPath = ''
        return { success: false, error: 'SHA256 校验失败' }
      }
      if (existsSync(destPath)) unlinkSync(destPath)
      renameSync(tempPath, destPath)
      tempPath = ''
      return { success: true, path: destPath, size: downloaded }
    } catch (e: any) {
      if (tempPath) { try { unlinkSync(tempPath) } catch {} }
      return { success: false, error: e.message || '下载失败' }
    }
  })

  ipcMain.handle('install-update', async (_e: Electron.IpcMainInvokeEvent, filePath: string) => {
    try {
      if (!validateInstallPath(filePath)) return { success: false, error: '非法的安装包路径：仅允许 downloads 目录下的 .dmg/.exe/.AppImage/.deb 文件' }
      if (os.platform() === 'win32') { require('child_process').spawn(filePath, ['/S'], { detached: true, stdio: 'ignore' }); return { success: true } }
      else { require('electron').shell.openPath(filePath); return { success: true } }
    } catch (e: any) { return { success: false, error: e.message || '启动安装失败' } }
  })

  // ── 数据备份与恢复 ──
  ipcMain.handle('backup-data', async () => {
    const fs = require('fs')
    let tempDir = ''
    try {
      const { ZipArchive: ArchiverClass } = require('archiver')
      const { dialog } = require('electron')
      const defaultName = `ainovel-backup-${new Date().toISOString().slice(0, 10)}.zip`
      const result = await dialog.showSaveDialog({
        title: '导出数据快照',
        defaultPath: defaultName,
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
      })
      if (result.canceled || !result.filePath) return { success: false, error: '取消' }
      const outPath = result.filePath
      tempDir = fs.mkdtempSync(join(os.tmpdir(), 'ainovel-backup-'))
      const snapshotPath = join(tempDir, 'ainovel.db')
      // 使用 SQLite 在线备份生成一致快照，避免直接打包运行中的 .db + WAL/SHM
      await getDB().database.backup(snapshotPath)
      const topEntries = fs.readdirSync(GUI_DATA_DIR, { withFileTypes: true })
      return await new Promise<{ success: boolean; path?: string; error?: string }>((resolve) => {
        let settled = false
        const finish = (value: { success: boolean; path?: string; error?: string }) => {
          if (settled) return
          settled = true
          if (tempDir) {
            try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch {}
            tempDir = ''
          }
          resolve(value)
        }
        const output = fs.createWriteStream(outPath)
        const archive = new ArchiverClass({ zlib: { level: 6 } })
        output.on('close', () => finish({ success: true, path: outPath, error: undefined }))
        output.on('error', (err: Error) => finish({ success: false, error: err.message }))
        archive.on('error', (err: Error) => finish({ success: false, error: err.message }))
        archive.pipe(output)
        for (const entry of topEntries) {
          if (entry.name === 'ainovel.db' || entry.name === 'ainovel.db-wal' || entry.name === 'ainovel.db-shm') continue
          if (isRestoreMaterial(entry.name)) continue
          const full = join(GUI_DATA_DIR, entry.name)
          if (entry.isDirectory()) archive.directory(full, `ainovel-gui/${entry.name}`)
          else if (entry.isFile()) archive.file(full, { name: `ainovel-gui/${entry.name}` })
        }
        archive.file(snapshotPath, { name: 'ainovel-gui/ainovel.db' })
        archive.finalize().catch((err: Error) => finish({ success: false, error: err.message }))
      })
    } catch (e: any) {
      if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch {} }
      return { success: false, error: e.message || '备份失败' }
    }
  })

  let restoring = false
  ipcMain.handle('restore-data', async () => {
    if (restoring) return { success: false, error: '正在恢复数据，请稍候' }
    restoring = true
    const fs = require('fs')
    let tempDir = ''
    try {
      const { dialog } = require('electron')
      const result = await dialog.showOpenDialog({
        title: '从快照恢复数据',
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
        properties: ['openFile'],
      })
      if (result.canceled || result.filePaths.length === 0) return { success: false, error: '取消' }
      const zipPath = result.filePaths[0]
      const extract = require('extract-zip')
      tempDir = fs.mkdtempSync(join(os.tmpdir(), 'ainovel-restore-'))
      await extract(zipPath, {
        dir: tempDir,
        onEntry: (entry: any) => {
          const name = String(entry.fileName || '').replace(/\\/g, '/')
          if (!name.startsWith('ainovel-gui/') || name.includes('..') || name.startsWith('/') || name.includes('\0')) {
            throw new Error('备份包包含非法路径')
          }
          if (entry.externalFileAttributes && ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) {
            throw new Error('备份包不允许包含符号链接')
          }
        },
      })
      const srcDir = join(tempDir, 'ainovel-gui')
      if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) throw new Error('备份包格式无效')
      if (!fs.existsSync(join(srcDir, 'ainovel.db')) || !fs.statSync(join(srcDir, 'ainovel.db')).isFile()) {
        throw new Error('备份包缺少 ainovel.db')
      }

      // 不能用 AppDatabase 验证空文件：它会按新库初始化，掩盖无效快照。
      const Database = require('better-sqlite3')
      const snapshot = new Database(join(srcDir, 'ainovel.db'), { readonly: true, fileMustExist: true })
      try {
        if (snapshot.pragma('quick_check', { simple: true }) !== 'ok' ||
            !snapshot.prepare("SELECT value FROM _meta WHERE key = 'schema_version'").get() ||
            !snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'books'").get()) {
          throw new Error('备份数据库无效')
        }
      } catch (error) {
        log.warn('restore-data:validate', error)
        throw new Error('备份数据库无效，未替换现有数据')
      } finally {
        snapshot.close()
      }

      // 先停引擎，再对当前数据库做一致性在线备份
      const { stopAinovelProcess } = require('./writing')
      await stopAinovelProcess()
      if (!fs.existsSync(GUI_DATA_DIR)) fs.mkdirSync(GUI_DATA_DIR, { recursive: true })
      const preRestorePath = join(GUI_DATA_DIR, `pre-restore-${Date.now()}.db`)
      await getDB().database.backup(preRestorePath)
      if (state.ainovelProcess) throw new Error('创作引擎已重新启动，已取消恢复')
      replaceSnapshot(GUI_DATA_DIR, srcDir, () => {
        state.db?.close()
        state.db = null
      }, getDB, error => log.warn('restore-data:cleanup', error))
      return { success: true }
    } catch (e: any) {
      log.error('restore-data', e)
      return { success: false, error: e?.code ? '恢复失败，请检查备份文件和目录权限' : e?.message || '恢复失败' }
    } finally {
      restoring = false
      if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch (error) { log.warn('restore-data:cleanup-temp', error) } }
    }
  })
}

function semverGt(a: string, b: string) {
  const pa = a.replace(/^v/, '').split('.').map(Number)
  const pb = b.replace(/^v/, '').split('.').map(Number)
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) > (pb[i] || 0)) return true; if ((pa[i] || 0) < (pb[i] || 0)) return false }
  return false
}

module.exports = { register }
