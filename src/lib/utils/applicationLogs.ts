import type { LogEntry } from '@/shared/ipc'

// 快照和实时推送可能重叠；清空前已发出的消息也可能仍在投递。
export function appendLogEntries(entries: LogEntry[], batch: LogEntry[], limit: number, clearedThroughId: number) {
  let lastId = entries[entries.length - 1]?.id ?? clearedThroughId
  const fresh: LogEntry[] = []
  for (const entry of batch) {
    if (entry.id <= lastId) continue
    fresh.push(entry)
    lastId = entry.id
  }
  return fresh.length ? entries.concat(fresh).slice(-limit) : entries
}

const errorLabels = {
  window: '页面运行时异常',
  promise: '未处理的 Promise 拒绝',
  react: '组件渲染异常',
}
const reported = new WeakSet<Error>()

export async function reportRendererError(source: keyof typeof errorLabels, reason: unknown, event?: ErrorEvent) {
  if (typeof window === 'undefined' || !window.electronAPI?.writeLogs) return
  try {
    const error = reason instanceof Error ? reason : null
    if (error && reported.has(error)) return
    if (error) reported.add(error)

    // 异常消息和堆栈可能含正文、凭据和本地路径，只提取异常类别和代码行列。
    const type = error && /^(?:Type|Range|Reference|Syntax|URI|Eval|Aggregate|Abort|Network)?Error$/.test(error.name)
      ? error.name : 'Error'
    const frame = error?.stack?.match(/^\s*at .+:(\d+):(\d+)\)?$/m)
    const line = event?.lineno || frame?.[1]
    const column = event?.colno || frame?.[2]
    await window.electronAPI.writeLogs([{
      module: `renderer:${source}`,
      level: 'error',
      message: `${errorLabels[source]}：${type}`,
      fields: line ? `line=${line} column=${column || 0}` : '',
    }])
  } catch {
    // 不能再次走日志 IPC，否则上报失败本身会触发 unhandledrejection。
    console.warn('前端异常日志上报失败')
  }
}
