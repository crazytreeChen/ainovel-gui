export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogSettings {
  enabled: boolean
  level: LogLevel
  retentionDays: number
  maxTotalMB: number
  consoleBufferLines: number
}

export interface LogWriteHealth {
  ok: boolean
  error: string
  pendingLines: number
}

export interface LogEntry {
  id: number
  time: string
  level: LogLevel
  module: string
  message: string
  fields: string
  raw: string
}

export type RendererLogItem = Pick<LogEntry, 'level' | 'module' | 'message'> & { fields?: string }
