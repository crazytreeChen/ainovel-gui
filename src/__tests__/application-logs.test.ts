import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearLogBuffer, flushLogging, getLogExportText, getLogSettings, getLogWriteHealth,
  ingestRendererLogs, initLogging, updateLogSettings,
} from '../../electron/logger'
import { appendLogEntries, reportRendererError } from '../lib/utils/applicationLogs'
import type { LogEntry, RendererLogItem } from '../shared/ipc'

afterEach(() => {
  clearLogBuffer()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function entry(id: number): LogEntry {
  return { id, time: '', module: 'main', level: 'info', message: '', fields: '', raw: `entry ${id}` }
}

describe('应用日志', () => {
  it('合并快照与推送的重叠部分，按缓冲行数保留最新记录', () => {
    const result = appendLogEntries([entry(1), entry(2)], [entry(2), entry(3), entry(3)], 2, 0)
    expect(result.map(item => item.id)).toEqual([2, 3])
  })

  it('清空后丢弃仍在投递的旧记录，但保留新日志', () => {
    const result = appendLogEntries([], [entry(4), entry(5), entry(6)], 100, 5)
    expect(result.map(item => item.id)).toEqual([6])
  })

  it('同一异常只上报一次，保留类别和行列，不传递异常原文和堆栈', async () => {
    initLogging({ logDir: '', loadSettings: () => ({ enabled: true }) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const writeLogs = vi.fn(async (items: RendererLogItem[]) => ingestRendererLogs(items))
    vi.stubGlobal('window', { electronAPI: { writeLogs } })
    const error = new TypeError('不应上报的正文')
    error.stack = 'TypeError: 不应上报的正文\n    at render (Panel.tsx:24:9)'
    await reportRendererError('react', error)
    await reportRendererError('window', error)

    expect(writeLogs).toHaveBeenCalledOnce()
    expect(JSON.stringify(writeLogs.mock.calls)).not.toMatch(/正文|Panel\.tsx/)
    expect(getLogExportText()).toContain('[ERROR] [renderer:react] 组件渲染异常：TypeError line=24 column=9')
  })

  it('整批校验前端日志，拒绝冒用主进程模块且不写入半批数据', () => {
    initLogging({ logDir: '', loadSettings: () => ({ enabled: true, level: 'info' }) })
    expect(() => ingestRendererLogs([
      { module: 'renderer', level: 'info', message: '第一条' },
      { module: 'main', level: 'info', message: '第二条' },
    ])).toThrow('前端日志参数无效')
    expect(getLogExportText()).toBe('')
  })

  it('上报失败不再抛出未处理的 Promise 异常', async () => {
    const writeLogs = vi.fn().mockRejectedValue(new Error('连接中断'))
    vi.stubGlobal('window', { electronAPI: { writeLogs } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(reportRendererError('promise', new Error('页面异常'))).resolves.toBeUndefined()
    expect(writeLogs).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('持久化失败时不应用新的日志开关和保留策略', () => {
    initLogging({
      logDir: '',
      loadSettings: () => ({ enabled: true, retentionDays: 14 }),
      saveSettings: () => { throw new Error('保存失败') },
    })
    expect(() => updateLogSettings({ enabled: false, retentionDays: 1 })).toThrow('保存失败')
    expect(getLogSettings()).toMatchObject({ enabled: true, retentionDays: 14 })
  })

  it('一批多条日志只触发一次异步 append，刷新后等待落盘', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'ainovel-log-batch-'))
    const append = vi.spyOn(fs.promises, 'appendFile').mockResolvedValue()
    try {
      initLogging({ logDir: dir, loadSettings: () => ({ enabled: true, level: 'info' }) })
      ingestRendererLogs([
        { module: 'renderer', level: 'info', message: '第一条' },
        { module: 'renderer', level: 'info', message: '第二条' },
      ])
      await flushLogging()
      expect(append).toHaveBeenCalledOnce()
      expect(String(append.mock.calls[0][1])).toContain('第一条\n')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('落盘失败只在控制台记录一次并公开健康状态', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'ainovel-log-readonly-'))
    const error = Object.assign(new Error('只读文件系统'), { code: 'EROFS' })
    vi.spyOn(fs.promises, 'appendFile').mockRejectedValue(error)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      initLogging({ logDir: dir, loadSettings: () => ({ enabled: true }) })
      ingestRendererLogs([{ module: 'renderer', level: 'error', message: '磁盘测试' }])
      await flushLogging()
      expect(getLogWriteHealth()).toMatchObject({ ok: false, error: expect.stringContaining('EROFS') })
      expect(getLogExportText()).toContain('[ERROR] [logger] 应用日志未落盘')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
