import { useState, useEffect, useRef } from 'react'
import BookNavSidebar from '@/components/BookNavSidebar'
import { useBookId } from '@/hooks/useBookId'
import { useExpandSet } from '@/hooks/useExpandSet'
import TabBar from '@/components/TabBar'
import BackButton from '@/components/BackButton'

interface SummaryEntry {
  id?: number; type: string; refKey: string
  summary: string; characters: string[]; keyEvents: string[]
}

function formatSummaryLabel(tab: SummaryEntry['type'], refKey: string, index: number) {
  if (tab === 'chapter') return refKey ? `第${refKey}章` : `章节 ${index + 1}`
  if (tab === 'arc') {
    const match = refKey.match(/^arc-v(\d+)a(\d+)$/)
    if (match) return `第${Number(match[1])}卷 · 第${Number(match[2])}弧`
    return refKey || `弧 ${index + 1}`
  }
  const match = refKey.match(/^vol-v(\d+)$/)
  if (match) return `第${Number(match[1])}卷`
  return refKey || `卷 ${index + 1}`
}

export default function SummaryPage() {
  const id = useBookId()
  const [summaries, setSummaries] = useState<SummaryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'chapter' | 'arc' | 'volume'>('chapter')
  const expand = useExpandSet<string>()
  const loadSeqRef = useRef(0)

  useEffect(() => {
    void loadData()
    return () => { loadSeqRef.current++ }
  }, [id])

  async function loadData() {
    if (!id || !window.electronAPI) { setLoading(false); return }
    const seq = ++loadSeqRef.current
    setLoading(true)
    setError('')
    try {
      const data = await window.electronAPI.getBookSummaries(id)
      if (seq !== loadSeqRef.current) return
      setSummaries(Array.isArray(data) ? data : [])
    } catch (e: any) {
      if (seq === loadSeqRef.current) setError(e?.message || '加载摘要失败')
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }

  const grouped = summaries.reduce<Record<string, SummaryEntry[]>>((acc, s) => {
    const key = s.type || 'chapter'
    if (!acc[key]) acc[key] = []
    acc[key].push(s)
    return acc
  }, {})

  const currentList = grouped[tab] || []

  if (loading) return <div className="text-dim p-32">加载中...</div>

  return (
    <div className="flex-row p-24" style={{ height: '100vh', gap: 24 }}>
      <BookNavSidebar bookId={id || ''} />
      <div className="flex-1 flex-col overflow-hidden">
        <div className="flex-row items-center gap-12 mb-16 flex-shrink-0">
          <BackButton to={`/books/${id}/intro`} />
          <h2 className="mono text-accent m-0 text-lg">摘要管理</h2>
          <span className="text-dim text-sm">{summaries.length} 条</span>
        </div>

        <TabBar
          className="flex-row gap-8 mb-12 flex-shrink-0"
          tabs={[
            ['chapter', `章节摘要 (${(grouped['chapter'] || []).length})`],
            ['arc', `弧摘要 (${(grouped['arc'] || []).length})`],
            ['volume', `卷摘要 (${(grouped['volume'] || []).length})`],
          ] as const}
          active={tab}
          onSelect={(k) => setTab(k as typeof tab)}
        />

        {error && (
          <div className="card mb-12 flex-row items-center gap-12" style={{ borderColor: 'var(--color-error)' }}>
            <span className="text-error text-sm flex-1">加载失败：{error}</span>
            <button className="welcome-mode-btn text-xs" onClick={() => void loadData()}>重试</button>
          </div>
        )}

        <div className="flex-1 scroll-y">
          {currentList.length === 0 ? (
            <div className="text-dim text-center mt-60">
              <div style={{ fontSize: 32, marginBottom: 8, opacity: 0.3 }}>📝</div>
              <div style={{ fontSize: 14 }}>暂无{tab === 'chapter' ? '章节' : tab === 'arc' ? '弧' : '卷'}摘要</div>
            </div>
          ) : (
            currentList.map((entry, entryIndex) => {
              const refKey = String(entry.refKey ?? '')
              const key = refKey || String(entryIndex)
              const isOpen = expand.isExpanded(key)
              const label = formatSummaryLabel(tab, refKey, entryIndex)
              return (
                <div key={key} className="mb-8">
                  <div className="cursor-clickable flex-row items-center gap-8 card"
                    onClick={() => expand.toggle(key)}>
                    <span className="text-dim">{isOpen ? '▼' : '▶'}</span>
                    <span className="text-accent mono" style={{ fontWeight: 'bold', fontSize: 13 }}>{label}</span>
                    {entry.characters?.length > 0 && (
                      <span className="text-dim text-xs ml-8">{entry.characters.join(' · ')}</span>
                    )}
                  </div>
                  {isOpen && (
                    <div className="card-sm" style={{ margin: '0 4px', borderLeft: '2px solid var(--color-accent2)' }}>
                      <div className="text-dim text-sm" style={{ lineHeight: 1.7, marginBottom: 10 }}>
                        {entry.summary || '无摘要内容'}
                      </div>
                      {entry.keyEvents?.length > 0 && (
                        <div>
                          <div className="sidebar-section-header text-xs mb-8">关键事件 ({entry.keyEvents.length})</div>
                          <div className="flex-col gap-3">
                            {entry.keyEvents.map((ev, ei) => (
                              <div key={ei} className="text-sm card-sm flex-row" style={{ gap: 6, alignItems: 'flex-start' }}>
                                <span className="text-accent2" style={{ fontWeight: 'bold', flexShrink: 0 }}>#{ei + 1}</span>
                                <span className="text-dim">{ev}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
