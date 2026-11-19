type StreamMode = 'thinking' | 'content'
const { StringDecoder } = require('string_decoder')

interface StreamChunk {
  type: StreamMode
  text: string
}

/** 解析内部引擎 stdout，允许控制标记跨多个 stdout chunk 到达。 */
export function createStreamParser(emit: (chunk: StreamChunk) => void) {
  const decoder = new StringDecoder('utf8')
  let mode: StreamMode = 'content'
  let inputBuffer = ''
  let textBuffer = ''
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = () => {
    const text = textBuffer.trim()
    if (text) emit({ type: mode, text })
    textBuffer = ''
  }

  const scheduleFlush = () => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      flush()
    }, 500)
  }

  const push = (raw: string | Buffer) => {
    const decoded = typeof raw === 'string' ? raw : decoder.write(raw)
    const clean = decoded.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    if (!clean) return
    inputBuffer += clean

    while (true) {
      const marker = inputBuffer.search(/\[(T|C)\]/)
      if (marker < 0) {
        const tail = inputBuffer.slice(-2)
        const keep = tail === '[' || tail === '[T' || tail === '[C' ? tail.length : 0
        textBuffer += keep ? inputBuffer.slice(0, -keep) : inputBuffer
        inputBuffer = keep ? tail : ''
        break
      }
      textBuffer += inputBuffer.slice(0, marker)
      flush()
      mode = inputBuffer[marker + 1] === 'T' ? 'thinking' : 'content'
      inputBuffer = inputBuffer.slice(marker + 3)
    }

    if (textBuffer.length > 100) flush()
    if (textBuffer) scheduleFlush()
  }

  return {
    push,
    flush: () => {
      if (timer) clearTimeout(timer)
      timer = null
      inputBuffer += decoder.end()
      textBuffer += inputBuffer
      inputBuffer = ''
      flush()
    },
  }
}
