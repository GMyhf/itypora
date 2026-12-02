import { describe, expect, it } from 'vitest'
import { compareVersions } from '../src/main/version'

describe('compareVersions', () => {
  it('按数字逐段比较', () => {
    expect(compareVersions('v0.10.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareVersions('0.3.0', 'v0.3.0')).toBe(0)
    expect(compareVersions('0.3', '0.3.1')).toBeLessThan(0)
  })
  it('预发布版本小于正式版', () => {
    expect(compareVersions('1.0.0-beta.2', '1.0.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBeGreaterThan(0)
  })
  it('无法解析时视为相同', () => {
    expect(compareVersions('nightly', '1.0.0')).toBe(0)
  })
})
