export {}

function createWritingStartService({
  state, getDB, getEngineBinary, engineService, writingProcess, runtimeSync,
  existsSync, mkdirSync, getDefaultDirectory, log,
}: any) {
  function resolveDirectory(bookId?: string, context = 'writing-start') {
    let cwd = state.outputDir || getDefaultDirectory()
    if (bookId) {
      try {
        const book = getDB().getBook(bookId)
        if (book?.workspace_dir) cwd = book.workspace_dir
      } catch (error: any) { log.error(`${context}:getBook`, error) }
    }
    return cwd
  }

  function normalizeOutputRoot(cwd: string) {
    const { basename, dirname, join } = require('path')
    const outputDir = dirname(cwd)
    const parent = dirname(outputDir)
    return basename(outputDir) === 'output' && existsSync(join(parent, 'output')) ? parent : cwd
  }

  function start({ bookId, cwd, args, label, onExit, createMissing = true, normalizeOutput = false }: any) {
    const binary = getEngineBinary()
    if (!existsSync(binary)) return false
    const workingDirectory = normalizeOutput
      ? normalizeOutputRoot(cwd || resolveDirectory(bookId, label))
      : cwd || resolveDirectory(bookId, label)
    if (!existsSync(workingDirectory)) {
      if (createMissing) mkdirSync(workingDirectory, { recursive: true })
      else {
        mkdirSync(workingDirectory, { recursive: true })
        return false
      }
    }

    const activeBookId = bookId || ''
    state.outputDir = workingDirectory
    state.activeWritingBookId = activeBookId
    state.runtimeSyncBookId = activeBookId
    state.runtimeSyncDir = workingDirectory
    state.lastWritingExitCode = null

    try {
      state.ainovelProcess = engineService.start(binary, args, workingDirectory)
      writingProcess.attach(state.ainovelProcess, label, onExit)
      runtimeSync.start()
      return true
    } catch (error: any) {
      state.ainovelProcess = null
      state.runtimeSyncBookId = ''
      state.runtimeSyncDir = ''
      state.lastWritingExitCode = -1
      log.error(`${label}:spawn`, error)
      return false
    }
  }

  function engineArgs(extra: string[] = []) {
    const args = ['--headless', ...extra]
    if (state.configPath) args.push('--config', state.configPath)
    return args
  }

  return { resolveDirectory, start, engineArgs }
}

export { createWritingStartService }
module.exports = { createWritingStartService }
