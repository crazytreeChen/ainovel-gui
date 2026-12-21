export {}

interface OutlineTimelineEntry {
  chapter: number
  core_event?: string
}

function projectOutlineTimeline(entries: OutlineTimelineEntry[]) {
  return (entries || [])
    .filter((entry) => Number.isFinite(entry.chapter) && entry.chapter > 0 && entry.core_event?.trim())
    .map((entry) => ({
      chapter: entry.chapter,
      time: '规划',
      event: entry.core_event!.trim(),
      characters: [],
      planned: true,
    }))
}

export { projectOutlineTimeline }
module.exports = { projectOutlineTimeline }
