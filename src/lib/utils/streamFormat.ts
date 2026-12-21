import { EVENT_SUMMARY_LABELS } from '@/types'

const FIELD_LABELS: Record<string, string> = {
  id: '编号',
  type: '类型',
  name: '姓名',
  aliases: '别名',
  role: '角色定位',
  description: '人物说明',
  arc: '人物弧线',
  traits: '人物特质',
  tier: '层级',
  title: '标题',
  chapter: '章节',
  index: '序号',
  content: '内容',
  scale: '篇幅',
  core_event: '核心事件',
  hook: '章末钩子',
  scenes: '场景',
  goal: '目标',
  theme: '主题',
  arcs: '故事弧',
  chapters: '章节列表',
  estimated_chapters: '预计章数',
  ending_direction: '终局方向',
  open_threads: '未收束线索',
  estimated_scale: '预计规模',
  last_updated: '更新时的已完成章数',
  summary: '摘要',
  characters: '角色',
  key_events: '关键事件',
  timeline_events: '时间线事件',
  foreshadow_updates: '伏笔变动',
  relationship_changes: '关系变化',
  state_changes: '状态变化',
  character_a: '角色甲',
  character_b: '角色乙',
  relation: '关系',
  time: '时间',
  event: '事件',
  action: '操作',
  planted_at: '埋设章节',
  resolved_at: '回收章节',
  status: '状态',
  entity: '对象',
  field: '属性',
  old_value: '原值',
  new_value: '新值',
  reason: '原因',
  dimension: '评审维度',
  score: '评分',
  verdict: '结论',
  severity: '严重程度',
  issue: '问题',
}

const VALUE_LABELS: Record<string, string> = {
  core: '核心',
  important: '重要',
  secondary: '次要',
  decorative: '点缀',
  long: '长篇',
  short: '短篇',
  mid: '中篇',
  planted: '已埋设',
  open: '待回收',
  advanced: '推进中',
  resolved: '已回收',
  plant: '埋设',
  advance: '推进',
  resolve: '回收',
  accept: '通过',
  rewrite: '重写',
  polish: '打磨',
}

function getLabel(labels: Record<string, string>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : undefined
}

function formatFieldValue(key: string, value: string): string {
  const token = value.trim()
  if (key === 'resolved_at' && (token === 'null' || token === '0')) return '未回收'
  if (key === 'type') return getLabel(EVENT_SUMMARY_LABELS, token) ?? value
  if (['tier', 'scale', 'status', 'action', 'verdict'].includes(key)) {
    return getLabel(VALUE_LABELS, token) ?? value
  }
  return value
}

function formatJsonValue(value: unknown, indent = ''): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}（无）`
    return value.map((item) => {
      const nested = `${indent}  `
      return `${indent}- ${formatJsonValue(item, nested).slice(nested.length)}`
    }).join('\n')
  }
  if (value && typeof value === 'object') {
    const fields = Object.entries(value)
    if (fields.length === 0) return `${indent}（无）`
    return fields.map(([key, item]) => {
      const label = getLabel(FIELD_LABELS, key) ?? key
      if (item && typeof item === 'object') return `${indent}${label}:\n${formatJsonValue(item, `${indent}  `)}`
      const text = formatFieldValue(key, String(item)).replace(/\n/g, `\n${indent}`)
      return `${indent}${label}: ${text}`
    }).join('\n')
  }
  return `${indent}${String(value).replace(/\n/g, `\n${indent}`)}`
}

// content 可能是流式输出的 JSON 字符串，后面仍有工具字段或 Markdown 正文。
function formatJsonPrefix(text: string): { formatted: string; end: number } | null {
  let depth = 0
  let quoted = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') {
      quoted = true
    } else if (char === '{' || char === '[') {
      depth++
    } else if ((char === '}' || char === ']') && --depth === 0) {
      const end = i + 1
      let value: unknown
      try {
        value = JSON.parse(text.slice(0, end))
      } catch {
        return null // 不改写尚未完整或无效的 JSON。
      }
      return { formatted: formatJsonValue(value), end }
    }
  }
  return null
}

export function splitStreamBlocks(text: string): string[] {
  const blocks: string[] = []
  let start = 0
  let fence = ''
  for (const match of text.matchAll(/^(?: {0,3}(`{3,}|~{3,})([^\r\n]*)|✻ )/gm)) {
    const [,, suffix] = match
    const marker = match[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence) && !suffix.trim()) fence = ''
    } else if (!fence && match.index !== undefined && match.index > start) {
      blocks.push(text.slice(start, match.index))
      start = match.index
    }
  }
  blocks.push(text.slice(start))
  return blocks
}

function formatToolFields(text: string): string {
  return text.replace(/^([ \t]*)([a-z][a-z0-9_]*):([ \t]*)([^\r\n]*)/gm, (match, indent, key, spacing, value) => {
    const label = getLabel(FIELD_LABELS, key)
    if (!label) return match
    return `${indent}${label}:${spacing}${formatFieldValue(key, value)}`
  })
}

export function formatStreamOutput(text: string): string {
  if (!/^✻ /.test(text)) {
    const raw = text.trim()
    const json = /^[\[{]/.test(raw) ? formatJsonPrefix(raw) : null
    return json && json.end === raw.length ? json.formatted : text
  }

  const heading = text.replace(/^✻ [^\r\n]+/, '### $&\n')
  const content = /^content:[ \t]*(?=[\[{])/m.exec(heading)
  if (!content) return formatToolFields(heading.replace(/^content:[ \t]+(?=#{1,6} )/m, 'content:\n\n'))

  const start = content.index + content[0].length
  const before = formatToolFields(`${heading.slice(0, content.index)}content:\n\n`)
  const json = formatJsonPrefix(heading.slice(start))
  if (!json) return formatToolFields(heading.slice(0, start)) + heading.slice(start)

  const suffix = heading.slice(start + json.end)
  const footer = /^(?:\r?\n(?:type|scale|volume|arc):[^\r\n]*)*/.exec(suffix)?.[0] ?? ''
  return `${before}${json.formatted}\n${formatToolFields(footer)}${suffix.slice(footer.length)}`
}
