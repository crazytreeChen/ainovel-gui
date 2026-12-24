import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import BookNavSidebar from '@/components/BookNavSidebar'
import { useBookId } from '@/hooks/useBookId'
import BackButton from '@/components/BackButton'
import type { TimelineEventItem, ForeshadowItem, StateChangeItem, RelationshipItem } from '@/shared/ipc'

const FS_COLORS: Record<string, string> = { planted: 'var(--color-accent)', advanced: 'var(--color-tool)', resolved: 'var(--color-success)' }
const FS_LABELS: Record<string, string> = { planted: '已埋设', advanced: '推进中', resolved: '已回收' }

export default function TimelinePage() {
  const id = useBookId()
  const navigate = useNavigate()
  const [events, setEvents] = useState<TimelineEventItem[]>([])
  const [foreshadows, setForeshadows] = useState<ForeshadowItem[]>([])
  const [relations, setRelations] = useState<RelationshipItem[]>([])
  const [stateChanges, setStateChanges] = useState<StateChangeItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'timeline' | 'foreshadow' | 'relations'>('timeline')
  const loadSeqRef = useRef(0)

  useEffect(() => {
    void loadData()
    const timer = setInterval(() => {
      if (!document.hidden) void loadData(false)
    }, 10000)
    const onVisible = () => { if (!document.hidden) void loadData(false) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      loadSeqRef.current++
    }
  }, [id])

  async function loadData(showLoading = true) {
    if (!id || !window.electronAPI) { if (showLoading) setLoading(false); return }
    const seq = ++loadSeqRef.current
    if (showLoading) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await window.electronAPI.getBookTimeline(id)
      if (seq !== loadSeqRef.current) return
      if (data) {
        setEvents(data.timeline || [])
        setForeshadows(data.foreshadow || [])
        setRelations(data.relationships || [])
        setStateChanges(data.stateChanges || [])
        setError('')
      }
    } catch (e: any) {
      if (seq === loadSeqRef.current) setError(e?.message || '加载时间线失败')
    } finally {
      if (seq === loadSeqRef.current && showLoading) setLoading(false)
    }
  }

  return (
    <div className="flex-row p-24" style={{ height: '100vh', gap: 24 }}>
      <BookNavSidebar bookId={id || ''} />
      <div className="flex-1 flex-col overflow-hidden">
        <div className="flex-row items-center gap-12 mb-16 flex-shrink-0">
          <BackButton to={`/books/${id}/intro`} />
          <h2 className="mono text-accent m-0 text-lg">时间线管理</h2>
          <div className="ml-auto flex-row" style={{ gap: 6 }}>
            {([
              ['timeline', '事件时间线'],
              ['foreshadow', `伏笔台账 (${foreshadows.length})`],
              ['relations', `关系记录 (${relations.length})`],
            ] as const).map(([k, label]) => (
              <button key={k} className={`welcome-mode-btn text-xs ${tab === k ? 'active' : ''}`}
                onClick={() => setTab(k)}>{label}</button>
            ))}
          </div>
        </div>

        {error && (
          <div className="card mb-12 flex-row items-center gap-12" style={{ borderColor: 'var(--color-error)' }}>
            <span className="text-error text-sm flex-1">加载失败：{error}</span>
            <button className="welcome-mode-btn text-xs" onClick={() => void loadData()}>重试</button>
          </div>
        )}

        {loading ? <div className="text-dim">加载中...</div> : (
          <div className="flex-1 scroll-y mono text-sm" style={{ lineHeight: 1.8 }}>
            {tab === 'timeline' && (
              <div>
                {events.some(event => event.planned) && (
                  <div className="text-dim text-xs mb-8">
                    当前显示大纲规划事件；章节提交后会切换为正式时间线。
                  </div>
                )}
                {events.map((ev) => (
                  <div key={`ev-${ev.chapter}-${ev.event}`} className="flex-row gap-12 border-bottom" style={{ padding: '4px 0' }}>
                    <span className="text-accent" style={{ minWidth: 40, fontWeight: 'bold' }}>#{ev.chapter}</span>
                    <span className="text-dim" style={{ minWidth: 70 }}>{ev.planned ? '待发生' : (ev.time || '-')}</span>
                    {ev.planned && <span className="tag-sm text-accent2">规划</span>}
                    <span className="flex-1">{ev.event}</span>
                    {ev.characters?.length > 0 && <span className="text-accent2 text-xs">{ev.characters.join(', ')}</span>}
                  </div>
                ))}
                {events.length === 0 && <div className="text-dim text-center mt-40">暂无时间线事件</div>}
              </div>
            )}

            {tab === 'foreshadow' && (
              <div>
                <div className="flex-row gap-12 mb-8 flex-wrap">
                  {(['planted', 'advanced', 'resolved'] as const).map(s => (
                    <span key={s} style={{ fontSize: 11, color: FS_COLORS[s] }}>
                      ● {FS_LABELS[s]}: {foreshadows.filter(f => f.status === s).length}
                    </span>
                  ))}
                </div>
                {foreshadows.map((f) => (
                  <div key={f.id} className="flex-row gap-8 border-bottom items-center" style={{ padding: '4px 0' }}>
                    <span style={{ color: FS_COLORS[f.status], fontSize: 10 }}>●</span>
                    <span className="text-accent" style={{ minWidth: 40, fontWeight: 'bold' }}>#{f.plantedAt}</span>
                    <span className="flex-1">{f.description}</span>
                    <span className="text-dim text-xs">[{FS_LABELS[f.status]}]</span>
                    {f.resolvedAt && <span className="text-success text-xs">→ #{f.resolvedAt}</span>}
                  </div>
                ))}
                {foreshadows.length === 0 && <div className="text-dim text-center mt-40">暂无伏笔</div>}
              </div>
            )}

            {tab === 'relations' && (
              <div>
                {id && (
                  <div className="flex-row justify-end mb-8">
                    <button className="welcome-mode-btn text-xs" onClick={() => navigate(`/books/${id}/characters?tab=relations`)}>
                      在关系图谱中查看 →
                    </button>
                  </div>
                )}
                {relations.map((r, index) => (
                  <div key={`rel-${r.characterA}-${r.characterB}-${r.chapter}-${index}`} className="border-bottom" style={{ padding: '4px 0' }}>
                    <span className="text-accent fw-bold">{r.characterA}</span>
                    <span className="text-dim"> —[{r.relation}]— </span>
                    <span className="text-accent2 fw-bold">{r.characterB}</span>
                    <span className="text-dim text-xs ml-8">#{r.chapter}</span>
                  </div>
                ))}
                {relations.length === 0 && <div className="text-dim text-center mt-40">暂无关系记录</div>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
