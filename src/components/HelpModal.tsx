import { useUIStore } from '@/stores/useAppStore'
import { COMMANDS } from '@/hooks/useCommandPalette'

const GROUP_LABELS: Record<string, string> = {
  system: '系统',
  analysis: '分析',
  writing: '创作',
}

const GROUPS = [...new Set(COMMANDS.map(c => c.group))]

interface HelpModalProps {
  onClose?: () => void
}

export default function HelpModal({ onClose }: HelpModalProps) {
  const toggleHelp = useUIStore((s) => s.toggleHelp)
  const handleClose = onClose || toggleHelp

  return (
    <div className="modal-overlay" onClick={handleClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ minWidth: 500 }}>
        <button className="modal-close" onClick={handleClose}>✕</button>
        <div className="modal-title">命令帮助</div>

        {GROUPS.map((group) => (
          <div key={group} style={{ marginBottom: 16 }}>
            <div
              className="text-muted mono"
              style={{ fontSize: 11, fontWeight: 'bold', marginBottom: 8 }}
            >
              {GROUP_LABELS[group] || group}
            </div>
            {COMMANDS.filter((c) => c.group === group).map((cmd) => (
              <div key={cmd.name} style={{ display: 'flex', margin: '4px 0', fontSize: 13 }}>
                <span className="text-accent mono" style={{ minWidth: 190 }}>{cmd.usage}</span>
                <span className="text-dim">{cmd.desc}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
