import { contextBridge, ipcRenderer } from 'electron'
import type { LogEntry, LogSettings, RendererLogItem } from '../src/shared/logs'
import type { ChapterVersion, OutlineSaveData, ProcessExitEvent, StreamOutputEvent } from '../src/shared/workspace-save'

// 暴露给渲染进程的安全 API
contextBridge.exposeInMainWorld('electronAPI', {
  // 书籍管理
  listBooks: () => ipcRenderer.invoke('list-books'),
  createBook: (name: string, style: string, phase?: string, premise?: string, tags?: string) => ipcRenderer.invoke('create-book', name, style, phase, premise, tags),
  deleteBook: (id: string) => ipcRenderer.invoke('delete-book', id),
  getBook: (id: string) => ipcRenderer.invoke('get-book', id),
  getBookDir: (id: string) => ipcRenderer.invoke('get-book-dir', id),
  getGuiDataDir: () => ipcRenderer.invoke('get-gui-data-dir'),

  // 大纲管理
  getBookOutline: (id: string) => ipcRenderer.invoke('get-book-outline', id),
  saveBookOutline: (id: string, data: OutlineSaveData) => ipcRenderer.invoke('save-book-outline', id, data),
  retryBookOutlineSync: (id: string) => ipcRenderer.invoke('retry-book-outline-sync', id),

  // 章节管理
  getBookChapters: (id: string) => ipcRenderer.invoke('get-book-chapters', id),
  getBookChapter: (id: string, num: number) => ipcRenderer.invoke('get-book-chapter', id, num),
  saveBookChapter: (id: string, num: number, content: string, title?: string, version: ChapterVersion = 'final') =>
    ipcRenderer.invoke('save-book-chapter', id, num, content, title, version),

  // 角色管理
  getBookCharacters: (id: string) => ipcRenderer.invoke('get-book-characters', id),
  saveBookCharacters: (id: string, chars: any[]) => ipcRenderer.invoke('save-book-characters', id, chars),

  // 配角名册
  getBookCast: (id: string) => ipcRenderer.invoke('get-book-cast', id),

  // 时间线管理
  getBookTimeline: (id: string) => ipcRenderer.invoke('get-book-timeline', id),

  // 质量审查
  getBookAudits: (id: string) => ipcRenderer.invoke('get-book-audits', id),

  // 图片生成
  generateImage: (providerKey: string, model: string, prompt: string, options?: { size?: string; style?: string }) =>
    ipcRenderer.invoke('generate-image', providerKey, model, prompt, options),
  saveImageProviderConfig: (imageProvider: string, imageModel: string, imageFormat?: string) =>
    ipcRenderer.invoke('save-image-provider-config', imageProvider, imageModel, imageFormat),

  // 封面图片
  selectCoverImage: () => ipcRenderer.invoke('select-cover-image'),
  saveBookCover: (id: string, imagePath: string) => ipcRenderer.invoke('save-book-cover', id, imagePath),
  getBookCover: (id: string) => ipcRenderer.invoke('get-book-cover', id),

  // 仿写画像
  getSimulationProfile: (id: string) => ipcRenderer.invoke('get-simulation-profile', id),

  // 用户规则
  getUserRules: (id: string) => ipcRenderer.invoke('get-user-rules', id),
  saveUserRules: (id: string, rules: any) => ipcRenderer.invoke('save-user-rules', id, rules),

  // 模型管理
  fetchModels: (baseUrl: string, apiKey: string, protocol: string) => ipcRenderer.invoke('fetch-models', baseUrl, apiKey, protocol),
  loadProviderConfig: () => ipcRenderer.invoke('load-provider-config'),
  saveProviderConfig: (config: any) => ipcRenderer.invoke('save-provider-config', config),
  applyProviderToBook: (bookId?: string) => ipcRenderer.invoke('apply-provider-to-book', bookId),

  // 全局配置
  saveConfigValue: (key: string, value: any) => ipcRenderer.invoke('save-config-value', key, value),
  loadConfigValue: (key: string) => ipcRenderer.invoke('load-config-value', key),

  // 应用日志
  getLogConfig: () => ipcRenderer.invoke('log:get-config'),
  setLogConfig: (patch: Partial<LogSettings>) => ipcRenderer.invoke('log:set-config', patch),
  getLogTail: (limit?: number, sinceId?: number) => ipcRenderer.invoke('log:get-tail', limit, sinceId),
  onLogEntry: (callback: (entry: LogEntry) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, entry: LogEntry) => callback(entry)
    ipcRenderer.on('log:entry', handler)
    return () => { ipcRenderer.removeListener('log:entry', handler) }
  },
  writeLogs: (items: RendererLogItem[]) => ipcRenderer.invoke('log:write', items),
  clearLogs: () => ipcRenderer.invoke('log:clear'),
  openLogDir: () => ipcRenderer.invoke('log:open-dir'),
  exportLogs: () => ipcRenderer.invoke('log:export'),

  // 快照和状态
  getSnapshot: (bookId?: string) => ipcRenderer.invoke('get-snapshot', bookId),
  getEvents: (bookId?: string) => ipcRenderer.invoke('get-events', bookId),
  clearEvents: () => ipcRenderer.invoke('clear-events'),
  listChapters: (bookId?: string) => ipcRenderer.invoke('list-chapters', bookId),

  // 创作控制
  startWriting: (prompt: string, bookId?: string, runId?: string) => ipcRenderer.invoke('start-writing', prompt, bookId, runId),
  createBookAuto: (premise: string, style?: string, runId?: string) => ipcRenderer.invoke('create-book-auto', premise, style, runId),
  resumeWriting: (bookId: string, runId?: string) => ipcRenderer.invoke('resume-writing', bookId, runId),
  sendInput: (text: string, bookId?: string) => ipcRenderer.invoke('send-input', text, bookId),
  pauseWriting: () => ipcRenderer.invoke('pause-writing'),
  stopWriting: () => ipcRenderer.invoke('stop-writing'),
  cocreateGetContext: (bookId?: string) => ipcRenderer.invoke('cocreate-get-context', bookId),
  cocreateChat: (payload: any) => ipcRenderer.invoke('cocreate-chat', payload),

  // 诊断
  runDiag: () => ipcRenderer.invoke('run-diag'),
  readDiagReport: () => ipcRenderer.invoke('read-diag-report'),
  runSimulate: (bookId: string) => ipcRenderer.invoke('run-simulate', bookId),

  // 导出
  runExport: (bookId: string, args: string) => ipcRenderer.invoke('run-export', bookId, args),

  // 目录管理
  selectDirectory: () => ipcRenderer.invoke('select-directory'),
  scanWorkspace: (dir: string) => ipcRenderer.invoke('scan-workspace', dir),
  importWorkspace: (dir: string) => ipcRenderer.invoke('import-workspace', dir),
  openDirectory: (dir: string) => ipcRenderer.invoke('open-directory', dir),

  // 系统
  checkBinary: () => ipcRenderer.invoke('check-binary'),

  // 批量操作
  previewCleanTitles: (id: string) => ipcRenderer.invoke('preview-clean-titles', id),
  batchCleanTitles: (id: string) => ipcRenderer.invoke('batch-clean-titles', id),
  batchAuditBook: (id: string, apply?: boolean, startChapter?: number, endChapter?: number, force?: boolean) =>
    ipcRenderer.invoke('batch-audit-book', id, apply, startChapter, endChapter, force),

  // 世界观/风格规则
  getWorldRules: (id: string) => ipcRenderer.invoke('get-world-rules', id),
  saveWorldRules: (id: string, rules: any[]) => ipcRenderer.invoke('save-world-rules', id, rules),
  getStyleRules: (id: string) => ipcRenderer.invoke('get-style-rules', id),
  saveStyleRules: (id: string, rules: any) => ipcRenderer.invoke('save-style-rules', id, rules),

  // 运行元信息/用量
  getRunMeta: (id: string) => ipcRenderer.invoke('get-run-meta', id),
  getUsageStats: (id: string) => ipcRenderer.invoke('get-usage-stats', id),

  // 书籍编辑
  updateBook: (id: string, fields: any) => ipcRenderer.invoke('update-book', id, fields),

  // 摘要管理
  getBookSummaries: (id: string) => ipcRenderer.invoke('get-book-summaries', id),

  // 用户指令
  getUserDirectives: (id: string) => ipcRenderer.invoke('get-user-directives', id),

  // 自动更新
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  downloadUpdate: (url: string, sha256: string) => ipcRenderer.invoke('download-update', url, sha256),
  installUpdate: (path: string) => ipcRenderer.invoke('install-update', path),
  onDownloadProgress: (callback: (data: any) => void) => {
    const handler = (_event: any, data: any) => callback(data)
    ipcRenderer.on('download-progress', handler)
    return () => ipcRenderer.removeListener('download-progress', handler)
  },

  // 全局搜索
  searchBook: (id: string, query: string) => ipcRenderer.invoke('search-book', id, query),

  // 数据备份与恢复
  backupData: () => ipcRenderer.invoke('backup-data'),
  restoreData: () => ipcRenderer.invoke('restore-data'),

  // 事件监听
  onProcessExited: (callback: (data: ProcessExitEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: ProcessExitEvent) => callback(data)
    ipcRenderer.on('process-exited', handler)
    return () => ipcRenderer.removeListener('process-exited', handler)
  },
  onSnapshotUpdate: (callback: (data: any) => void) => {
    const handler = (_event: any, data: any) => callback(data)
    ipcRenderer.on('snapshot-update', handler)
    return () => ipcRenderer.removeListener('snapshot-update', handler)
  },
  onStreamOutput: (callback: (data: StreamOutputEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: StreamOutputEvent) => callback(data)
    ipcRenderer.on('stream-output', handler)
    return () => ipcRenderer.removeListener('stream-output', handler)
  },

  // 运行时同步推送（减少前端轮询）
  onRuntimeUpdate: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('runtime-update', handler)
    return () => ipcRenderer.removeListener('runtime-update', handler)
  },

  // 规划完成事件（确认继续写作）
  onPlanningComplete: (callback: (data: { bookId: string }) => void) => {
    const handler = (_event: any, data: { bookId: string }) => callback(data)
    ipcRenderer.on('planning-complete', handler)
    return () => ipcRenderer.removeListener('planning-complete', handler)
  },
  confirmContinueWriting: (bookId: string, runId?: string) => ipcRenderer.invoke('confirm-continue-writing', bookId, runId),

  // 质量审查进度推送
  onAuditProgress: (callback: (data: { current: number; total: number; chapter: number; elapsed: number; remaining: number }) => void) => {
    const handler = (_event: any, data: any) => callback(data)
    ipcRenderer.on('audit-progress', handler)
    return () => ipcRenderer.removeListener('audit-progress', handler)
  },

  // 取消质量审查
  cancelAudit: () => ipcRenderer.invoke('cancel-audit'),

  // 应用审查修复
  batchApplyFixes: (id: string, chapters?: number[]) => ipcRenderer.invoke('batch-apply-fixes', id, chapters),
})
