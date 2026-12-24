import { describe, expect, it } from 'vitest'
import { newEvents } from '@/lib/utils/eventAlerts'
import type { EventItem } from '@/types'

function event(summary: string, level: EventItem['level'] = 'info'): EventItem {
  return {
    time: `2026-01-01T00:00:${summary}`, category: 'ERROR', summary, detail: '', agent: 'writer',
    depth: 0, level, duration: 0,
  }
}

describe('newEvents', () => {
  it('finds an added error in a capped array with unchanged length', () => {
    const previous = [event('旧事件'), event('保留事件')]
    const current = [event('保留事件'), event('新错误', 'error')]
    expect(newEvents(previous, current)).toEqual([event('新错误', 'error')])
  })

  it('keeps occurrence counts and detects an error followed by another event in one batch', () => {
    const repeated = event('重复', 'error')
    expect(newEvents([repeated], [repeated, repeated, event('随后信息')])).toEqual([repeated, event('随后信息')])
  })
})
