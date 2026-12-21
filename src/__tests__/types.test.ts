/**
 * 基础类型测试 — 验证核心类型和工具函数
 */
import { describe, it, expect } from 'vitest'
import { translateEventSummary } from '@/types'

describe('translateEventSummary', () => {
  it('should return empty string for empty input', () => {
    expect(translateEventSummary('')).toBe('')
  })

  it('should return string for non-empty input', () => {
    const result = translateEventSummary('test summary')
    expect(result).toBeTruthy()
  })

  it('should handle special characters', () => {
    const result = translateEventSummary('<test & more>')
    expect(result).toContain('test')
  })

  it('translates internal agent and tool identifiers into Chinese', () => {
    expect(translateEventSummary('architect_long（创作要求）')).toBe('长篇规划师（创作要求）')
    expect(translateEventSummary('save_foundation[premise]')).toBe('保存基础设定[故事前提]')
  })
})
