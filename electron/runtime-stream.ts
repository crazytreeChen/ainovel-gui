type StreamMode = 'thinking' | 'content'
const { StringDecoder } = require('string_decoder')
const { createLogger } = require('./logger')
const log = createLogger('stream')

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
  let seenFirstChunk = false
  let modeSwitches = 0
  let totalBytes = 0

  const flush = () => {
    if (textBuffer) emit({ type: mode, text: textBuffer })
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
    totalBytes += clean.length
    if (!seenFirstChunk) {
      seenFirstChunk = true
      log.info('stream:first-chunk', { bytes: totalBytes })
    } else if (modeSwitches > 0 && modeSwitches % 200 === 0) {
      log.debug('stream:activity', { modeSwitches, totalBytes })
    }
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
      const nextMode = inputBuffer[marker + 1] === 'T' ? 'thinking' : 'content'
      if (nextMode !== mode) {
        modeSwitches++
        log.debug('stream:mode', { mode: nextMode, switches: modeSwitches, totalBytes })
      }
      mode = nextMode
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
