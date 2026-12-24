import type { EventItem } from '@/types'

function eventKey(event: EventItem) {
  return [
    event.time, event.category, event.summary, event.detail, event.agent, event.depth, event.level, event.duration,
  ].join('\u001f')
}

/** 按出现次数做集合差集，滚动窗口变换时仍能找出真正新增的事件。 */
export function newEvents(previous: EventItem[], current: EventItem[]) {
  const seen = new Map<string, number>()
  for (const event of previous) seen.set(eventKey(event), (seen.get(eventKey(event)) || 0) + 1)
  const added: EventItem[] = []
  const consumed = new Map<string, number>()
  for (const event of current) {
    const key = eventKey(event)
    const occurrence = (consumed.get(key) || 0) + 1
    consumed.set(key, occurrence)
    if (occurrence > (seen.get(key) || 0)) added.push(event)
  }
  return added
}
