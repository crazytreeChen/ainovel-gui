import { useEffect, useRef } from 'react'
import { useAppStore } from '@/stores/useAppStore'
import { useWritingStore } from '@/stores/useWritingStore'
import { useUIStore } from '@/stores/useUIStore'
import { newEvents } from '@/lib/utils/eventAlerts'

/**
 * 监听 Electron IPC 事件：运行时推送、进程退出、流式输出、初始化检查
 */
export function useIPCListeners() {
  const mode = useAppStore((s) => s.mode)
  const setBinaryInfo = useAppStore((s) => s.setBinaryInfo)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const refreshEvents = useAppStore((s) => s.refreshEvents)
  const refreshChapters = useAppStore((s) => s.refreshChapters)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const lastErrorKeyRef = useRef<string>('')
  const errorBookRef = useRef<string>('')
  const awaitingBaselineRef = useRef(true)

  useEffect(() => {
    let cancelled = false
    async function init() {
      if (!window.electronAPI) return
      try {
        const info = await window.electronAPI.checkBinary()
        if (cancelled) return
        setBinaryInfo(info)
        await Promise.allSettled([refreshSnapshot(), refreshChapters()])
      } catch (e) {
        console.error('初始化检查失败', e)
      }
    }
    void init()
    return () => { cancelled = true }
  }, [setBinaryInfo, refreshSnapshot, refreshChapters])

  useEffect(() => {
    if (mode !== 'running' || !window.electronAPI) {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
      return
    }
    let cancelled = false
    let polling = false
    const refreshAll = async () => {
      if (polling || cancelled) return
      polling = true
      try {
        await Promise.allSettled([refreshSnapshot(), refreshEvents(), refreshChapters()])
      } finally {
        polling = false
      }
    }
    const cleanupPush = window.electronAPI.onRuntimeUpdate(() => { void refreshAll() })
    pollRef.current = setInterval(() => { void refreshAll() }, 10000)
    return () => {
      cancelled = true
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
      if (cleanupPush) cleanupPush()
    }
  }, [mode, refreshSnapshot, refreshEvents, refreshChapters])

  useEffect(() => {
    if (!window.electronAPI) return
    const cleanup = window.electronAPI.onProcessExited(async (exit) => {
      const activeBookId = useAppStore.getState().activeBookId
      if (exit.bookId && activeBookId && exit.bookId !== activeBookId) return
      const currentRunId = useWritingStore.getState().activeRunId
      if (exit.runId && currentRunId && exit.runId !== currentRunId) return
      try {
        await refreshSnapshot()
      } catch (e) {
        console.error('刷新进程退出后的快照失败', e)
      }
      const snap = useAppStore.getState().snapshot
      if (snap.isRunning) {
        useAppStore.getState().setMode('running')
      } else if (snap.phase === 'complete') {
        useAppStore.getState().setMode('completed')
      } else {
        useAppStore.getState().setMode('idle')
      }
    })
    return cleanup
  }, [refreshSnapshot])

  useEffect(() => {
    if (!window.electronAPI) return
    const cleanup = window.electronAPI.onStreamOutput((event) => {
      const activeBookId = useAppStore.getState().activeBookId
      if (!activeBookId) return
      useWritingStore.getState().acceptStreamOutput(activeBookId, event)
    })
    return cleanup
  }, [])

  // 监听 ERROR 事件并弹 Toast
  useEffect(() => {
    const unsub = useAppStore.subscribe((state, prevState) => {
      if (state.activeBookId !== errorBookRef.current) {
        errorBookRef.current = state.activeBookId
        awaitingBaselineRef.current = true
        return
      }
      if (awaitingBaselineRef.current) {
        if (state.events !== prevState.events) awaitingBaselineRef.current = false
        return
      }
      if (prevState.events.length > 0 && state.events.length === 0) {
        awaitingBaselineRef.current = true
        return
      }
      for (const event of newEvents(prevState.events, state.events)) {
        if (event.level !== 'error') continue
        const key = `${state.activeBookId}:${event.time}:${event.category}:${event.summary}:${event.agent}`
        if (key === lastErrorKeyRef.current) continue
        lastErrorKeyRef.current = key
        useUIStore.getState().addToast({
          id: Date.now(),
          message: event.summary.slice(0, 120),
          type: 'error',
        })
      }
    })
    return unsub
  }, [])
}
