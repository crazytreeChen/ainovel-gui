import { useState, useEffect, useRef } from 'react'
import BookNavSidebar from '@/components/BookNavSidebar'
import { useBookId } from '@/hooks/useBookId'
import BackButton from '@/components/BackButton'
import SimOverview from '@/components/SimOverview'
import SimSources from '@/components/SimSources'
import SimSynthesis from '@/components/SimSynthesis'
import { showToast } from '@/components/Toast'
import type { SimulationProfile } from '@/types/simulation'

export default function SimulationPage() {
  const id = useBookId()
  const [profile, setProfile] = useState<SimulationProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [tab, setTab] = useState<'overview' | 'sources' | 'synthesis'>('overview')
  const reloadTimerRef = useRef<number | null>(null)
  const loadSeqRef = useRef(0)

  useEffect(() => {
    void loadProfile()
    return () => {
      loadSeqRef.current++
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current)
        reloadTimerRef.current = null
      }
    }
  }, [id])

  async function loadProfile(showLoading = true) {
    if (!id || !window.electronAPI) { setLoading(false); return }
    const seq = ++loadSeqRef.current
    if (showLoading) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await window.electronAPI.getSimulationProfile(id)
      if (seq !== loadSeqRef.current) return
      setProfile(data || null)
    } catch (e: any) {
      if (seq === loadSeqRef.current) setError(e?.message || '加载仿写画像失败')
    } finally {
      if (seq === loadSeqRef.current && showLoading) setLoading(false)
    }
  }

  async function handleRunSimulate() {
    if (!id || !window.electronAPI || running) return
    setRunning(true)
    setError('')
    try {
      const result = await window.electronAPI.runSimulate(id)
      const text = typeof result === 'string' ? result.trim() : ''
      const summary = text ? (text.split(/\r?\n/).find((line) => line.trim()) || text).trim() : ''
      if (summary) {
        showToast(summary.length > 120 ? `${summary.slice(0, 120)}…` : summary, 'info')
      } else {
        showToast('仿写分析已执行，正在刷新画像', 'info')
      }
      void loadProfile(false)
      if (reloadTimerRef.current !== null) window.clearTimeout(reloadTimerRef.current)
      reloadTimerRef.current = window.setTimeout(() => {
        reloadTimerRef.current = null
        void loadProfile(false)
      }, 3000)
    } catch (e: any) {
      const message = e?.message || String(e)
      setError('运行仿写分析失败：' + message)
      showToast('运行仿写分析失败: ' + message, 'error')
    } finally {
      setRunning(false)
    }
  }

  function formatDate(s: string) {
    if (!s) return '-'
    try { return new Date(s).toLocaleString('zh-CN') } catch { return s }
  }

  if (loading) return <div className="text-dim" style={{ padding: 32 }}>加载中...</div>

  return (
    <div style={{ padding: 24, height: '100vh', display: 'flex', gap: 24 }}>
      <BookNavSidebar bookId={id || ''} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexShrink: 0 }}>
          <BackButton to={`/books/${id}/intro`} />
          <h2 className="mono text-accent" style={{ margin: 0, fontSize: 18 }}>仿写画像</h2>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button className="welcome-mode-btn active" onClick={handleRunSimulate} disabled={running}>
              {running ? '运行中...' : '运行 /simulate'}
            </button>
          </div>
        </div>

        {error && (
          <div className="card mb-12 flex-row items-center gap-12" style={{ borderColor: 'var(--color-error)' }}>
            <span className="text-error text-sm flex-1">{error}</span>
            <button className="welcome-mode-btn text-xs" onClick={() => void loadProfile()}>重试</button>
          </div>
        )}

        {!profile ? (
          <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', padding: 60, textAlign: 'center' }}>
            <div className="text-dim" style={{ fontSize: 14, marginBottom: 8 }}>尚未生成仿写画像</div>
            <div className="text-dim" style={{ fontSize: 12 }}>需要先运行内置创作引擎生成数据</div>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 12, flexShrink: 0, padding: '8px 12px', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', fontSize: 11, fontFamily: 'var(--font-mono)' }}>
              <span className="text-dim">{profile.version || 'v1'}</span>
              <span className="text-dim">创建: {formatDate(profile.createdAt)}</span>
              {profile.updatedAt && <span className="text-dim">更新: {formatDate(profile.updatedAt)}</span>}
              <span className="text-dim">语料: {profile.corpus?.sources?.length || 0} 篇</span>
              {profile.corpus?.sourceDir && <span className="text-dim">来源: {profile.corpus.sourceDir}</span>}
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexShrink: 0 }}>
              {([
                ['overview', '概览'],
                ['sources', `语料分析 (${profile.sourceReports?.length || 0})`],
                ['synthesis', '综合画像'],
              ] as const).map(([k, label]) => (
                <button key={k} className={`welcome-mode-btn ${tab === k ? 'active' : ''}`}
                  onClick={() => setTab(k)} style={{ fontSize: 11 }}>{label}</button>
              ))}
            </div>

            <div style={{ flex: 1, overflow: 'auto' }}>
              {tab === 'overview' && <SimOverview profile={profile} />}
              {tab === 'sources' && <SimSources profile={profile} />}
              {tab === 'synthesis' && <SimSynthesis profile={profile} />}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
