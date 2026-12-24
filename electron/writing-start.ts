export {}

function createWritingStartService({
  state, getDB, getEngineBinary, engineService, writingProcess, runtimeSync,
  existsSync, mkdirSync, getDefaultDirectory, log, createRunId = () => require('crypto').randomUUID(),
}: any) {
  function resolveDirectory(bookId?: string, context = 'writing-start') {
    let cwd = state.outputDir || getDefaultDirectory()
    if (bookId) {
      try {
        const book = getDB().getBook(bookId)
        if (book?.workspace_dir) cwd = book.workspace_dir
      } catch (error: any) { log.error(`${context}:getBook`, error) }
    }
    log.debug(`${context}:resolveDirectory`, { bookId: bookId || '', cwd })
    return cwd
  }

  function normalizeOutputRoot(cwd: string) {
    const { basename, dirname, join } = require('path')
    const outputDir = dirname(cwd)
    const parent = dirname(outputDir)
    return basename(outputDir) === 'output' && existsSync(join(parent, 'output')) ? parent : cwd
  }

  function start({ bookId, cwd, args, label, onExit, runId, createMissing = true, normalizeOutput = false }: any) {
    const { getEngineLogEnv } = require('./logger')
    const binary = getEngineBinary()
    if (!existsSync(binary)) {
      log.error(`${label}:binary-missing`, { binary })
      return false
    }
    const workingDirectory = normalizeOutput
      ? normalizeOutputRoot(cwd || resolveDirectory(bookId, label))
      : cwd || resolveDirectory(bookId, label)
    if (!existsSync(workingDirectory)) {
      if (createMissing) mkdirSync(workingDirectory, { recursive: true })
      else {
        log.warn(`${label}:dir-missing`, { cwd: workingDirectory })
        mkdirSync(workingDirectory, { recursive: true })
        return false
      }
    }

    const activeBookId = bookId || ''
    const activeRunId = typeof runId === 'string' && /^[0-9a-f-]{36}$/i.test(runId) ? runId : createRunId()
    state.outputDir = workingDirectory
    state.activeWritingBookId = activeBookId
    state.activeWritingRunId = activeRunId
    state.runtimeSyncBookId = activeBookId
    state.runtimeSyncDir = workingDirectory
    state.lastWritingExitCode = null

    try {
      log.info(`${label}:spawn`, { bookId: activeBookId, cwd: workingDirectory, argsCount: args.length })
      state.ainovelProcess = engineService.start(binary, args, workingDirectory, getEngineLogEnv())
      log.info(`${label}:spawned`, { pid: state.ainovelProcess?.pid })
      writingProcess.attach(state.ainovelProcess, label, onExit, { bookId: activeBookId, runId: activeRunId, runtimeDir: workingDirectory })
      runtimeSync.start()
      return true
    } catch (error: any) {
      state.ainovelProcess = null
      state.activeWritingRunId = ''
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
