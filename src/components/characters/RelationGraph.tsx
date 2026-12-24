import { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import type { Character, CastEntry, Relation } from '@/types/characters'

interface RelationGraphProps {
  relations: Relation[]
  chars: Character[]
  cast: CastEntry[]
}

interface RelationCategory {
  key: string
  label: string
  color: string
  pattern: RegExp
}

const RELATION_CATEGORIES: RelationCategory[] = [
  { key: 'romance', label: '情感', color: '#e07060', pattern: /情感|夫妻|恋人|爱人|情侣|伴侣|配偶|暗恋|单恋|爱慕|恋|婚|女友|男友/ },
  { key: 'mentor', label: '师承', color: '#e5b449', pattern: /师承|师|徒|导师|门生|传承|教导/ },
  { key: 'family', label: '亲属', color: '#7ec488', pattern: /亲属|父|母|兄|弟|姐|妹|子|女|亲族|家族|血缘/ },
  { key: 'hostile', label: '敌对', color: '#a890d8', pattern: /敌对|敌|仇|恨|对立|冲突|背叛|宿敌|戒备|警惕|防备|猜忌|较量|竞争/ },
  { key: 'power', label: '从属', color: '#5fb8a3', pattern: /从属|主仆|君臣|上下|隶属|依附|统属|上司|下属/ },
  { key: 'ally', label: '合作', color: '#7ec5d8', pattern: /合作|友|盟|同伴|战友|搭档|同僚|伙伴|队友/ },
]

const OTHER_CATEGORY: RelationCategory = {
  key: 'other',
  label: '其他',
  color: '#8a8175',
  pattern: /^$/,
}

function classifyRelation(relation: string): RelationCategory {
  const text = relation.trim()
  if (!text) return OTHER_CATEGORY
  return RELATION_CATEGORIES.find(category => category.pattern.test(text)) || OTHER_CATEGORY
}

interface GraphEdge {
  key: string
  a: string
  b: string
  relation: string
  chapter: number
  color: string
  categoryKey: string
}

interface GraphData {
  edges: GraphEdge[]
  names: string[]
  counts: Map<string, number>
}

interface NodePosition {
  x: number
  y: number
  vx: number
  vy: number
  c: number
}

function buildGraph(relations: Relation[], chars: Character[], cast: CastEntry[]): GraphData {
  const aliasToCanonical = new Map<string, string>()
  const register = (name: string, aliases: string[] = []) => {
    const canonical = name.trim()
    if (!canonical) return
    aliasToCanonical.set(canonical, canonical)
    for (const alias of aliases) {
      const trimmed = alias.trim()
      if (trimmed && !aliasToCanonical.has(trimmed)) aliasToCanonical.set(trimmed, canonical)
    }
  }
  chars.forEach(character => register(character.name, character.aliases))
  cast.forEach(entry => register(entry.name, entry.aliases))

  const resolveName = (raw: string) => {
    const trimmed = (raw || '').trim()
    return aliasToCanonical.get(trimmed) || trimmed
  }

  // 同一对角色的多次关系变化只保留最新记录，避免重叠连线
  const edgeByPair = new Map<string, GraphEdge>()
  for (const relation of relations) {
    const a = resolveName(relation.characterA)
    const b = resolveName(relation.characterB)
    if (!a || !b || a === b) continue
    const chapter = Number(relation.chapter) || 0
    const pairKey = a < b ? `${a}\u0001${b}` : `${b}\u0001${a}`
    const previous = edgeByPair.get(pairKey)
    if (previous && previous.chapter > chapter) continue
    const description = (relation.relation || '').trim()
    const category = classifyRelation(description)
    edgeByPair.set(pairKey, {
      key: pairKey,
      a,
      b,
      relation: description,
      chapter,
      color: category.color,
      categoryKey: category.key,
    })
  }

  const edges = [...edgeByPair.values()]
  const counts = new Map<string, number>()
  for (const edge of edges) {
    counts.set(edge.a, (counts.get(edge.a) || 0) + 1)
    counts.set(edge.b, (counts.get(edge.b) || 0) + 1)
  }
  const names = [...counts.keys()].sort((a, b) => {
    const diff = (counts.get(b) || 0) - (counts.get(a) || 0)
    return diff !== 0 ? diff : a.localeCompare(b, 'zh-CN')
  })
  return { edges, names, counts }
}

function simulateLayout(names: string[], edges: GraphEdge[], counts: Map<string, number>, width: number, height: number) {
  const cx = width / 2
  const cy = height / 2
  const radiusX = Math.max(80, Math.min(260, width * 0.32))
  const radiusY = Math.max(60, Math.min(190, height * 0.32))
  const nodes: Record<string, NodePosition> = {}
  names.forEach((name, index) => {
    const angle = (index / names.length) * Math.PI * 2 - Math.PI / 2
    nodes[name] = {
      x: cx + radiusX * Math.cos(angle),
      y: cy + radiusY * Math.sin(angle),
      vx: 0,
      vy: 0,
      c: counts.get(name) || 0,
    }
  })

  const values = Object.values(nodes)
  for (let iter = 0; iter < 120; iter++) {
    for (let i = 0; i < values.length; i++) {
      for (let j = i + 1; j < values.length; j++) {
        const dx = values[j].x - values[i].x
        const dy = values[j].y - values[i].y
        const dist = Math.sqrt(dx * dx + dy * dy) || 1
        const force = 4000 / (dist * dist)
        values[i].vx -= (force * dx) / dist
        values[i].vy -= (force * dy) / dist
        values[j].vx += (force * dx) / dist
        values[j].vy += (force * dy) / dist
      }
    }
    for (const edge of edges) {
      const a = nodes[edge.a]
      const b = nodes[edge.b]
      if (!a || !b) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 1
      const force = dist * 0.01
      a.vx += (force * dx) / dist
      a.vy += (force * dy) / dist
      b.vx -= (force * dx) / dist
      b.vy -= (force * dy) / dist
    }
    for (const node of values) {
      node.vx += (cx - node.x) * 0.001
      node.vy += (cy - node.y) * 0.001
      node.x += node.vx
      node.y += node.vy
      node.vx *= 0.85
      node.vy *= 0.85
    }
  }
  return nodes
}

export default function RelationGraph({ relations, chars, cast }: RelationGraphProps) {
  const graph = useMemo(() => buildGraph(relations, chars, cast), [relations, chars, cast])
  const hasGraph = graph.names.length >= 2

  const [scale, setScale] = useState(1)
  const containerRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 500 })
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [focusName, setFocusName] = useState<string | null>(null)
  const [hopDepth, setHopDepth] = useState(0)
  const [dragNode, setDragNode] = useState<string | null>(null)
  const dragRef = useRef<{ name: string; ox: number; oy: number } | null>(null)
  const [, setTick] = useState(0)
  const nodesRef = useRef<Record<string, NodePosition>>({})

  const effectiveFocus = focusName && graph.names.includes(focusName) ? focusName : null
  const selectedEdge = useMemo(
    () => graph.edges.find(edge => edge.key === selectedKey) || null,
    [graph.edges, selectedKey],
  )

  useEffect(() => {
    if (!hasGraph) return
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect
        setSize({ w: Math.max(320, Math.round(width)), h: Math.max(300, Math.round(height)) })
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasGraph])

  // 关系或角色数据变化、容器尺寸变化时重新布局，避免沿用过期节点坐标
  useEffect(() => {
    if (!hasGraph) {
      nodesRef.current = {}
      return
    }
    nodesRef.current = simulateLayout(graph.names, graph.edges, graph.counts, size.w, size.h)
    setTick(t => t + 1)
  }, [graph, hasGraph, size.w, size.h])

  const handleMouseDown = useCallback((name: string, event: React.MouseEvent) => {
    if (event.button !== 0) return
    event.stopPropagation()
    const node = nodesRef.current[name]
    if (!node) return
    dragRef.current = { name, ox: event.clientX - node.x, oy: event.clientY - node.y }
    setDragNode(name)
  }, [])

  const handleMouseMove = useCallback((event: React.MouseEvent) => {
    if (!dragRef.current) return
    const node = nodesRef.current[dragRef.current.name]
    if (!node) return
    node.x = event.clientX - dragRef.current.ox
    node.y = event.clientY - dragRef.current.oy
    const values = Object.values(nodesRef.current)
    for (let iter = 0; iter < 3; iter++) {
      for (let i = 0; i < values.length; i++) {
        for (let j = i + 1; j < values.length; j++) {
          const dx = values[j].x - values[i].x
          const dy = values[j].y - values[i].y
          const dist = Math.sqrt(dx * dx + dy * dy) || 1
          const force = 5000 / (dist * dist)
          values[i].vx -= (force * dx) / dist
          values[i].vy -= (force * dy) / dist
          values[j].vx += (force * dx) / dist
          values[j].vy += (force * dy) / dist
        }
      }
      for (const edge of graph.edges) {
        const a = nodesRef.current[edge.a]
        const b = nodesRef.current[edge.b]
        if (!a || !b) continue
        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.sqrt(dx * dx + dy * dy) || 1
        const force = dist * 0.012
        a.vx += (force * dx) / dist
        a.vy += (force * dy) / dist
        b.vx -= (force * dx) / dist
        b.vy -= (force * dy) / dist
      }
      for (const item of values) {
        item.x += item.vx
        item.y += item.vy
        item.vx *= 0.85
        item.vy *= 0.85
      }
    }
    setTick(t => t + 1)
  }, [graph.edges])

  const handleMouseUp = useCallback(() => {
    dragRef.current = null
    setDragNode(null)
  }, [])

  if (!hasGraph) {
    return (
      <div className="text-dim text-center p-32">
        {relations.length === 0 ? '暂无关系记录' : '关联的角色太少，无法生成关系图'}
      </div>
    )
  }

  const visibleSet = new Set<string>()
  if (effectiveFocus && hopDepth > 0) {
    visibleSet.add(effectiveFocus)
    let current = new Set([effectiveFocus])
    for (let hop = 0; hop < hopDepth; hop++) {
      const next = new Set<string>()
      for (const edge of graph.edges) {
        if (current.has(edge.a) && !visibleSet.has(edge.b)) next.add(edge.b)
        if (current.has(edge.b) && !visibleSet.has(edge.a)) next.add(edge.a)
      }
      for (const name of next) visibleSet.add(name)
      current = next
    }
  }

  const maxConnection = Math.max(...graph.names.map(name => graph.counts.get(name) || 0), 1)
  const nodes = graph.names
    .map(name => ({ name, ...(nodesRef.current[name] || { x: 0, y: 0, vx: 0, vy: 0, c: graph.counts.get(name) || 0 }) }))
  const nodeMap = new Map(nodes.map(node => [node.name, node]))

  const legend = [...RELATION_CATEGORIES, OTHER_CATEGORY].map(category => ({
    ...category,
    count: graph.edges.filter(edge => edge.categoryKey === category.key).length,
  })).filter(category => category.count > 0)

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="flex-row items-center justify-center gap-6 mb-8 flex-shrink-0 flex-wrap">
        <button className="welcome-mode-btn" style={{ fontSize: 11, padding: '2px 10px' }} onClick={() => setScale(s => Math.min(3, s + 0.3))}>🔍+</button>
        <button className="welcome-mode-btn" style={{ fontSize: 11, padding: '2px 10px' }} onClick={() => setScale(1)}>{Math.round(scale * 100)}%</button>
        <button className="welcome-mode-btn" style={{ fontSize: 11, padding: '2px 10px' }} onClick={() => setScale(s => Math.max(0.3, s - 0.3))}>🔍−</button>
        <span className="text-dim text-xs" style={{ margin: '0 4px' }}>|</span>
        <button className={`welcome-mode-btn btn-sm ${hopDepth === 0 ? 'active' : ''}`} onClick={() => { setHopDepth(0); setFocusName(null) }}>全部</button>
        <button className={`welcome-mode-btn btn-sm ${hopDepth === 1 ? 'active' : ''}`} onClick={() => setHopDepth(1)} disabled={!effectiveFocus}>一链</button>
        <button className={`welcome-mode-btn btn-sm ${hopDepth === 2 ? 'active' : ''}`} onClick={() => setHopDepth(2)} disabled={!effectiveFocus}>二链</button>
        {effectiveFocus && (
          <button className="welcome-mode-btn btn-sm" style={{ color: 'var(--color-error)' }}
            onClick={() => { setFocusName(null); setHopDepth(0) }}>
            取消聚焦 ✕
          </button>
        )}
      </div>

      <div ref={containerRef} className="flex-1 scroll-y" style={{ position: 'relative' }}
        onMouseMove={handleMouseMove} onMouseUp={handleMouseUp} onMouseLeave={handleMouseUp}>
        <svg width={size.w} height={size.h} style={{ background: 'var(--color-surface)', borderRadius: 'var(--radius)', display: 'block', minHeight: 400 }}>
          {[...graph.edges].sort((a, b) => {
            const aVis = effectiveFocus ? (visibleSet.has(a.a) && visibleSet.has(a.b)) : true
            const bVis = effectiveFocus ? (visibleSet.has(b.a) && visibleSet.has(b.b)) : true
            return aVis === bVis ? 0 : aVis ? -1 : 1
          }).map(edge => {
            const aNode = nodeMap.get(edge.a)
            const bNode = nodeMap.get(edge.b)
            if (!aNode || !bNode) return null
            const visible = !effectiveFocus || (visibleSet.has(edge.a) && visibleSet.has(edge.b))
            const highlighted = selectedEdge?.key === edge.key
            return (
              <line
                key={edge.key}
                x1={aNode.x} y1={aNode.y} x2={bNode.x} y2={bNode.y}
                stroke={visible ? edge.color : 'var(--color-border)'}
                strokeWidth={highlighted ? 3 : visible ? 1.5 : 0.5}
                strokeOpacity={visible ? (highlighted ? 0.9 : 0.55) : 0.15}
                style={{ cursor: visible ? 'pointer' : 'default', transition: 'stroke-width 0.15s' }}
                onClick={() => visible && setSelectedKey(highlighted ? null : edge.key)}
              >
                <title>{edge.a} — [{edge.relation || '未描述'}] — {edge.b}</title>
              </line>
            )
          })}
          {nodes.map(node => {
            const isFocused = effectiveFocus === node.name
            const visible = !effectiveFocus || visibleSet.has(node.name)
            const radius = 12 + 16 * (node.c / maxConnection)
            return (
              <g
                key={node.name}
                style={{ cursor: dragNode === node.name ? 'grabbing' : 'pointer' }}
                onMouseDown={event => handleMouseDown(node.name, event)}
                onDoubleClick={() => {
                  if (effectiveFocus === node.name) {
                    setFocusName(null)
                    setHopDepth(0)
                  } else {
                    setFocusName(node.name)
                    if (hopDepth === 0) setHopDepth(1)
                  }
                }}
              >
                <title>{node.name}</title>
                <circle
                  cx={node.x} cy={node.y} r={radius}
                  fill={isFocused ? 'var(--color-accent)' : 'var(--color-bg)'}
                  stroke={isFocused ? 'var(--color-accent)' : visible ? 'var(--color-accent2)' : 'var(--color-border)'}
                  strokeWidth={isFocused ? 3 : 2} opacity={visible ? 0.95 : 0.2}
                />
                <text
                  x={node.x} y={node.y + 1} textAnchor="middle" dominantBaseline="central"
                  fill={isFocused ? '#1c1c1c' : visible ? 'var(--color-text)' : 'var(--color-dim)'}
                  fontSize={Math.min(radius * 0.75, 13)} fontFamily="var(--font-mono)" fontWeight="bold"
                  opacity={visible ? 1 : 0.3}
                >
                  {node.name.length <= 4 ? node.name : `${node.name.slice(0, 4)}…`}
                </text>
              </g>
            )
          })}
        </svg>

        {selectedEdge && (
          <div className="card text-sm" style={{ position: 'absolute', top: 8, right: 8, maxWidth: 280, boxShadow: '0 4px 12px rgba(0,0,0,0.3)' }}>
            <div className="flex-row justify-between mb-8">
              <span style={{ fontWeight: 'bold', color: 'var(--color-accent)' }}>关系详情</span>
              <button onClick={() => setSelectedKey(null)} className="text-dim" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14 }}>✕</button>
            </div>
            <div style={{ lineHeight: 1.8 }}>
              <span style={{ color: 'var(--color-text)', fontWeight: 'bold' }}>{selectedEdge.a}</span>
              <span style={{ color: selectedEdge.color, margin: '0 6px' }}>—[{selectedEdge.relation || '未描述'}]—</span>
              <span style={{ color: 'var(--color-text)', fontWeight: 'bold' }}>{selectedEdge.b}</span>
              {selectedEdge.chapter > 0 && <div className="text-dim mt-8">最近记录: 第 {selectedEdge.chapter} 章</div>}
            </div>
          </div>
        )}
      </div>

      <div className="flex-row justify-center gap-12 mt-8 flex-wrap flex-shrink-0">
        {legend.map(category => (
          <span key={category.key} className="flex-row items-center text-xs gap-4">
            <span style={{ width: 10, height: 3, background: category.color, display: 'inline-block', borderRadius: 2 }} />
            <span className="text-dim">{category.label} ({category.count})</span>
          </span>
        ))}
        <span className="text-dim text-xs">点击线条查看关系详情，双击节点聚焦</span>
      </div>
    </div>
  )
}
