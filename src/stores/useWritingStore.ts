import { create } from 'zustand'
import { useUIStore } from './useUIStore'
import type { ElectronAPI } from '@/shared/ipc'
import type { StreamOutputEvent } from '@/shared/workspace-save'

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}

export type WritingOpResult = { ok: boolean; error?: string }

export interface WritingState {
  streamOutput: { type: string; text: string }[]
  inputHistory: string[]
  starting: boolean
  activeRunId: string

  startWriting: (prompt: string, bookId?: string) => Promise<WritingOpResult>
  resumeWriting: (bookId: string) => Promise<WritingOpResult>
  confirmContinueWriting: (bookId: string) => Promise<WritingOpResult>
  sendInput: (text: string, bookId?: string) => Promise<boolean>
  pauseWriting: () => Promise<boolean>
  stopWriting: () => Promise<boolean>
  runDiag: () => Promise<void>
  runExport: (bookId: string, args: string) => Promise<void>
  appendStreamOutput: (text: { type: string; text: string } | string) => void
  acceptStreamOutput: (bookId: string, output: StreamOutputEvent) => boolean
  beginStreamRun: (runId: string) => void
  clearStreamOutput: () => void
  pushToHistory: (text: string) => void
}

function normalizeResult(result: any, fallback: string): WritingOpResult {
  if (result && typeof result === 'object' && 'ok' in result) {
    return { ok: !!result.ok, error: result.error }
  }
  // 兼容旧 boolean 返回（理论上已不走）
  if (result === true) return { ok: true }
  return { ok: false, error: fallback }
}

function reportError(message: string) {
  const ui = useUIStore.getState()
  ui.setError(message)
  ui.addToast({ id: Date.now(), message, type: 'error' })
}

function newRunId() {
  return globalThis.crypto.randomUUID()
}

export const useWritingStore = create<WritingState>((set, get) => ({
  streamOutput: [],
  inputHistory: [],
  starting: false,
  activeRunId: '',

  appendStreamOutput: (text) => set((s) => {
    const entry = typeof text === 'string' ? { type: 'content', text } : text
    const prev = s.streamOutput
    if (prev.length === 0) return { streamOutput: [entry] }
    const last = prev[prev.length - 1]
    if (last.type === entry.type) {
      return {
        streamOutput: [...prev.slice(0, -1), { type: last.type, text: last.text + entry.text }],
      }
    }
    return { streamOutput: [...prev, entry] }
  }),

  clearStreamOutput: () => set({ streamOutput: [], activeRunId: '' }),

  beginStreamRun: (runId) => set({ activeRunId: runId, streamOutput: [] }),

  acceptStreamOutput: (bookId, output) => {
    if (!output || output.bookId !== bookId || !output.runId || output.runId !== get().activeRunId) return false
    if (!output.chunk || typeof output.chunk.type !== 'string' || typeof output.chunk.text !== 'string') return false
    get().appendStreamOutput(output.chunk)
    return true
  },

  pushToHistory: (text) => set((s) => ({
    inputHistory: [...s.inputHistory.slice(-199), text],
  })),

  startWriting: async (prompt, bookId) => {
    const api = window.electronAPI
    if (!api) return { ok: false, error: 'Electron API 不可用' }
    if (get().starting) return { ok: false, error: '正在启动中，请勿重复操作' }
    try {
      const runId = newRunId()
      set({ starting: true, activeRunId: runId, streamOutput: [] })
      useUIStore.getState().setMode('running')
      useUIStore.getState().setError(null)
      const result = normalizeResult(await api.startWriting(prompt, bookId, runId), '启动失败')
      if (!result.ok) {
        useUIStore.getState().setError(result.error || '启动失败')
        useUIStore.getState().setMode(bookId ? 'idle' : 'welcome')
        useUIStore.getState().addToast({
          id: Date.now(),
          message: result.error || '启动失败',
          type: 'error',
        })
        set({ activeRunId: '' })
      }
      return result
    } catch (e: any) {
      useUIStore.getState().setError(e.message)
      useUIStore.getState().setMode(bookId ? 'idle' : 'welcome')
      useUIStore.getState().addToast({ id: Date.now(), message: e.message || '启动异常', type: 'error' })
      set({ activeRunId: '' })
      return { ok: false, error: e.message || '启动异常' }
    } finally {
      set({ starting: false })
    }
  },

  resumeWriting: async (bookId) => {
    const api = window.electronAPI
    if (!api) return { ok: false, error: 'Electron API 不可用' }
    if (get().starting) return { ok: false, error: '正在启动中，请勿重复操作' }
    try {
      const runId = newRunId()
      set({ starting: true, activeRunId: runId, streamOutput: [] })
      useUIStore.getState().setMode('running')
      useUIStore.getState().setError(null)
      const result = normalizeResult(await api.resumeWriting(bookId, runId), '恢复失败')
      if (!result.ok) {
        useUIStore.getState().setError(result.error || '恢复失败')
        useUIStore.getState().setMode('idle')
        useUIStore.getState().addToast({
          id: Date.now(),
          message: result.error || '恢复失败',
          type: 'error',
        })
        set({ activeRunId: '' })
      }
      return result
    } catch (e: any) {
      useUIStore.getState().setError(e.message)
      useUIStore.getState().setMode('idle')
      useUIStore.getState().addToast({ id: Date.now(), message: e.message || '恢复异常', type: 'error' })
      set({ activeRunId: '' })
      return { ok: false, error: e.message || '恢复异常' }
    } finally {
      set({ starting: false })
    }
  },

  sendInput: async (text, bookId) => {
    const api = window.electronAPI
    if (!api) return false
    get().pushToHistory(text)
    try {
      const ok = await api.sendInput(text, bookId)
      if (!ok) {
        useUIStore.getState().addToast({
          id: Date.now(),
          message: '发送失败：未找到当前书籍或创作引擎不可用',
          type: 'error',
        })
      }
      return ok
    } catch (e: any) {
      reportError(e?.message || '发送失败')
      return false
    }
  },

  pauseWriting: async () => {
    const api = window.electronAPI
    if (!api) return false
    try {
      const result = await api.pauseWriting()
      if (result) {
        useUIStore.getState().setMode('paused')
      } else {
        useUIStore.getState().addToast({ id: Date.now(), message: '暂停失败：创作引擎未运行', type: 'error' })
      }
      return result
    } catch (e: any) {
      reportError(e?.message || '暂停失败')
      return false
    }
  },

  stopWriting: async () => {
    const api = window.electronAPI
    if (!api) return false
    try {
      await api.stopWriting()
      set({ activeRunId: '' })
      useUIStore.getState().setMode('idle')
      return true
    } catch (e: any) {
      reportError(e?.message || '停止失败')
      return false
    }
  },

  confirmContinueWriting: async (bookId) => {
    const api = window.electronAPI
    if (!api) return { ok: false, error: 'Electron API 不可用' }
    if (get().starting) return { ok: false, error: '正在启动中，请勿重复操作' }
    try {
      const runId = newRunId()
      set({ starting: true, activeRunId: runId, streamOutput: [] })
      useUIStore.getState().setMode('running')
      useUIStore.getState().setError(null)
      const result = normalizeResult(await api.confirmContinueWriting(bookId, runId), '继续失败')
      if (!result.ok) {
        const message = result.error || '继续失败'
        useUIStore.getState().setError(message)
        useUIStore.getState().setMode('idle')
        useUIStore.getState().addToast({
          id: Date.now(),
          message,
          type: 'error',
        })
        set({ activeRunId: '' })
      }
      return result
    } catch (e: any) {
      const message = e?.message || '继续异常'
      useUIStore.getState().setError(message)
      useUIStore.getState().setMode('idle')
      reportError(message)
      set({ activeRunId: '' })
      return { ok: false, error: message }
    } finally {
      set({ starting: false })
    }
  },

  runDiag: async () => {
    const api = window.electronAPI
    if (!api) return
    try {
      const result = await api.runDiag()
      const report = await api.readDiagReport()
      useUIStore.getState().setDiagReport(report || result)
      useUIStore.getState().pushModal('diagnostics')
    } catch (e: any) {
      const message = e?.message || '诊断执行失败'
      useUIStore.getState().setDiagReport(message)
      useUIStore.getState().setError(message)
      useUIStore.getState().addToast({ id: Date.now(), message, type: 'error' })
      useUIStore.getState().pushModal('diagnostics')
    }
  },

  runExport: async (bookId, args) => {
    const api = window.electronAPI
    if (!api) return
    try {
      useUIStore.getState().pushModal('export', { id: bookId })
      const result = await api.runExport(bookId, args)
      if (typeof result === 'string' && result.startsWith('导出失败')) {
        reportError(result)
      }
    } catch (e: any) {
      reportError(e?.message || '导出失败')
    }
  },
}))
