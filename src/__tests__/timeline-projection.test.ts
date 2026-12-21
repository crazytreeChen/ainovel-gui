import { describe, expect, it } from 'vitest'
import { projectOutlineTimeline } from '../../electron/timeline-projection'

describe('projectOutlineTimeline', () => {
  it('creates planned events from outline core events', () => {
    expect(projectOutlineTimeline([
      { chapter: 1, core_event: '主角离开故乡' },
      { chapter: 2, core_event: '  ' },
      { chapter: 0, core_event: '无效章节' },
    ])).toEqual([{
      chapter: 1,
      time: '规划',
      event: '主角离开故乡',
      characters: [],
      planned: true,
    }])
  })
})
