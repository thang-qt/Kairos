import { describe, expect, it } from 'vitest'
import { inspectForRepair } from './genui-repair-validator.mjs'

const prefix = 'Lời mở đầu 🧪\r\n```genui\r\n'
const broken =
  '<Interface><Box flexGrow={90}/><Metric label="Value" value={7}/></Interface>\r\n'
const repaired = broken.replace('{90}', '{0.9}')
const suffix = '```\r\nAfterward.'
function check(body) {
  return inspectForRepair(prefix + body + suffix).blocks[0]
}

describe('shared GenUI repair validator', function () {
  it('returns exact UTF-8 ranges and permits equivalent layout-only correction', function () {
    const candidate = check(broken)
    expect(candidate).toMatchObject({
      repairable: true,
      committed: false,
      range: {
        start: Buffer.byteLength(prefix),
        end: Buffer.byteLength(prefix + broken),
      },
    })
    expect(check(repaired)).toMatchObject({
      committed: true,
      repairable: false,
      fingerprint: candidate.fingerprint,
    })
  })

  it('guards data, math, and structure against a repair', function () {
    const candidate = check(broken)
    expect(check(repaired.replace('{7}', '{8}')).fingerprint).not.toBe(
      candidate.fingerprint,
    )
    expect(
      check(repaired.replace('label="Value"', 'label="Other"')).fingerprint,
    ).not.toBe(candidate.fingerprint)
    expect(
      check(repaired.replace('value={7}', 'value="@missing"')).repairable,
    ).toBe(false)
  })

  it('does not select unclosed or quoted code fences', function () {
    const unfinished = inspectForRepair(prefix + broken).blocks[0]
    expect(unfinished.range).toBeNull()
    expect(unfinished.repairable).toBe(false)
    expect(
      inspectForRepair('````md\n' + prefix + broken + suffix + '\n````').blocks,
    ).toEqual([])
  })
})
