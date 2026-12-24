import { describe, expect, it } from 'vitest'
import { formatStreamOutput, splitStreamBlocks } from '@/lib/utils/streamFormat'
import { useWritingStore } from '@/stores/useWritingStore'

describe('formatStreamOutput', () => {
  it('rejects output from another book or a stale run but preserves matching chunks in order', () => {
    const { clearStreamOutput, beginStreamRun, acceptStreamOutput } = useWritingStore.getState()
    beginStreamRun('11111111-1111-4111-8111-111111111111')
    expect(acceptStreamOutput('book-1', {
      bookId: 'book-2', runId: '11111111-1111-4111-8111-111111111111', chunk: { type: 'content', text: 'wrong' },
    })).toBe(false)
    expect(acceptStreamOutput('book-1', {
      bookId: 'book-1', runId: '22222222-2222-4222-8222-222222222222', chunk: { type: 'content', text: 'stale' },
    })).toBe(false)
    acceptStreamOutput('book-1', {
      bookId: 'book-1', runId: '11111111-1111-4111-8111-111111111111', chunk: { type: 'content', text: '第一段' },
    })
    acceptStreamOutput('book-1', {
      bookId: 'book-1', runId: '11111111-1111-4111-8111-111111111111', chunk: { type: 'content', text: '第二段' },
    })
    expect(useWritingStore.getState().streamOutput).toEqual([{ type: 'content', text: '第一段第二段' }])
    clearStreamOutput()
  })

  it('formats streamed character fields and tier values in Chinese', () => {
    const output = formatStreamOutput([
      '✻ 设定',
      'type: characters',
      'name: 祈',
      'aliases:',
      '- 渊语者',
      'role: 终局反派',
      'description: 系统本体。',
      'arc: 逐步理解自愿。',
      'traits: ["冷漠", "疲惫"]',
      'tier: core',
    ].join('\n'))

    expect(output).toContain('姓名: 祈')
    expect(output).toContain('别名:')
    expect(output).toContain('人物说明: 系统本体。')
    expect(output).toContain('人物弧线: 逐步理解自愿。')
    expect(output).toContain('人物特质:')
    expect(output).toContain('层级: 核心')
  })

  it('formats a complete raw character JSON array', () => {
    const output = formatStreamOutput(JSON.stringify([{
      name: '高砚',
      aliases: ['老高'],
      role: '配角',
      description: '旧城站同事。',
      arc: '由朋友走向告密者。',
      traits: ['心软'],
      tier: 'secondary',
    }]))

    expect(output).toContain('姓名: 高砚')
    expect(output).toContain('层级: 次要')
  })

  it('formats embedded planning JSON without rewriting the Markdown summary', () => {
    const output = formatStreamOutput([
      '✻ 设定',
      'content: [{"id":"F01","description":"线索包含 ] 和 core","status":"open","resolved_at":null}]',
      'type: foreshadow',
      '',
      '**规划完成**',
      '',
      'status: open',
    ].join('\n'))

    expect(output).toContain('- 编号: F01')
    expect(output).toContain('线索包含 ] 和 core')
    expect(output).toContain('状态: 待回收')
    expect(output).toContain('回收章节: 未回收')
    expect(output).toContain('类型: 伏笔规划\n\n**规划完成**\n\nstatus: open')
  })

  it('does not split a Markdown code fence at a tool-like heading', () => {
    const markdown = '## 示例\n\n```text\n✻ 设定\ncontent: 示例\n```\n\n'
    const tool = '✻ 设定\ncontent: {"ending_direction":"主动收束"}\ntype: update_compass'

    expect(splitStreamBlocks(markdown + tool)).toEqual([markdown, tool])
    expect(formatStreamOutput(markdown)).toBe(markdown)
    expect(formatStreamOutput(tool)).toContain('终局方向: 主动收束')
  })

  it('keeps long tool JSON together across output chunks', () => {
    const { appendStreamOutput, clearStreamOutput } = useWritingStore.getState()
    try {
      appendStreamOutput(`✻ 设定\ncontent: [{"name":"甲","description":"${'长'.repeat(5100)}`)
      appendStreamOutput('，角色说明结尾。"}]\ntype: characters')

      const blocks = useWritingStore.getState().streamOutput.flatMap(({ text }) => splitStreamBlocks(text))
      expect(blocks.map(formatStreamOutput).join('')).toContain('姓名: 甲')
      expect(blocks.map(formatStreamOutput).join('')).toContain('，角色说明结尾。')
    } finally {
      clearStreamOutput()
    }
  })
})
