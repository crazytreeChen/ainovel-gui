export type ChapterVersion = 'draft' | 'final'
export type WorkspaceSaveResult = { status: 'saved' } | { status: 'failed' | 'sync-pending'; message: string }

export interface ProcessExitEvent {
  code: number | null
  bookId: string
  runId: string
  pendingUserConfirm?: boolean
}

export interface StreamOutputEvent {
  bookId: string
  runId: string
  chunk: { type: string; text: string }
}

export interface OutlineEntry {
  chapter: number
  title: string
  coreEvent: string
  hook: string
  scenes: string[]
}

export interface VolumeOutline {
  index: number
  title: string
  theme: string
  arcs: ArcOutline[]
}

export interface ArcOutline {
  index: number
  title: string
  goal: string
  estimatedChapters?: number
  chapters: OutlineEntry[]
}

export interface StoryCompass {
  endingDirection: string
  openThreads: string[]
  estimatedScale: string
  lastUpdated: number
}

export interface OutlineSaveData {
  outline?: OutlineEntry[]
  layeredOutline?: VolumeOutline[]
  compass?: StoryCompass | null
  premise?: string
}
