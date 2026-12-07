import { describe, expect, it } from 'vitest'
import { mayContainSpec, splitAssistantText } from './split-spec-text'

function fence(lines: Array<string>): string {
  return `\`\`\`spec\n${lines.join('\n')}\n\`\`\``
}

const rootPatch = '{"op":"add","path":"/root","value":"root"}'
const cardPatch =
  '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"title":"Hi"},"children":[]}}'

describe('splitAssistantText', function () {
  it('splits prose and spec into ordered segments and builds the spec', function () {
    const result = splitAssistantText([
      `Before.\n\n${fence([rootPatch, cardPatch])}\n\nAfter.`,
    ])
    expect(result.overflow).toBe(false)
    expect(result.hasSpec).toBe(true)
    expect(result.spec?.root).toBe('root')
    expect(result.spec?.elements?.root?.type).toBe('Card')
    const kinds = result.segments.map((segment) => segment.kind)
    expect(kinds).toEqual(['text', 'spec', 'text'])
    const prose = result.segments
      .filter((s) => s.kind === 'text')
      .map((s) => (s.kind === 'text' ? s.text : ''))
      .join('')
    expect(prose).toContain('Before.')
    expect(prose).toContain('After.')
    expect(prose).not.toContain('```spec')
  })

  it('renders progressively while the fence is still open', function () {
    // No closing fence and no trailing newline on the last patch line:
    // complete JSON lines still apply as they arrive.
    const partial = `Working on it...\n\`\`\`spec\n${rootPatch}\n${cardPatch}`
    const result = splitAssistantText([partial])
    expect(result.hasSpec).toBe(true)
    expect(result.spec?.elements?.root?.type).toBe('Card')
  })

  it('holds back an incomplete trailing patch line until it is valid JSON', function () {
    const withIncomplete = `\`\`\`spec\n${rootPatch}\n${cardPatch}\n{"op":"add","path":"/eleme`
    const result = splitAssistantText([withIncomplete])
    expect(result.hasSpec).toBe(true)
    expect(result.spec?.root).toBe('root')
    // Only the two complete lines were applied; the truncated one was not.
    expect(Object.keys(result.spec?.elements ?? {})).toEqual(['root'])
  })

  it('accumulates patches across multiple parts into one spec', function () {
    const result = splitAssistantText([
      `Intro\n\`\`\`spec\n${rootPatch}\n`,
      `${cardPatch}\n\`\`\``,
    ])
    expect(result.hasSpec).toBe(true)
    expect(result.spec?.elements?.root?.type).toBe('Card')
    expect(result.segments.filter((s) => s.kind === 'spec')).toHaveLength(1)
  })

  it('returns plain text when there is no spec fence', function () {
    const result = splitAssistantText(['Just a normal answer.'])
    expect(result.hasSpec).toBe(false)
    expect(result.spec).toBeNull()
    expect(result.overflow).toBe(false)
    expect(result.segments).toEqual([
      { kind: 'text', text: 'Just a normal answer.', part: 0 },
    ])
  })

  it('keeps fence-looking prose as text when no line is a valid patch', function () {
    const result = splitAssistantText([
      'Here is code:\n```spec\nnot json at all\n```\n',
    ])
    expect(result.hasSpec).toBe(false)
    expect(result.overflow).toBe(false)
  })

  it('rejects patches outside the spec root (proto pollution and friends)', function () {
    const evil = fence([
      rootPatch,
      '{"op":"add","path":"/__proto__/polluted","value":true}',
    ])
    expect(splitAssistantText([evil]).overflow).toBe(true)
    const evil2 = fence([
      rootPatch,
      '{"op":"add","path":"/elements/x/prototype/y","value":1}',
    ])
    expect(splitAssistantText([evil2]).overflow).toBe(true)
    const evil3 = fence(['{"op":"add","path":"/etc/passwd","value":"x"}'])
    expect(splitAssistantText([evil3]).overflow).toBe(true)
  })

  it('caps the number of elements', function () {
    const lines = [rootPatch]
    for (let i = 0; i < 401; i += 1) {
      lines.push(
        `{"op":"add","path":"/elements/el-${i}","value":{"type":"Text","props":{"content":"x"},"children":[]}}`,
      )
    }
    expect(splitAssistantText([fence(lines)]).overflow).toBe(true)
  })

  it('caps pathologically deep specs', function () {
    const lines = [
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["n0"]}}',
    ]
    for (let i = 0; i < 40; i += 1) {
      lines.push(
        `{"op":"add","path":"/elements/n${i}","value":{"type":"Stack","props":{},"children":["n${i + 1}"]}}`,
      )
    }
    lines.push(
      '{"op":"add","path":"/elements/n40","value":{"type":"Text","props":{"content":"deep"},"children":[]}}',
    )
    expect(splitAssistantText([fence(lines)]).overflow).toBe(true)
  })

  it('flags a spec whose root element never arrives as not usable', function () {
    const result = splitAssistantText([
      fence(['{"op":"add","path":"/root","value":"missing"}']),
    ])
    expect(result.hasSpec).toBe(false)
    expect(result.overflow).toBe(false)
  })

  it('detects fence openers cheaply', function () {
    expect(mayContainSpec('plain text')).toBe(false)
    expect(mayContainSpec('has ```spec block')).toBe(true)
  })
})
