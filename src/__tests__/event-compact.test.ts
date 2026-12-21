import { describe, expect, it } from 'vitest'
import type { EventItem } from '@/types'
import { compactEvents } from '@/lib/utils/eventCompact'

function event(category: EventItem['category'], summary: string): EventItem {
  return { time: '12:00:00', category, summary, detail: '', agent: '', depth: 0, level: 'info', duration: 0 }
}

describe('compactEvents', () => {
  it('removes tool-start noise and groups repeated tool events', () => {
    const result = compactEvents([
      event('TOOL', 'save_foundation'),
      event('TOOL', 'save_foundation[premise]'),
      event('TOOL', 'save_foundation[premise]'),
      event('TOOL', 'novel_context'),
      event('TOOL', 'novel_context'),
    ])

    expect(result.map(({ summary, count }) => ({ summary, count }))).toEqual([
      { summary: 'save_foundation[premise]', count: 2 },
      { summary: 'novel_context', count: 2 },
    ])
  })

  it('does not merge repeated events from different agents', () => {
    const result = compactEvents([
      { ...event('DISPATCH', 'writer'), agent: 'architect' },
      { ...event('DISPATCH', 'writer'), agent: 'writer' },
    ])

    expect(result).toHaveLength(2)
  })
})
