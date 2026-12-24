import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import BookNavSidebar from '@/components/BookNavSidebar'
import { useBookId } from '@/hooks/useBookId'
import BackButton from '@/components/BackButton'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import ChapterDiff from '@/components/ChapterDiff'
import { showToast } from '@/components/Toast'
import type { ChapterVersion } from '@/shared/workspace-save'

export default function ChapterPage() {
  const id = useBookId()
  const { num } = useParams<{ num: string }>()
  const chapterNum = Number(num || '1')
  const [chapterList, setChapterList] = useState<{ num: number; title: string }[]>([])
  const [chaptersLoading, setChaptersLoading] = useState(true)
  useEffect(() => {
    let active = true
    if (!id || !window.electronAPI) { setChaptersLoading(false); return }
    setChaptersLoading(true)
    window.electronAPI.getBookChapters(id).then(rows => {
      if (active) setChapterList(rows)
    }).catch(() => {
      if (active) showToast('读取章节目录失败，可使用上一章或下一章导航', 'error')
    })
      .finally(() => { if (active) setChaptersLoading(false) })
    return () => { active = false }
  }, [id])
  if (!id || !window.electronAPI || !Number.isSafeInteger(chapterNum) || chapterNum < 1) {
    return <div className="p-32"><BackButton /> 无法打开该章节</div>
  }
  return <ChapterEditor key={`${id}:${chapterNum}`} id={id} chapterNum={chapterNum}
    chapterList={chapterList} chaptersLoading={chaptersLoading} onSavedTitle={title => {
      setChapterList(prev => prev.map(item => item.num === chapterNum ? { ...item, title } : item))
    }} />
}

function ChapterEditor({ id, chapterNum, chapterList, chaptersLoading, onSavedTitle }: {
  id: string
  chapterNum: number
  chapterList: { num: number; title: string }[]
  chaptersLoading: boolean
  onSavedTitle: (title: string) => void
}) {
  const navigate = useNavigate()
  const [content, setContent] = useState('')
  const [draft, setDraft] = useState('')
  const [plan, setPlan] = useState<any>(null)
  const [chapterTitle, setChapterTitle] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const mounted = useRef(false)
  const [loadError, setLoadError] = useState('')
  const [saveErrors, setSaveErrors] = useState<Partial<Record<ChapterVersion, string>>>({})
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [showDraft, setShowDraft] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    window.electronAPI.getBookChapter(id, chapterNum).then(data => {
      if (!active) return
      setContent(data?.content ?? '')
      setDraft(data?.draft ?? '')
      setPlan(data?.plan ?? null)
      setChapterTitle(data?.title ?? '')
      setSaveErrors(Object.fromEntries((data?.pendingSync ?? []).map(v => [v, '主库已保存，Markdown 文件待同步，请再次保存。'])))
    }).catch(() => {
      if (active) setLoadError('读取章节失败，未启用保存。请重试。')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [id, chapterNum, loadAttempt])

  const handleSave = useCallback(async () => {
    if (!mounted.current || loading || loadError || busy.current) return
    busy.current = true
    setSaving(true)
    const version = showDraft ? 'draft' : 'final'
    setSaveErrors(prev => ({ ...prev, [version]: '' }))
    try {
      const result = await window.electronAPI.saveBookChapter(id, chapterNum, showDraft ? draft : content,
        showDraft ? undefined : chapterTitle, version)
      if (!mounted.current) return
      if (result.status === 'saved') {
        if (!showDraft) onSavedTitle(chapterTitle)
        showToast(`第 ${chapterNum} 章${showDraft ? '草稿' : '终稿'}已保存`, 'success')
      }
      else setSaveErrors(prev => ({ ...prev, [version]: result.message || '章节保存未确认，请重试。' }))
    } catch {
      if (mounted.current) setSaveErrors(prev => ({ ...prev, [version]: '章节保存未确认，编辑内容已保留，请重试。' }))
    } finally {
      busy.current = false
      if (mounted.current) setSaving(false)
    }
  }, [id, chapterNum, loading, loadError, showDraft, draft, content, chapterTitle, onSavedTitle])

  function handleChapterSelect(e: React.ChangeEvent<HTMLSelectElement>) {
    const n = parseInt(e.target.value, 10)
    if (!isNaN(n)) navigate(`/books/${id}/chapters/${n}`)
  }

  async function handleCopyBody() {
    const text = (showDraft ? draft : content).trim()
    if (!text) {
      showToast('暂无正文可复制', 'error')
      return
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.left = '-9999px'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
      }
      showToast(showDraft ? '草稿正文已复制' : '终稿正文已复制', 'success')
    } catch {
      showToast('复制失败，请手动选择复制', 'error')
    }
  }

  // Cmd+S / Ctrl+S 保存（必须在早期 return 之前）
  useLayoutEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSave])

  if (loading) return <div className="text-dim" style={{ padding: 32 }}>加载中...</div>
  if (loadError) return <div className="p-32 flex-row gap-12 items-center" role="alert">
    <BackButton to={`/books/${id}/workspace`} />
    <span className="text-error">{loadError}</span>
    <button className="welcome-mode-btn" onClick={() => setLoadAttempt(n => n + 1)}>重试</button>
  </div>

  const saveError = saveErrors[showDraft ? 'draft' : 'final']
  return (
    <div style={{ padding: 24, height: '100vh', display: 'flex', gap: 24 }}>
      <BookNavSidebar bookId={id || ''} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* 导航 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexShrink: 0, flexWrap: 'wrap' }}>
        <BackButton to={`/books/${id}/intro`} />
        <button className="welcome-mode-btn" onClick={() => navigate(`/books/${id}/chapters/${chapterNum - 1}`)} disabled={chapterNum <= 1}>← 上一章</button>

        {/* 章节选择器 */}
        <select
          value={chapterNum}
          onChange={handleChapterSelect}
          disabled={chaptersLoading}
          style={{
            padding: '6px 10px', background: 'var(--color-bg)', color: 'var(--color-text)',
            border: '1px solid var(--color-border)', borderRadius: 'var(--radius)',
            fontSize: 14, fontWeight: 'bold', fontFamily: 'var(--font-mono)',
            outline: 'none', cursor: 'pointer',
          }}
        >
          {chapterList.map(ch => (
            <option key={ch.num} value={ch.num}>
              第{ch.num}章 {ch.title || ''}
            </option>
          ))}
          {!chapterList.some(ch => ch.num === chapterNum) && <option value={chapterNum}>第{chapterNum}章</option>}
        </select>

        {/* 章节标题编辑 */}
        <input value={chapterTitle} disabled={showDraft || saving} onChange={e => setChapterTitle(e.target.value)}
          placeholder="章节标题"
          className="input-field text-sm"
          style={{ flex: 1, maxWidth: 300, padding: '4px 10px', fontSize: 13, fontWeight: 'bold' }} />

        <button className="welcome-mode-btn" onClick={() => navigate(`/books/${id}/chapters/${chapterNum + 1}`)}>下一章 →</button>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className="welcome-mode-btn active" onClick={handleSave} disabled={saving}>
            {saving ? '保存中...' : showDraft ? '保存草稿' : '保存终稿'}
          </button>
        </div>
      </div>

      {saveError && <div className="card text-error mb-8" role="alert">{saveError}</div>}

      {/* 写作构思面板 */}
      {plan && (
        <div style={{
          background: 'var(--color-surface)', border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius)', padding: 12, marginBottom: 12, flexShrink: 0,
        }}>
          <div className="sidebar-section-header mb-4">写作构思</div>
          <div className="text-dim" style={{ fontSize: 12, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <span><span className="text-muted">目标:</span> {plan.goal || '-'}</span>
            <span><span className="text-muted">冲突:</span> {plan.conflict || '-'}</span>
            <span><span className="text-muted">钩子:</span> {plan.hook || '-'}</span>
            {plan.emotionArc && <span><span className="text-muted">情绪弧:</span> {plan.emotionArc}</span>}
          </div>
        </div>
      )}

      {/* 草稿/终稿切换 */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexShrink: 0, alignItems: 'center' }}>
        <button className={`welcome-mode-btn ${!showDraft && !showPreview ? 'active' : ''}`} onClick={() => { setShowDraft(false); setShowPreview(false); setShowDiff(false) }}>终稿</button>
        <button className={`welcome-mode-btn ${showDraft && !showPreview ? 'active' : ''}`} onClick={() => { setShowDraft(true); setShowPreview(false); setShowDiff(false) }}>草稿</button>
        <button className={`welcome-mode-btn ${showPreview ? 'active' : ''}`} onClick={() => { setShowPreview(!showPreview); setShowDiff(false) }}>预览</button>
        <button className={`welcome-mode-btn ${showDiff ? 'active' : ''}`}
          onClick={() => { setShowDiff(!showDiff); setShowPreview(false) }}
          disabled={!content && !draft}>对比</button>
        <button
          className="welcome-mode-btn"
          onClick={() => void handleCopyBody()}
          disabled={!(showDraft ? draft : content).trim()}
          title="复制当前正文纯文本"
          style={{ marginLeft: 'auto' }}
        >
          复制正文
        </button>
      </div>

      {/* 编辑器 / Markdown 预览 / Diff */}
      {showDiff ? (
        <ChapterDiff oldText={draft} newText={content} />
      ) : showPreview ? (
        <div className="scroll-y" style={{
          flex: 1, width: '100%',
          background: 'var(--color-bg)', color: 'var(--color-text)',
          border: '1px solid var(--color-border)', borderRadius: 'var(--radius)',
          padding: 16, fontSize: 14, lineHeight: 1.8,
        }}>
          {showDraft ? (
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{draft || '*（无草稿内容）*'}</ReactMarkdown>
          ) : (
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{content || '*（无终稿内容）*'}</ReactMarkdown>
          )}
        </div>
      ) : (
        <textarea
          disabled={saving}
          value={showDraft ? draft : content}
          onChange={e => { if (showDraft) setDraft(e.target.value); else setContent(e.target.value) }}
          style={{
            flex: 1, width: '100%', resize: 'none',
            background: 'var(--color-bg)', color: 'var(--color-text)',
            border: '1px solid var(--color-border)', borderRadius: 'var(--radius)',
            padding: 16, fontFamily: 'var(--font-mono)', fontSize: 14, lineHeight: 1.8,
            outline: 'none',
          }}
          placeholder="# 第N章 章节标题

在此输入章节内容..."
        />
      )}
      </div>
    </div>
  )
}
