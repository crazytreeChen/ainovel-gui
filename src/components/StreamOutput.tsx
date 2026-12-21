import { memo, useEffect, useRef } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useWritingStore } from '@/stores/useWritingStore'
import { useAppStore } from '@/stores/useAppStore'
import { formatStreamOutput, splitStreamBlocks } from '@/lib/utils/streamFormat'

const markdownComponents: Components = {
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
}

const StreamBlock = memo(function StreamBlock({ text }: { text: string }) {
  return (
    <div className="stream-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {formatStreamOutput(text)}
      </ReactMarkdown>
    </div>
  )
})

export default function StreamOutput() {
  const streamOutput = useWritingStore((s) => s.streamOutput)
  const isRunning = useAppStore((s) => s.snapshot.isRunning)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight
    }
  }, [streamOutput.length, streamOutput[streamOutput.length - 1]?.text.length])

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div className="panel-header accent">实时输出</div>
      {/* 固定头部，不随内容滚动 */}

      {/* 可滚动内容区 */}
      <div ref={containerRef} style={{ flex: 1, overflow: 'auto' }}>
        {streamOutput.length === 0 && !isRunning && (
          <div className="text-dim" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
            等待输出...
          </div>
        )}
        {streamOutput.length === 0 && isRunning && (
          <div className="text-dim" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
            正在初始化...
          </div>
        )}
        <div className="stream-blocks">
          {streamOutput.map((entry, i) => (
            <div key={i} className={entry.type === 'thinking' ? 'stream-thinking' : undefined}>
              {splitStreamBlocks(entry.text).map((text, index) => (
                <StreamBlock key={index} text={text} />
              ))}
            </div>
          ))}
        </div>
        {isRunning && (
          <div className="text-accent" style={{ fontFamily: 'var(--font-mono)', fontSize: 14 }}>
            ●
          </div>
        )}
      </div>
    </div>
  )
}
