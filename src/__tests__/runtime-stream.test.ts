import { describe, expect, it } from 'vitest'
import { createStreamParser } from '../../electron/runtime-stream'

describe('createStreamParser', () => {
  it('parses mode markers split across stdout chunks', () => {
    const chunks: { type: string; text: string }[] = []
    const parser = createStreamParser((chunk) => chunks.push(chunk))

    parser.push('前文[T')
    parser.push(']思考[C]正文')
    parser.flush()

    expect(chunks).toEqual([
      { type: 'content', text: '前文' },
      { type: 'thinking', text: '思考' },
      { type: 'content', text: '正文' },
    ])
  })

  it('preserves UTF-8 characters split across byte chunks', () => {
    const chunks: { type: string; text: string }[] = []
    const parser = createStreamParser((chunk) => chunks.push(chunk))
    const bytes = Buffer.from('小说正文')

    parser.push(bytes.subarray(0, 2))
    parser.push(bytes.subarray(2))
    parser.flush()

    expect(chunks).toEqual([{ type: 'content', text: '小说正文' }])
  })
})
