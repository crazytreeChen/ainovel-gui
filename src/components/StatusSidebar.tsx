import { useState, useEffect } from 'react'
import { useBookStore } from '@/stores/useAppStore'
import { FLOW_LABELS, AGENT_DISPLAY, AGENT_COLORS, AGENT_TASK_LABELS } from '@/types'
import { getPhaseLabel } from '@/lib/utils/phaseLabel'

interface DailyWordsRecord {
  date: string
  lastTotal: number
  words: number
  bookName?: string
  /** 近 7 日每日净新增字数，用于本周目标进度 */
  history?: Record<string, number>
}

const WEEK_HISTORY_DAYS = 7

function recentDateKeys(base = new Date()): Set<string> {
  const keys = new Set<string>()
  for (let i = 0; i < WEEK_HISTORY_DAYS; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - i)
    keys.add(localDateKey(d))
  }
  return keys
}

function pruneHistory(history: Record<string, number> | undefined, validKeys: Set<string>): Record<string, number> {
  const next: Record<string, number> = {}
  if (!history) return next
  for (const [key, value] of Object.entries(history)) {
    if (validKeys.has(key) && typeof value === 'number' && Number.isFinite(value)) next[key] = Math.max(0, value)
  }
  return next
}

function localDateKey(date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function readDailyWords(key: string): DailyWordsRecord | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.date !== 'string' || typeof parsed.lastTotal !== 'number' || typeof parsed.words !== 'number') return null
    return parsed as DailyWordsRecord
  } catch {
    return null
  }
}

function writeDailyWords(key: string, record: DailyWordsRecord) {
  try { localStorage.setItem(key, JSON.stringify(record)) } catch { /* localStorage 不可用时仅保留会话内统计 */ }
}

function formatNumber(n: number): string {
  if (n === 0) return '0'
  return n.toLocaleString()
}

function formatTokensCompact(n: number): string {
  if (n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function formatCostUSD(usd: number): string {
  if (usd <= 0) return ''
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}

function Field({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="sidebar-field">
      <span className="sidebar-label">{label}</span>
      <span className={highlight ? 'sidebar-highlight' : 'sidebar-value'}>{value}</span>
    </div>
  )
}

function agentStateColor(state: string): string {
  switch (state) {
    case 'running': return 'var(--color-success)'
    case 'failed': return 'var(--color-error)'
    default: return 'var(--color-dim)'
  }
}

function agentStateIcon(state: string): string {
  switch (state) {
    case 'running': return '●'
    case 'failed': return '×'
    default: return '·'
  }
}

function agentStateLabel(state: string): string {
  switch (state) {
    case 'running': return '运行中'
    case 'failed': return '异常'
    default: return '待命'
  }
}

export default function StatusSidebar() {
  const snapshot = useBookStore((s) => s.snapshot)
  const activeBookId = useBookStore((s) => s.activeBookId)
  const [dailyGoal, setDailyGoal] = useState(0)
  const [weeklyGoal, setWeeklyGoal] = useState(0)
  const [todayWords, setTodayWords] = useState(0)
  const [weekWords, setWeekWords] = useState(0)

  useEffect(() => {
    if (!window.electronAPI) return
    window.electronAPI.loadConfigValue('writing_daily_goal').then((v: number) => {
      const goal = Number(v)
      if (goal > 0) setDailyGoal(goal)
    }).catch(() => {})
    window.electronAPI.loadConfigValue('writing_weekly_goal').then((v: number) => {
      const goal = Number(v)
      if (goal > 0) setWeeklyGoal(goal)
    }).catch(() => {})
  }, [])

  useEffect(() => {
    const total = Number(snapshot.totalWordCount) || 0
    if (!activeBookId || !snapshot.novelName) return
    const key = `ainovel:daily-words:${activeBookId}`
    const today = localDateKey()
    const record = readDailyWords(key)
    const nameChanged = !!record?.bookName && record.bookName !== snapshot.novelName
    const validKeys = recentDateKeys()
    const history = pruneHistory(record?.history, validKeys)

    let words = 0
    if (record && record.date === today && !nameChanged) {
      words = record.lastTotal !== total
        ? Math.max(0, record.words + (total - record.lastTotal))
        : record.words
    }
    history[today] = words

    writeDailyWords(key, {
      date: today,
      lastTotal: total,
      words,
      bookName: snapshot.novelName,
      history,
    })
    setTodayWords(words)
    setWeekWords(Object.values(history).reduce((sum, value) => sum + value, 0))
  }, [activeBookId, snapshot.novelName, snapshot.totalWordCount])

  const agents = snapshot.agents || []
  const activeAgents = agents.filter((a) => a.state !== 'idle')
  const idleAgents = agents.filter((a) => a.state === 'idle')

  return (
    <div>
      {/* 概览 */}
      <div className="sidebar-section">
        <div className="sidebar-section-header">概览</div>
        <Field label="运行态" value={snapshot.runtimeState === 'running' ? '运行中' : snapshot.runtimeState === 'paused' ? '已暂停' : '空闲'} />
        <Field label="阶段" value={getPhaseLabel(snapshot.phase) || '-'} />
        <Field label="流程" value={FLOW_LABELS[snapshot.flow] || snapshot.flow || '-'} />
        {snapshot.layered ? (
          <>
            <Field label="已完成" value={`${snapshot.completedCount} 章`} />
            {snapshot.outline.length > 0 && snapshot.completedCount <= (snapshot.totalOutlineCount || snapshot.outline.length) && (
              <Field label="已规划" value={`${snapshot.totalOutlineCount || snapshot.outline.length} 章`} />
            )}
          </>
        ) : snapshot.totalChapters > 0 ? (
          <Field label="进度" value={`${snapshot.completedCount} / ${snapshot.totalChapters} 章`} />
        ) : (
          <Field label="已完成" value={`${snapshot.completedCount} 章`} />
        )}
        <Field label="字数" value={formatNumber(snapshot.totalWordCount)} />
      </div>

      {/* 写作目标进度（只统计当前书籍今日相对基线的净新增字数） */}
      {dailyGoal > 0 && snapshot.novelName && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">今日进度</div>
          <div className="flex-row items-center gap-8" style={{ fontSize: 12, marginTop: 4 }}>
            <div className="flex-1" style={{ height: 6, background: 'var(--color-surface-2)', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{
                width: `${Math.min(100, (todayWords / dailyGoal) * 100)}%`, height: '100%',
                background: todayWords >= dailyGoal ? 'var(--color-success)' : 'var(--color-accent)',
                borderRadius: 3, transition: 'width 0.3s',
              }} />
            </div>
            <span className="text-dim mono text-xs flex-shrink-0">
              {formatNumber(todayWords)} / {formatNumber(dailyGoal)}
            </span>
          </div>
        </div>
      )}

      {weeklyGoal > 0 && snapshot.novelName && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">本周进度</div>
          <div className="flex-row items-center gap-8" style={{ fontSize: 12, marginTop: 4 }}>
            <div className="flex-1" style={{ height: 6, background: 'var(--color-surface-2)', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{
                width: `${Math.min(100, (weekWords / weeklyGoal) * 100)}%`, height: '100%',
                background: weekWords >= weeklyGoal ? 'var(--color-success)' : 'var(--color-accent2)',
                borderRadius: 3, transition: 'width 0.3s',
              }} />
            </div>
            <span className="text-dim mono text-xs flex-shrink-0">
              {formatNumber(weekWords)} / {formatNumber(weeklyGoal)}
            </span>
          </div>
        </div>
      )}

      {/* 运行角色 */}
      {activeAgents.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">运行角色</div>
          {activeAgents.slice(0, 4).map((agent) => (
            <div key={agent.name} className="agent-line">
              <div className="agent-line-header">
                <span className="agent-state-icon" style={{ color: agentStateColor(agent.state) }}>
                  {agentStateIcon(agent.state)}
                </span>
                <span className="agent-name" style={{ color: AGENT_COLORS[agent.name] || '#e5b449' }}>
                  {AGENT_DISPLAY[agent.name] || agent.name.toUpperCase()}
                </span>
                <span className="agent-state-badge" style={{ color: agentStateColor(agent.state) }}>
                  {agentStateLabel(agent.state)}
                </span>
              </div>
              {agent.taskKind && (
                <div className="agent-task">
                  {AGENT_TASK_LABELS[agent.taskKind] || agent.taskKind}
                </div>
              )}
            </div>
          ))}
          {idleAgents.length > 0 && (
            <div className="text-dim mono" style={{ fontSize: 11, marginTop: 4 }}>
              待命: {idleAgents.map((a) => AGENT_DISPLAY[a.name] || a.name.toUpperCase()).join(' · ')}
            </div>
          )}
        </div>
      )}

      {/* 返工 */}
      {snapshot.pendingRewrites.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">返工</div>
          <Field label="队列" value={`[${snapshot.pendingRewrites.join(', ')}]`} highlight />
          {snapshot.rewriteReason && (
            <Field label="原因" value={snapshot.rewriteReason} />
          )}
        </div>
      )}

      {/* 干预 */}
      {snapshot.pendingSteer && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">干预</div>
          <Field label="待处理" value={snapshot.pendingSteer} highlight />
        </div>
      )}

      {/* 模型 */}
      {snapshot.provider && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">模型</div>
          <Field label="Provider" value={snapshot.provider} />
          {snapshot.modelName && <Field label="模型" value={snapshot.modelName} />}
        </div>
      )}

      {/* 用量 */}
      {(snapshot.totalInputTokens > 0 || snapshot.totalOutputTokens > 0 || snapshot.totalCostUSD > 0) && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">用量</div>
          <Field label="输入" value={formatTokensCompact(snapshot.totalInputTokens)} />
          <Field label="输出" value={formatTokensCompact(snapshot.totalOutputTokens)} />
          {snapshot.totalCostUSD > 0 && (
            <Field label="费用" value={`$${(snapshot.totalCostUSD).toFixed(2)}`} />
          )}
          {snapshot.totalSavedUSD > 0 && (
            <Field label="节省" value={`$${(snapshot.totalSavedUSD).toFixed(2)}`} />
          )}
        </div>
      )}

      {/* 缓存 */}
      {(snapshot.cacheReadTokens > 0 || snapshot.cacheWriteTokens > 0) && (
        <div className="sidebar-section">
          <div className="sidebar-section-header">缓存</div>
          <Field label="读取" value={formatTokensCompact(snapshot.cacheReadTokens)} />
          <Field label="写入" value={formatTokensCompact(snapshot.cacheWriteTokens)} />
        </div>
      )}

      {/* 上下文 */}
      <div className="sidebar-section">
        <div className="sidebar-section-header">上下文</div>
        <Field label="占用" value={
          snapshot.contextWindow > 0
            ? `${snapshot.contextPercent.toFixed(0)}% · ${formatTokensCompact(snapshot.contextTokens)}/${formatTokensCompact(snapshot.contextWindow)}`
            : snapshot.contextTokens > 0
              ? `${formatTokensCompact(snapshot.contextTokens)} tokens`
              : '-'
        } />
      </div>
    </div>
  )
}
