import { useState, useEffect, useRef } from 'react'
import type { OutlineEntry, ArcOutline, VolumeOutline, StoryCompass } from '@/shared/workspace-save'
import BookNavSidebar from '@/components/BookNavSidebar'
import { useBookId } from '@/hooks/useBookId'
import { useExpandSet } from '@/hooks/useExpandSet'
import BackButton from '@/components/BackButton'
import { showToast } from '@/components/Toast'
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

export default function OutlinePage() {
  const id = useBookId()
  return <OutlineEditor key={id} id={id} />
}

function OutlineEditor({ id }: { id: string }) {
  const [outline, setOutline] = useState<OutlineEntry[]>([])
  const [layered, setLayered] = useState<VolumeOutline[]>([])
  const [compass, setCompass] = useState<StoryCompass | null>(null)
  const [premise, setPremise] = useState('')
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<'flat' | 'layered'>('flat')
  const expand = useExpandSet<number>([0])
  const [editing, setEditing] = useState<{ path: string; value: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [syncPending, setSyncPending] = useState(false)
  const [savedLayered, setSavedLayered] = useState<VolumeOutline[]>([])
  const mounted = useRef(false)

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }))

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const split = (active.id as string).split(':')
    const type = split[0]
    if (type === 'volume') {
      const oldIdx = parseInt(split[1])
      const newIdx = parseInt((over.id as string).split(':')[1])
      if (oldIdx === newIdx) return
      setLayered(prev => {
        const copy = [...prev]
        const [moved] = copy.splice(oldIdx, 1)
        copy.splice(newIdx, 0, moved)
        // 更新 index
        return copy.map((v, i) => ({ ...v, index: i + 1 }))
      })
    } else if (type === 'arc') {
      const vi = parseInt(split[1])
      const oldIdx = parseInt(split[2])
      const newIdx = parseInt((over.id as string).split(':')[2])
      if (oldIdx === newIdx) return
      setLayered(prev => {
        const copy = JSON.parse(JSON.stringify(prev))
        const arcs = [...(copy[vi]?.arcs || [])]
        const [moved] = arcs.splice(oldIdx, 1)
        arcs.splice(newIdx, 0, moved)
        copy[vi].arcs = arcs.map((a: any, i: number) => ({ ...a, index: i + 1 }))
        return copy
      })
    }
  }

  useEffect(() => {
    let active = true
    mounted.current = true
    setLoading(true)
    setLoadError('')
    async function load() {
      try {
        if (!id || !window.electronAPI) throw new Error('作品不可用')
        const data = await window.electronAPI.getBookOutline(id)
        if (!active) return
        if (!data) throw new Error('作品不存在')
        setOutline(data.outline)
        setLayered(data.layeredOutline)
        setSavedLayered(data.layeredOutline)
        setCompass(data.compass)
        setPremise(data.premise)
        setSyncPending(data.syncPending)
        setMode(data.layeredOutline.length ? 'layered' : 'flat')
      } catch {
        if (active) setLoadError('无法读取这本书的大纲')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false; mounted.current = false }
  }, [id, attempt])

  async function handleSave(retrySync = false) {
    if (!id || !window.electronAPI || saving || loading || loadError) return
    setSaving(true)
    try {
      const result = retrySync
        ? await window.electronAPI.retryBookOutlineSync(id)
        : await window.electronAPI.saveBookOutline(id, { outline, layeredOutline: layered, compass, premise })
      if (!mounted.current) return
      if (result.status !== 'failed') {
        setSyncPending(result.status === 'sync-pending')
        if (!retrySync) setSavedLayered(layered)
      }
      if (result.status === 'saved') showToast(retrySync ? '兼容文件已同步' : '大纲已保存', 'success')
      else showToast(result.message, 'error')
    } catch {
      if (mounted.current) showToast('未能确认大纲保存或同步结果，请重试', 'error')
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  function startEdit(path: string, currentValue: string) {
    setEditing({ path, value: currentValue })
  }

  function commitEdit(path: string, newValue: string) {
    setEditing(null)
    if (!newValue.trim()) return
    const relativePath = path.startsWith('layered.') ? path.slice('layered.'.length) : path
    setLayered(prev => {
      const copy = JSON.parse(JSON.stringify(prev))
      setValueAtPath(copy, relativePath, newValue.trim())
      return copy
    })
  }

  function getValueAtPath(obj: any, path: string): string {
    return path.split('.').reduce((o, k) => o?.[k], obj) ?? ''
  }

  function setValueAtPath(obj: any, path: string, val: string) {
    const keys = path.split('.')
    const last = keys.pop()!
    const target = keys.reduce((o, k) => o[k], obj)
    target[last] = val
  }

  if (loading) return <div className="text-dim p-32">加载中...</div>

  function SortableVolume({ vol, vi }: { vol: VolumeOutline; vi: number }) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: `volume:${vi}` })
    const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1, zIndex: isDragging ? 10 : 1 }
    return (
      <div ref={setNodeRef} style={style} className="mb-8">
        <div className="cursor-clickable flex-row items-center gap-8 card"
          onClick={() => expand.toggle(vi)} {...attributes} {...listeners}>
          <span className="text-dim" style={{ cursor: 'grab' }}>⠿</span>
          <span className="text-dim">{expand.isExpanded(vi) ? '▼' : '▶'}</span>
          {editing?.path === `layered.${vi}.title` ? (
            <input className="input-field text-sm" style={{ width: 200, padding: '2px 6px' }}
              value={editing.value} autoFocus
              onChange={e => setEditing({ ...editing, value: e.target.value })}
              onBlur={() => commitEdit(`layered.${vi}.title`, editing.value)}
              onKeyDown={e => { if (e.key === 'Enter') commitEdit(`layered.${vi}.title`, editing.value); if (e.key === 'Escape') setEditing(null) }}
              onClick={e => e.stopPropagation()} />
          ) : (
            <span className="text-accent mono fw-bold cursor-clickable"
              onDoubleClick={e => { e.stopPropagation(); startEdit(`layered.${vi}.title`, vol.title) }}>
              第{vol.index}卷: {vol.title}
            </span>
          )}
          <span className="text-dim text-xs">{vol.theme}</span>
          <span className="text-dim text-xs ml-auto">{vol.arcs.length} 弧</span>
        </div>
        {expand.isExpanded(vi) && (
          <div style={{ marginLeft: 28, marginTop: 4 }}>
            <SortableContext items={vol.arcs.map((_, ai) => `arc:${vi}:${ai}`)} strategy={verticalListSortingStrategy}>
              {vol.arcs.map((arc, ai) => (
                <SortableArc key={`${vi}-${ai}`} vol={vol} arc={arc} vi={vi} ai={ai} />
              ))}
            </SortableContext>
          </div>
        )}
      </div>
    )
  }

  function SortableArc({ vol, arc, vi, ai }: { vol: VolumeOutline; arc: ArcOutline; vi: number; ai: number }) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: `arc:${vi}:${ai}` })
    const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }
    return (
      <div ref={setNodeRef} style={{ ...style, padding: '6px 8px', borderLeft: '2px solid var(--color-accent2)', marginLeft: 8, marginBottom: 8 }} {...attributes} {...listeners}>
        <div className="flex-row items-center gap-8">
          <span className="text-dim" style={{ cursor: 'grab', fontSize: 11 }}>⠿</span>
          {editing?.path === `layered.${vi}.arcs.${ai}.title` ? (
            <input className="input-field text-sm" style={{ width: 200, padding: '2px 6px' }}
              value={editing.value} autoFocus
              onChange={e => setEditing({ ...editing, value: e.target.value })}
              onBlur={() => commitEdit(`layered.${vi}.arcs.${ai}.title`, editing.value)}
              onKeyDown={e => { if (e.key === 'Enter') commitEdit(`layered.${vi}.arcs.${ai}.title`, editing.value); if (e.key === 'Escape') setEditing(null) }} />
          ) : (
            <span className="text-accent2 mono text-sm fw-bold cursor-clickable"
              onDoubleClick={() => startEdit(`layered.${vi}.arcs.${ai}.title`, arc.title)}>
              弧{arc.index}: {arc.title}
            </span>
          )}
          {arc.estimatedChapters ? (
            <span className="text-dim text-xs">[骨架弧, 预计{arc.estimatedChapters}章]</span>
          ) : (
            <span className="text-dim text-xs">{arc.chapters?.length || 0}章</span>
          )}
        </div>
        {arc.goal && <div className="text-dim text-xs mt-4">目标: {arc.goal}</div>}
        {arc.chapters?.map((ch) => (
          <div key={ch.chapter} className="text-dim text-sm" style={{ marginLeft: 16, marginTop: 2 }}>
            · {ch.title}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="p-24 flex-col" style={{ height: '100vh' }}>
      <div className="flex-row gap-24 flex-1 overflow-hidden">
        <BookNavSidebar bookId={id || ''} />
        <div className="flex-1 flex-col overflow-hidden">

          <div className="flex-row items-center gap-12 mb-16 flex-shrink-0">
            <BackButton to={`/books/${id}/workspace?mode=writing`} />
            <h2 className="mono text-accent m-0 text-lg">大纲管理</h2>
            <div className="ml-auto flex-row gap-8">
              <button className={`welcome-mode-btn ${mode === 'flat' ? 'active' : ''}`} onClick={() => setMode('flat')}>扁平</button>
              <button className={`welcome-mode-btn ${mode === 'layered' ? 'active' : ''}`} onClick={() => setMode('layered')}>分层</button>
              <button className="welcome-mode-btn active text-xs" onClick={() => void handleSave()} disabled={saving || !!loadError || savedLayered === layered}>
                {saving ? '保存中...' : '保存大纲'}
              </button>
            </div>
          </div>

          {premise && (
            <div className="card mb-16 flex-shrink-0">
              <div className="sidebar-section-header">前提</div>
              <div className="text-dim text-sm" style={{ lineHeight: 1.6, maxHeight: 60, overflow: 'hidden' }}>{premise}</div>
            </div>
          )}

          {loadError && (
            <div className="card mb-12 flex-row items-center gap-12 flex-shrink-0" style={{ borderColor: 'var(--color-error)' }}>
              <span className="text-error text-sm flex-1">加载失败：{loadError}</span>
              <button className="welcome-mode-btn text-xs" onClick={() => setAttempt(n => n + 1)}>重试</button>
            </div>
          )}

          {syncPending && <div className="card mb-12 flex-row items-center gap-12" role="status">
            <span className="flex-1">大纲已保存到主库，兼容文件待同步。</span>
            <button className="welcome-mode-btn" disabled={saving} onClick={() => void handleSave(true)}>重试同步</button>
          </div>}

          <div className="flex-1 scroll-y">
            {mode === 'flat' && (
              <div className="mono text-sm">
                {outline.map((entry) => (
                  <div key={entry.chapter} className="flex-row items-center gap-8 border-bottom" style={{ padding: '4px 0' }}>
                    <span className="text-dim" style={{ minWidth: 24 }}>{entry.chapter}</span>
                    <span className="flex-1">{entry.title}</span>
                    {entry.coreEvent && <span className="text-dim text-xs flex-1 truncate">{entry.coreEvent}</span>}
                  </div>
                ))}
                {outline.length === 0 && <div className="text-dim text-center mt-40">暂未规划大纲</div>}
              </div>
            )}

            {mode === 'layered' && (
              layered.length === 0 ? (
                <div className="text-dim text-center mt-40">暂未设置分层大纲</div>
              ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={layered.map((_, vi) => `volume:${vi}`)} strategy={verticalListSortingStrategy}>
                  {layered.map((vol, vi) => (
                    <SortableVolume key={vol.index} vol={vol} vi={vi} />
                  ))}
                </SortableContext>
              </DndContext>
              )
            )}
          </div>

          {compass && (
            <div className="card mt-16 flex-shrink-0">
              <div className="sidebar-section-header">指南针</div>
              <div className="text-dim text-sm">
                <div>终局: {compass.endingDirection}</div>
                {compass.openThreads?.length > 0 && <div>活跃长线: {compass.openThreads.join(' / ')}</div>}
                {compass.estimatedScale && <div>规模: {compass.estimatedScale}</div>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
