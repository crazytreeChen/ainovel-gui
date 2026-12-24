import { useEffect, useMemo, useState, type FormEvent } from 'react'
import BackButton from '@/components/BackButton'
import { confirmAction } from '@/components/ConfirmModal'
import { showToast } from '@/components/Toast'
import { appendLogEntries } from '@/lib/utils/applicationLogs'
import type { LogEntry, LogLevel, LogSettings, LogWriteHealth } from '@/shared/ipc'

const LEVELS: { value: LogLevel; label: string }[] = [
  { value: 'debug', label: '调试 DEBUG' },
  { value: 'info', label: '信息 INFO' },
  { value: 'warn', label: '警告 WARN' },
  { value: 'error', label: '错误 ERROR' },
]
const PAGE_SIZE = 200

interface LogFeed {
  entries: LogEntry[]
  settings: LogSettings
  clearedThroughId: number
  health: LogWriteHealth
}

function useLogFeed() {
  const [feed, setFeed] = useState<LogFeed | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const api = window.electronAPI
    if (!api?.onLogEntry || !api.getLogTail) {
      setLoadError('日志接口不可用，请在桌面应用中打开，或完全退出应用后重新启动。')
      return
    }
    let disposed = false
    let ready = false
    let pending: LogEntry[] = []
    let timer: number | undefined
    let unsubscribe: (() => void) | undefined

    function flush() {
      timer = undefined
      const batch = pending
      pending = []
      setFeed(prev => prev && {
        ...prev,
        entries: appendLogEntries(prev.entries, batch, prev.settings.consoleBufferLines, prev.clearedThroughId),
        health: (() => {
          const failure = [...batch].reverse().find(entry => entry.module === 'logger' && entry.level === 'error')
          if (failure) return { ok: false, error: failure.message, pendingLines: 0 }
          if (batch.some(entry => entry.module === 'logger' && entry.level === 'info' && entry.message.includes('已恢复'))) {
            return { ok: true, error: '', pendingLines: 0 }
          }
          return prev.health
        })(),
      })
    }

    async function load() {
      try {
        // 先订阅再取快照，避免遗漏加载期间的日志；高频推送合并刷新。
        unsubscribe = api.onLogEntry(entry => {
          if (disposed) return
          pending.push(entry)
          if (ready && timer === undefined) timer = window.setTimeout(flush, 100)
        })
        const { entries, settings, health } = await api.getLogTail(10000)
        if (disposed) return
        setFeed({ settings, health, entries: appendLogEntries(entries, pending, settings.consoleBufferLines, 0), clearedThroughId: 0 })
        pending = []
        ready = true
      } catch {
        if (disposed) return
        unsubscribe?.()
        unsubscribe = undefined
        setLoadError('加载应用日志失败，请重试。')
      }
    }
    void load()
    return () => {
      disposed = true
      unsubscribe?.()
      window.clearTimeout(timer)
    }
  }, [attempt])

  function retry() {
    setLoadError('')
    setAttempt(value => value + 1)
  }

  return { feed, setFeed, loadError, retry }
}

function LogTable({ entries }: { entries: LogEntry[] }) {
  const [level, setLevel] = useState('')
  const [moduleName, setModuleName] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const modules = useMemo(() => {
    const names = new Set(entries.map(entry => entry.module))
    if (moduleName) names.add(moduleName)
    return [...names].sort()
  }, [entries, moduleName])
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return entries.filter(entry =>
      (!level || entry.level === level) &&
      (!moduleName || entry.module === moduleName) &&
      (!keyword || entry.raw.toLowerCase().includes(keyword)),
    )
  }, [entries, level, moduleName, query])
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const current = Math.min(page, pages - 1)
  const end = filtered.length - current * PAGE_SIZE
  const rows = filtered.slice(Math.max(0, end - PAGE_SIZE), end).reverse()

  return (
    <section className="log-view card flex-col gap-12">
      <div className="flex-row items-center flex-wrap gap-8">
        <select aria-label="按级别筛选" value={level} onChange={e => { setLevel(e.target.value); setPage(0) }}>
          <option value="">全部级别</option>
          {LEVELS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
        <select aria-label="按模块筛选" value={moduleName} onChange={e => { setModuleName(e.target.value); setPage(0) }}>
          <option value="">全部模块</option>
          {modules.map(name => <option key={name}>{name}</option>)}
        </select>
        <input className="input-field log-search flex-1" type="search" aria-label="搜索日志"
          placeholder="搜索时间、模块或日志内容" value={query}
          onChange={e => { setQuery(e.target.value); setPage(0) }}
          onKeyDown={e => { if (e.key === '?') e.stopPropagation() }} />
        <span className="text-muted text-sm">{filtered.length} / {entries.length} 条 · 最新在前</span>
        {pages > 1 && (
          <>
            <button className="welcome-mode-btn" disabled={!current} onClick={() => setPage(current - 1)}>较新</button>
            <span className="mono text-sm">{current + 1} / {pages}</span>
            <button className="welcome-mode-btn" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>较早</button>
          </>
        )}
      </div>
      {rows.length === 0 ? (
        <div className="flex-center flex-1 text-muted">
          {entries.length ? '没有匹配的日志，请调整筛选条件。' : '本次启动暂无日志。'}
        </div>
      ) : (
        <div className="overflow-auto flex-1" key={`${level}:${moduleName}:${query}:${current}`}>
          <table className="log-table mono text-sm">
            <thead>
              <tr><th>时间</th><th>级别</th><th>模块</th><th>消息与字段</th></tr>
            </thead>
            <tbody>
              {rows.map(entry => (
                <tr key={entry.id}>
                  <td className="text-muted">{entry.time}</td>
                  <td data-level={entry.level}>{entry.level.toUpperCase()}</td>
                  <td>{entry.module}</td>
                  <td>{entry.message}{entry.fields && <span className="text-muted"> {entry.fields}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export default function LogConsolePage() {
  const { feed, setFeed, loadError, retry } = useLogFeed()
  const [busy, setBusy] = useState('')

  async function run(label: string, action: () => Promise<void>) {
    if (busy) return
    setBusy(label)
    try {
      await action()
    } catch {
      showToast(`${label}失败，请重试`, 'error')
    } finally {
      setBusy('')
    }
  }

  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const level = LEVELS.find(item => item.value === form.get('level'))?.value
    if (!level) {
      showToast('请选择记录级别', 'error')
      return
    }
    void run('保存设置', async () => {
      const result = await window.electronAPI.setLogConfig({
        enabled: form.has('enabled'),
        level,
        retentionDays: Number(form.get('retentionDays')),
        maxTotalMB: Number(form.get('maxTotalMB')),
        consoleBufferLines: Number(form.get('consoleBufferLines')),
      })
      if (!result.ok) return showToast(result.error, 'error')
      const { settings } = result
      setFeed(prev => prev && { ...prev, settings, entries: prev.entries.slice(-settings.consoleBufferLines) })
      showToast('日志设置已保存', 'success')
    })
  }

  function openDirectory() {
    void run('打开日志目录', async () => {
      const result = await window.electronAPI.openLogDir()
      if (!result.ok) showToast(result.error, 'error')
    })
  }

  function exportLogs() {
    void run('导出日志', async () => {
      const result = await window.electronAPI.exportLogs()
      if (result.success) showToast(`已导出 ${result.lines} 条日志`, 'success')
      else if ('error' in result) showToast(result.error, 'error')
    })
  }

  function clearLogs() {
    void run('清空日志', async () => {
      const confirmed = await confirmAction({
        title: '清空应用日志',
        message: '将清空当前缓冲区，并删除日志目录中所有应用日志文件，包括历史轮转日志。此操作无法撤销，建议先导出。',
        confirmText: '确认清空',
        tone: 'danger',
      })
      if (!confirmed) return
      const result = await window.electronAPI.clearLogs()
      if (!result.ok) return showToast(result.error, 'error')
      const { clearedThroughId } = result
      setFeed(prev => prev && {
        ...prev, clearedThroughId, entries: prev.entries.filter(entry => entry.id > clearedThroughId),
        health: { ok: true, error: '', pendingLines: 0 },
      })
      showToast(`已清空缓冲区，删除 ${result.removed} 个日志文件`, 'success')
    })
  }

  const settings = feed?.settings
  return (
    <main className="log-console h-full scroll-y flex-col gap-16 p-24" aria-busy={!!busy}>
      <header className="flex-row flex-wrap items-center gap-12">
        <BackButton to="/settings" label="← 系统设置" />
        <h2 className="mono text-accent text-lg">日志控制台</h2>
        {settings && (
          <span className={settings.enabled ? 'text-success' : 'text-muted'} role="status">
            {busy ? `${busy}…` : settings.enabled ? `记录中 · ${settings.level.toUpperCase()} 及以上` : '已停止记录'}
          </span>
        )}
        <div className="ml-auto flex-row flex-wrap gap-8">
          <button className="welcome-mode-btn" disabled={!feed || !!busy} onClick={openDirectory}>打开日志目录</button>
          <button className="welcome-mode-btn" disabled={!feed?.entries.length || !!busy} onClick={exportLogs}>导出日志</button>
          <button className="btn btn-danger" disabled={!feed || !!busy} onClick={clearLogs}>清空日志</button>
        </div>
      </header>
      {loadError ? (
        <div className="card flex-row items-center gap-12" role="alert">
          <span className="text-error">{loadError}</span>
          <button className="welcome-mode-btn" onClick={retry}>重试</button>
        </div>
      ) : !feed || !settings ? (
        <div className="text-muted" role="status">正在加载日志…</div>
      ) : (
        <>
          {!feed.health.ok && <div className="card text-error" role="alert">{feed.health.error}</div>}
          <form className="card" onSubmit={saveSettings}>
            <fieldset className="log-settings" disabled={!!busy}>
              <label className="flex-row items-center gap-6">
                <input type="checkbox" name="enabled" defaultChecked={settings.enabled} />开启记录
              </label>
              <label>最低记录级别
                <select name="level" defaultValue={settings.level}>
                  {LEVELS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </label>
              <label>保留天数
                <input type="number" name="retentionDays" min={1} max={365} required defaultValue={settings.retentionDays} />
              </label>
              <label>日志总容量（MB）
                <input type="number" name="maxTotalMB" min={1} max={4096} required defaultValue={settings.maxTotalMB} />
              </label>
              <label>缓冲行数
                <input type="number" name="consoleBufferLines" min={100} max={10000} required defaultValue={settings.consoleBufferLines} />
              </label>
              <button className="welcome-mode-btn active" type="submit">保存设置</button>
            </fieldset>
            <p className="text-sm text-muted mt-8">设置同时作用于桌面应用日志和引擎写入下本书的 logs/ 目录；容量上限分别独立计算。控制台显示桌面应用最近一次启动的日志；引擎文件可通过作品目录查看。导出最近最多 5000 条，不受筛选影响。</p>
          </form>
          <LogTable key={feed.clearedThroughId} entries={feed.entries} />
        </>
      )}
    </main>
  )
}
