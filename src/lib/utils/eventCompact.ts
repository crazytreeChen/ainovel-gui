import type { EventItem } from '@/types'

export interface CompactEvent extends EventItem {
  count: number
  sources: EventItem[]
}

function toolBase(summary: string): string {
  return summary.replace(/\[[^\]]+\]$/, '')
}

function isToolStart(events: EventItem[], index: number): boolean {
  const current = events[index]
  const next = events[index + 1]
  return current.category === 'TOOL'
    && !/\[[^\]]+\]$/.test(current.summary)
    && next?.category === 'TOOL'
    && /\[[^\]]+\]$/.test(next.summary)
    && toolBase(next.summary) === current.summary
}

export function compactEvents(events: EventItem[]): CompactEvent[] {
  const compacted: CompactEvent[] = []

  events.forEach((event, index) => {
    if (isToolStart(events, index)) return
    const previous = compacted[compacted.length - 1]
    if (previous
      && previous.category === event.category
      && previous.agent === event.agent
      && previous.summary === event.summary) {
      previous.count++
      previous.sources.push(event)
      previous.duration += event.duration
      return
    }
    compacted.push({ ...event, count: 1, sources: [event] })
  })

  return compacted
}
