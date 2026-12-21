import { describe, expect, it } from 'vitest'

const { resolveTarget } = require('../../scripts/build.cjs')

describe('build target arguments', () => {
  it('ignores options while selecting the target', () => {
    expect(resolveTarget(['--no-clean'], 'win32')).toBe('win')
    expect(resolveTarget(['--no-clean', 'linux'], 'win32')).toBe('linux')
    expect(resolveTarget(['mac', '--no-clean'], 'linux')).toBe('mac')
  })
})
