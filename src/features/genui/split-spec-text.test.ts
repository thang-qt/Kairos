import { describe, expect, it } from 'vitest'
import {
  createSpecSplitter as createDefaultSplitter,
  mayContainSpec,
  splitAssistantText as splitDefaultAssistantText,
  type SplitAssistantTextResult,
  type SpecBlock,
} from './split-spec-text'

function createSpecSplitter() {
  return createDefaultSplitter({ legacyPatch: true })
}

function splitAssistantText(parts: ReadonlyArray<string>) {
  return splitDefaultAssistantText(parts, { legacyPatch: true })
}

it('does not mount legacy fenced or loose patches in the live splitter', function () {
  const patch = '{"op":"add","path":"/root","value":"legacy"}'
  for (const source of [patch, ['```spec', patch, '```'].join('\n')]) {
    expect(splitDefaultAssistantText([source]).hasSpec).toBe(false)
  }
  expect(
    splitDefaultAssistantText([
      '```genui\n<Interface><Text content="Live"/></Interface>\n```',
    ]).hasSpec,
  ).toBe(true)
})

function fence(lines: Array<string>): string {
  return `\`\`\`spec\n${lines.join('\n')}\n\`\`\``
}

function blocks(result: SplitAssistantTextResult): Array<SpecBlock> {
  return result.segments.flatMap((segment) =>
    segment.kind === 'spec' ? [segment.block] : [],
  )
}

function proseOf(result: SplitAssistantTextResult): string {
  return result.segments
    .map((segment) => (segment.kind === 'text' ? segment.text : ''))
    .join('\n')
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
    const [block] = blocks(result)
    expect(block?.spec?.root).toBe('root')
    expect(block?.spec?.elements?.root?.type).toBe('Card')
    const kinds = result.segments.map((segment) => segment.kind)
    expect(kinds).toEqual(['text', 'spec', 'text'])
    const prose = proseOf(result)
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
    expect(blocks(result)[0]?.spec?.elements?.root?.type).toBe('Card')
  })

  it('holds back an incomplete trailing patch line until it is valid JSON', function () {
    const withIncomplete = `\`\`\`spec\n${rootPatch}\n${cardPatch}\n{"op":"add","path":"/eleme`
    const result = splitAssistantText([withIncomplete])
    expect(result.hasSpec).toBe(true)
    expect(blocks(result)[0]?.spec?.root).toBe('root')
    // Only the two complete lines were applied; the truncated one was not.
    expect(Object.keys(blocks(result)[0]?.spec?.elements ?? {})).toEqual([
      'root',
    ])
  })

  it('accumulates patches across multiple parts into one block', function () {
    const result = splitAssistantText([
      `Intro\n\`\`\`spec\n${rootPatch}\n`,
      `${cardPatch}\n\`\`\``,
    ])
    expect(result.hasSpec).toBe(true)
    expect(blocks(result)).toHaveLength(1)
    expect(blocks(result)[0]?.spec?.elements?.root?.type).toBe('Card')
  })

  it('renders several independent blocks at their own positions', function () {
    const first = fence([
      '{"op":"add","path":"/root","value":"a"}',
      '{"op":"add","path":"/elements/a","value":{"type":"Metric","props":{"label":"A","value":1},"children":[]}}',
    ])
    const second = fence([
      '{"op":"add","path":"/root","value":"b"}',
      '{"op":"add","path":"/elements/b","value":{"type":"Metric","props":{"label":"B","value":2},"children":[]}}',
    ])
    const result = splitAssistantText([
      `Intro\n${first}\nMiddle\n${second}\nDone`,
    ])
    const found = blocks(result)
    expect(found).toHaveLength(2)
    // Each block keeps its own tree: no patch leaks across fences.
    expect(Object.keys(found[0]?.spec?.elements ?? {})).toEqual(['a'])
    expect(Object.keys(found[1]?.spec?.elements ?? {})).toEqual(['b'])
    expect(found[0]?.id).not.toBe(found[1]?.id)
    expect(result.segments.map((segment) => segment.kind)).toEqual([
      'text',
      'spec',
      'text',
      'spec',
      'text',
    ])
    expect(proseOf(result)).toContain('Middle')
  })

  it('keeps finished blocks stable while a later block streams', function () {
    const splitter = createSpecSplitter()
    const first = fence([rootPatch, cardPatch])
    const text1 = `Intro\n${first}\nThen...`
    const text2 = `${text1}\n\`\`\`spec\n{"op":"add","path":"/root","value":"second"}`
    const text3 = `${text2}\n{"op":"add","path":"/elements/second","value":{"type":"Metric","props":{"label":"B","value":2},"children":[]}}\n\`\`\`\nDone`

    const step1 = splitter.split([text1], false)
    const step2 = splitter.split([text2], false)
    const step3 = splitter.split([text3], true)

    // The finished fence is reused by reference, so React can skip it while
    // the next one streams.
    expect(blocks(step2)[0]).toBe(blocks(step1)[0])
    expect(blocks(step3)[0]).toBe(blocks(step1)[0])
    // The second fence has a root but no element yet: nothing to draw.
    expect(blocks(step2)).toHaveLength(1)
    expect(blocks(step3)).toHaveLength(2)
    expect(blocks(step3)[1]?.spec?.elements?.second?.type).toBe('Metric')
    expect(blocks(step3)[0]?.id).not.toBe(blocks(step3)[1]?.id)
  })

  it('processes only appended text when a stream grows', function () {
    const splitter = createSpecSplitter()
    const full = `Hello\n${fence([rootPatch, cardPatch])}\nBye`
    let streamed = ''
    for (const line of full.split('\n')) {
      streamed += `${line}\n`
      splitter.split([streamed], false)
    }
    const incremental = splitter.split([streamed], true)
    const oneShot = splitAssistantText([full])
    expect(blocks(incremental).map((block) => block.id)).toEqual(
      blocks(oneShot).map((block) => block.id),
    )
    expect(blocks(incremental)[0]?.spec?.elements?.root?.type).toBe('Card')
  })

  it('never consumes a partial fence and preserves prose at every character boundary', function () {
    const body = `Intro, word by word.\n${fence([rootPatch, cardPatch])}\nLatest text`
    const splitter = createSpecSplitter()
    let leadID: string | undefined
    let tailID: string | undefined
    for (let end = 1; end <= body.length; end += 1) {
      const prefix = body.slice(0, end)
      const result = splitter.split([prefix])
      const lead = result.segments.find((segment) => segment.kind === 'text')
      expect(lead?.text).toBe('Intro, word by word.'.slice(0, end))
      leadID ??= lead?.id
      expect(lead?.id).toBe(leadID)
      const tailAt = prefix.indexOf('Latest')
      if (tailAt !== -1) {
        const tail = result.segments.at(-1)
        expect(tail?.kind === 'text' && tail.text).toBe(prefix.slice(tailAt))
        if (tail?.kind === 'text') {
          tailID ??= tail.id
          expect(tail.id).toBe(tailID)
        }
        expect(blocks(result)[0]?.streaming).toBe(false)
      }
      expect(proseOf(result)).not.toContain('```')
      expect(proseOf(result)).not.toContain('"op"')
    }
    expect(splitter.split([body], true)).toEqual(splitAssistantText([body]))
  })

  it('does not mistake a spec-like language name or a longer close for a marker', function () {
    const splitter = createSpecSplitter()
    splitter.split(['```spec'])
    expect(splitter.split(['```special\nconsole.log(1)'], true).hasSpec).toBe(
      false,
    )
    const open = '```spec\n' + rootPatch + '\n' + cardPatch + '\n'
    const fresh = createSpecSplitter()
    expect(blocks(fresh.split([open + '```']))[0]?.streaming).toBe(true)
    expect(blocks(fresh.split([open + '````\n']))[0]?.streaming).toBe(true)
    expect(blocks(fresh.split([open + '````\n```\n']))[0]?.streaming).toBe(
      false,
    )
  })

  it('preserves a regular Markdown code sample that contains a spec example', function () {
    const sample = '````markdown\n```spec\n' + rootPatch + '\n```\n````'
    const result = splitAssistantText([sample])
    expect(result.hasSpec).toBe(false)
    expect(proseOf(result)).toBe(sample)
  })

  it('uses a new revision for same-size edits and never mutates published specs', function () {
    const splitter = createSpecSplitter()
    const input = '```spec\n' + rootPatch + '\n' + cardPatch + '\n'
    const previous = blocks(splitter.split([input]))[0]!
    const current = blocks(
      splitter.split([
        input +
          '{"op":"replace","path":"/elements/root/props/title","value":"Updated"}\n',
      ]),
    )[0]!
    expect(current.revision).toBeGreaterThan(previous.revision)
    expect(previous.spec?.elements.root?.props.title).toBe('Hi')
    expect(current.spec?.elements.root?.props.title).toBe('Updated')
    const replaced = blocks(
      splitter.split([input.replace('Hi', 'Rebased')]),
    )[0]!
    expect(replaced.revision).toBeGreaterThan(current.revision)
  })

  it('reports no spec for a plain answer', function () {
    const result = splitAssistantText(['Just a normal answer.'])
    expect(result.hasSpec).toBe(false)
    expect(blocks(result)).toHaveLength(0)
    expect(result.overflow).toBe(false)
    expect(result.segments).toEqual([
      { kind: 'text', id: 'text-1', text: 'Just a normal answer.', part: 0 },
    ])
  })

  it('falls back to the fence body when it holds no usable patch', function () {
    const result = splitAssistantText([
      'Here is code:\n```spec\nnot json at all\n```\n',
    ])
    // The fence keeps the answer on the GenUI path, but nothing is lost.
    expect(result.overflow).toBe(false)
    expect(blocks(result)).toHaveLength(0)
    expect(proseOf(result)).toContain('not json at all')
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

  it('flags a spec whose root element never arrives as not renderable', function () {
    const result = splitAssistantText([
      fence(['{"op":"add","path":"/root","value":"missing"}']),
    ])
    expect(result.overflow).toBe(false)
    const [block] = blocks(result)
    expect(block?.spec).toBeNull()
    expect(block?.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'missing_root' }),
    )
  })

  it('does not diagnose incomplete streaming state, and validates only once at close', function () {
    const splitter = createSpecSplitter()
    const prefix = `\`\`\`spec\n${rootPatch}\n{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["metric"]}}\n`
    const [before] = blocks(splitter.split([prefix]))
    expect(before?.streaming).toBe(true)
    expect(before?.diagnostics).toEqual([])
    const completed =
      prefix +
      '{"op":"add","path":"/elements/metric","value":{"type":"Metric","props":{"label":"Payment","value":{"$state":"/amount"}},"children":[]}}\n{"op":"add","path":"/state/amount","value":2572}\n```\n'
    const [after] = blocks(splitter.split([completed]))
    expect(after?.streaming).toBe(false)
    expect(after?.id).toBe(before?.id)
    expect(after?.diagnostics).toEqual([])
    const [unchanged] = blocks(
      splitter.split([completed + 'And here is the explanation.']),
    )
    expect(unchanged).toBe(after)
  })

  it('reports malformed patches and missing children without dropping the good block', function () {
    const patch =
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["monthly","remaining"]}}'
    const monthly =
      '{"op":"add","path":"/elements/monthly","value":{"type":"Metric","props":{"label":"Monthly payment","value":{"$computed":"expr","args":{"source":"1 + )"}}},"children":[]}}'
    const malformed = '{"op":"add","path":"/elements/remaining","value":'
    const text = fence([rootPatch, patch, monthly, malformed])
    const [block] = blocks(splitAssistantText([text]))
    expect(block?.spec?.elements.monthly).toBeDefined()
    expect(block?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'malformed_patch', line: 4 }),
        expect.objectContaining({ code: 'missing_child', elementKey: 'root' }),
        expect.objectContaining({
          code: 'invalid_syntax',
          elementKey: 'monthly',
          prop: 'value',
        }),
      ]),
    )
  })

  it('does not let the revenue dashboard second fence borrow state from the first', function () {
    const metric =
      '{"op":"add","path":"/elements/root","value":{"type":"Metric","props":{"label":"Q3 total","value":{"$computed":"sum","args":{"values":{"$state":"/regions"}}}},"children":[]}}'
    const first = fence([
      rootPatch,
      metric,
      '{"op":"add","path":"/state/regions","value":[2.05,1.42,1.17,0.86]}',
    ])
    const second = fence([rootPatch, metric])
    const [ready, missing] = blocks(splitAssistantText([first + '\n' + second]))
    expect(ready?.diagnostics).toEqual([])
    expect(missing?.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'missing_state',
        elementKey: 'root',
        prop: 'value',
      }),
    )
  })

  it('diagnoses a GB/GiB computed object stored literally in state', function () {
    const metric =
      '{"op":"add","path":"/elements/root","value":{"type":"Metric","props":{"label":"GiB","value":{"$computed":"expr","args":{"source":"bytes / 1073741824","bytes":{"$state":"/bytes"}}}},"children":[]}}'
    const invalidState =
      '{"op":"add","path":"/state/bytes","value":{"$computed":"expr","args":{"source":"500 * 1000000000"}}}'
    const [block] = blocks(
      splitAssistantText([fence([rootPatch, metric, invalidState])]),
    )
    expect(block?.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'invalid_state_value',
        elementKey: 'root',
        prop: 'value',
      }),
    )
  })

  it('checks resolved types, component properties, and two-way state bindings', function () {
    const patch =
      '{"op":"add","path":"/elements/root","value":{"type":"Slider","props":{"label":"Amount","value":{"$bindState":"/amount"},"min":{"$computed":"expr","args":{"source":"[1, 2]"}},"max":100,"unknownProp":true},"children":[]}}'
    const [block] = blocks(splitAssistantText([fence([rootPatch, patch])]))
    expect(block?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'unknown_property',
          prop: 'unknownProp',
        }),
        expect.objectContaining({ code: 'invalid_value', prop: 'min' }),
        expect.objectContaining({ code: 'missing_state', prop: 'value' }),
      ]),
    )
  })

  it('resolves sampled repeat bindings without warning on omitted nullable chart props', function () {
    const lines = [
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"repeat":{"statePath":"/items"},"children":["chart"]}}',
      '{"op":"add","path":"/elements/chart","value":{"type":"LineChart","props":{"data":{"$item":"rows"},"xKey":"x","series":[{"key":"y"}]},"children":[]}}',
      '{"op":"add","path":"/state/items","value":[{"rows":[{"x":1,"y":2}]}]}',
    ]
    const [block] = blocks(splitAssistantText([fence(lines)]))
    expect(block?.diagnostics).toEqual([])
  })

  it('bounds total completed-block expression checks', function () {
    const names = Array.from({ length: 140 }, (_, index) => `metric-${index}`)
    const lines = [
      rootPatch,
      JSON.stringify({
        op: 'add',
        path: '/elements/root',
        value: { type: 'Stack', props: {}, children: names },
      }),
      ...names.map(function patch(name, index) {
        return JSON.stringify({
          op: 'add',
          path: '/elements/' + name,
          value: {
            type: 'Metric',
            props: {
              label: name,
              value: { $computed: 'expr', args: { source: String(index) } },
            },
            children: [],
          },
        })
      }),
    ]
    const [block] = blocks(splitAssistantText([fence(lines)]))
    expect(block?.overflow).toBe(false)
    expect(block?.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'validation_budget' }),
    )
  })

  it('lets a temporarily invalid repeat state resolve before the block closes', function () {
    const splitter = createSpecSplitter()
    const root =
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"repeat":{"statePath":"/rows"},"children":[]}}'
    const prefix =
      '```spec\n' +
      [rootPatch, root, '{"op":"add","path":"/state/rows","value":1}'].join(
        '\n',
      ) +
      '\n'
    expect(blocks(splitter.split([prefix]))[0]?.overflow).toBe(false)
    const finished =
      prefix + '{"op":"replace","path":"/state/rows","value":[]}\n```\n'
    expect(blocks(splitter.split([finished]))[0]?.diagnostics).toEqual([])
  })

  it('rejects a cyclic element graph', function () {
    // a → b → a: the element cap is satisfied (two elements) but rendering
    // would recurse forever.
    const cyclic = fence([
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["a"]}}',
      '{"op":"add","path":"/elements/a","value":{"type":"Stack","props":{},"children":["b"]}}',
      '{"op":"add","path":"/elements/b","value":{"type":"Stack","props":{},"children":["a"]}}',
    ])
    expect(splitAssistantText([cyclic]).overflow).toBe(true)
  })

  it('rejects repeat expansion that exceeds the rendered-node budget', function () {
    // Four elements only, but nested repeats over 1000-item arrays expand to
    // a million nodes: the unique-element cap cannot see this.
    const rows = Array.from({ length: 1000 }, (_, index) => ({ id: index }))
    const exploded = fence([
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["outer"]}}',
      '{"op":"add","path":"/elements/outer","value":{"type":"Stack","props":{},"repeat":{"statePath":"/a"},"children":["inner"]}}',
      '{"op":"add","path":"/elements/inner","value":{"type":"Stack","props":{},"repeat":{"statePath":"/b"},"children":["leaf"]}}',
      '{"op":"add","path":"/elements/leaf","value":{"type":"Text","props":{"content":"x"},"children":[]}}',
      `{"op":"add","path":"/state/a","value":${JSON.stringify(rows)}}`,
      `{"op":"add","path":"/state/b","value":${JSON.stringify(rows)}}`,
    ])
    expect(splitAssistantText([exploded]).overflow).toBe(true)
  })

  it('keeps one refused block from taking down the others', function () {
    const good = fence([rootPatch, cardPatch])
    const bad = fence([
      '{"op":"add","path":"/root","value":"x"}',
      '{"op":"add","path":"/elements/x","value":{"type":"Stack","props":{},"children":["y"]}}',
      '{"op":"add","path":"/elements/y","value":{"type":"Stack","props":{},"children":["x"]}}',
    ])
    const result = splitAssistantText([`Intro\n${good}\nMiddle\n${bad}\nDone`])
    expect(result.overflow).toBe(true)
    const found = blocks(result)
    expect(found).toHaveLength(2)
    expect(found[0]?.overflow).toBe(false)
    expect(found[1]?.overflow).toBe(true)
    expect(proseOf(result)).toContain('Done')
  })

  it('allows repeated lists that stay inside the node budget', function () {
    const rows = Array.from({ length: 20 }, (_, index) => ({ id: index }))
    const list = fence([
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["row"]}}',
      '{"op":"add","path":"/elements/row","value":{"type":"Row","props":{},"repeat":{"statePath":"/rows","key":"id"},"children":["label"]}}',
      '{"op":"add","path":"/elements/label","value":{"type":"Text","props":{"content":"x"},"children":[]}}',
      `{"op":"add","path":"/state/rows","value":${JSON.stringify(rows)}}`,
    ])
    const result = splitAssistantText([list])
    expect(result.overflow).toBe(false)
    expect(result.hasSpec).toBe(true)
  })

  it('strips watcher bindings that would fire side effects automatically', function () {
    const watched = fence([
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Select","props":{},"watch":{"/tab":{"action":"send_message","params":{"message":"hi"}},"/other":{"action":"setState","params":{"statePath":"/x","value":1}}},"children":[]}}',
    ])
    const watch = blocks(splitAssistantText([watched]))[0]?.spec?.elements?.root
      ?.watch
    expect(watch?.['/tab']).toBeUndefined()
    expect(watch?.['/other']).toEqual({
      action: 'setState',
      params: { statePath: '/x', value: 1 },
    })
  })

  it('drops the watcher map when every binding is a side effect', function () {
    const watched = fence([
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Button","props":{},"watch":{"/a":{"action":"open_link"},"/b":[{"action":"copy_text"}]},"children":[]}}',
    ])
    const root = blocks(splitAssistantText([watched]))[0]?.spec?.elements?.root
    expect(root?.watch).toBeUndefined()
  })

  it('rejects slot cycles and nested item-scoped repeats over budget', function () {
    const slotCycle = fence([
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"slots":{"aside":["root"]},"children":[]}}',
    ])
    expect(splitAssistantText([slotCycle]).overflow).toBe(true)
    const nested = fence([
      rootPatch,
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"repeat":{"statePath":"/rows"},"children":["inner"]}}',
      '{"op":"add","path":"/elements/inner","value":{"type":"Stack","props":{},"repeat":{"statePath":{"$item":"children"}},"children":["leaf"]}}',
      '{"op":"add","path":"/elements/leaf","value":{"type":"Text","props":{"content":"x"},"children":[]}}',
      JSON.stringify({
        op: 'add',
        path: '/state/rows',
        value: Array.from({ length: 75 }, () => ({
          children: Array(75).fill(1),
        })),
      }),
    ])
    expect(splitAssistantText([nested]).overflow).toBe(true)
  })

  it('removes watcher chains, self-writes, and dynamic destinations', function () {
    const watched = fence([
      rootPatch,
      JSON.stringify({
        op: 'add',
        path: '/elements/root',
        value: {
          type: 'Stack',
          props: {},
          children: [],
          watch: {
            '/a': { action: 'setState', params: { statePath: '/b', value: 1 } },
            '/b/child': {
              action: 'setState',
              params: { statePath: '/a', value: 1 },
            },
            '/c': { action: 'setState', params: { statePath: '/c', value: 1 } },
            '/d': {
              action: 'setState',
              params: { statePath: { $state: '/where' }, value: 1 },
            },
            '/e': {
              action: 'setState',
              params: { statePath: '/safe', value: 1 },
            },
          },
        },
      }),
    ])
    expect(
      Object.keys(
        blocks(splitAssistantText([watched]))[0]?.spec?.elements.root?.watch ??
          {},
      ),
    ).toEqual(['/e'])
  })

  it('detects fence openers cheaply', function () {
    expect(mayContainSpec('plain text')).toBe(false)
    expect(mayContainSpec('has ```spec block')).toBe(false)
  })
})

describe('compact GenUI fences', function () {
  const opener = '```genui'
  const closer = '```'
  const first =
    '<Interface><State name="a" initial="1"/><Metric label="First" value="@a"/>'
  const second =
    '<Interface><State name="a" initial="2"/><Metric label="Second" value="@a"/></Interface>'

  it('publishes completed compact tags on an unfinished line and retains previously published identities', function () {
    const splitter = createSpecSplitter()
    const start = `Before\n${opener}\n${first}`
    const early = splitter.split([start])
    const [before] = blocks(early)
    expect(before?.streaming).toBe(true)
    const earlyElements = Object.values(before?.spec?.elements ?? {})
    const metric = earlyElements.find((element) => element.type === 'Metric')
    expect(metric?.props.label).toBe('First')
    const later = splitter.split([`${start}<Metric label="Next" value="3"/>`])
    const [after] = blocks(later)
    expect(after?.id).toBe(before?.id)
    expect(after?.revision).toBeGreaterThan(before?.revision ?? 0)
    expect(Object.values(after?.spec?.elements ?? {})).toContainEqual(metric)
    expect(Object.values(before?.spec?.elements ?? {})).toEqual(earlyElements)
  })

  it('holds the last validated preview and never commits an invalid final candidate', function () {
    const start = `Before\n${opener}\n${first}`
    const broken = `${start}<Metric label="Invalid" value="@missing"/>`
    const completed = `${broken}</Interface>\n${closer}\nAfter`
    const splitter = createSpecSplitter()
    const [initial] = blocks(splitter.split([start]))
    const [during] = blocks(splitter.split([broken]))
    const streamed = splitter.split([completed], true)
    const [final] = blocks(streamed)
    expect(initial?.status).toBe('streaming')
    expect(during?.spec).toBe(initial?.spec)
    expect(during?.revision).toBe(initial?.revision)
    expect(during?.diagnostics).toEqual([])
    expect(final?.id).toBe(initial?.id)
    expect(final?.status).toBe('fallback')
    expect(final?.spec).toBeNull()
    expect(final?.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'missing_state' }),
    )
    expect(streamed).toEqual(splitAssistantText([completed]))
    expect(proseOf(streamed)).toContain('After')
  })

  it('never commits an interrupted compact fence even if its current tree validates', function () {
    const text = `${opener}\n${second}`
    const [final] = blocks(createSpecSplitter().split([text], true))
    expect(final?.status).toBe('fallback')
    expect(final?.spec).toBeNull()
    expect(final?.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'unclosed_fence' }),
    )
  })

  it('matches one-shot compilation at every character boundary across mixed prose and both formats', function () {
    const text = `Before\n${opener}\n${first}</Interface>\n${closer}\nMiddle\n${fence([rootPatch, cardPatch])}\nMore\n${opener}\n${second}\n${closer}\nAfter`
    const stream = createSpecSplitter()
    for (let end = 1; end <= text.length; end += 1) {
      const progress = stream.split([text.slice(0, end)])
      expect(proseOf(progress)).not.toMatch(/<Interface|<Metric|```genui/)
    }
    const result = stream.split([text], true)
    const oneShot = splitAssistantText([text])
    expect(result).toEqual(oneShot)
    expect(result.segments.map((segment) => segment.kind)).toEqual([
      'text',
      'spec',
      'text',
      'spec',
      'text',
      'spec',
      'text',
    ])
    const [one, legacy, two] = blocks(result)
    expect(one?.spec?.state?.a).toBe(1)
    expect(legacy?.spec?.elements.root?.type).toBe('Card')
    expect(two?.spec?.state?.a).toBe(2)
    expect(two?.id).not.toBe(one?.id)
  })

  it('continues a compact tag and closing marker across content parts without feeding early input twice', function () {
    const splitAt = first.indexOf('First') + 2
    const lead = `${opener}\n${first.slice(0, splitAt)}`
    const middle = `${first.slice(splitAt)}</Interface>\n${closer.slice(0, 2)}`
    const tail = `${closer.slice(2)}\nAfter`
    const stream = createSpecSplitter()
    stream.split([lead])
    stream.split([lead, middle])
    const result = stream.split([lead, middle, tail], true)
    expect(blocks(result)).toEqual(
      blocks(splitAssistantText([lead + middle + tail])),
    )
    expect(proseOf(result).trim()).toBe('After')
  })

  it('reuses an unchanged snapshot for incomplete tags and refuses oversized streamed bodies', function () {
    const splitter = createSpecSplitter()
    const prefix = `${opener}\n${first}`
    const [original] = blocks(splitter.split([prefix]))
    const incomplete = `${prefix}<Metric label="`
    expect(blocks(splitter.split([incomplete]))[0]).toBe(original)
    const oversized = `${incomplete}${'x'.repeat(40_000)}`
    const mid = splitter.split([oversized])
    expect(blocks(mid)[0]?.overflow).toBe(true)
    const final = splitter.split([`${oversized}\n${closer}\nProse`], true)
    expect(final.overflow).toBe(true)
    expect(proseOf(final).trim()).toBe('Prose')
  })

  it('never exposes malformed compact markup as prose and leaves genuine Markdown code alone', function () {
    const hidden = splitAssistantText([
      `Intro\n${opener}\n<Invalid secret="hide"\n${closer}\nAfter`,
    ])
    expect(proseOf(hidden)).not.toMatch(/Invalid|secret|hide/)
    expect(blocks(hidden)[0]?.diagnostics.length).toBeGreaterThan(0)
    const code = `\`\`\`markdown\n${opener}\n${first}\n${closer}`
    const visible = splitAssistantText([code])
    expect(visible.hasSpec).toBe(false)
    expect(proseOf(visible)).toContain(first)
    expect(mayContainSpec(opener)).toBe(true)
  })
})

describe('logical lines across provider content parts', function () {
  const markdown =
    'Ordinary prose.\n````markdown\n```genui\n<Example/>\n```\n````\n'
  const compact =
    '```genui\n<Interface><Metric label="Area" value={4}/></Interface>\n```\n'
  const baseline = fence([rootPatch, cardPatch])
  const body = `${markdown}${compact}Middle.\n${baseline}\nAfter.`

  function comparable(result: SplitAssistantTextResult) {
    return {
      ...result,
      segments: result.segments.map(function withoutAnchor(segment) {
        return { ...segment, part: 0 }
      }),
    }
  }

  it('gives byte-split provider items the same spec revisions, prose and Markdown as one-shot', function () {
    const oneShot = comparable(splitAssistantText([body]))
    for (let cut = 1; cut < body.length; cut += 1) {
      expect(
        comparable(
          splitAssistantText([body.slice(0, cut), '', body.slice(cut)]),
        ),
      ).toEqual(oneShot)
    }
    const streaming = createSpecSplitter()
    const chunks: string[] = []
    const expectedProse = proseOf(oneShot)
    for (const char of body.split('')) {
      chunks.push('', char)
      const prefix = streaming.split(chunks)
      expect(proseOf(prefix)).not.toContain('label="Area"')
      expect(expectedProse.startsWith(proseOf(prefix).trimEnd())).toBe(true)
    }
    expect(comparable(streaming.split(chunks, true))).toEqual(oneShot)
  })

  it('does not classify an apparent reserved prefix or closer until the logical line is confirmed', function () {
    const notReserved = [
      'Intro.\n```genui',
      '-example\n```spec\nordinary code\n``',
      '`\n```gen',
      'ui\n<Interface><Metric label="A" value={2}/></Interface>\n```',
      'suffix\nnot visible raw protocol\n``',
      '`\nAfter.',
    ]
    const result = splitAssistantText(notReserved)
    expect(blocks(result)).toHaveLength(1)
    expect(proseOf(result)).toContain(
      '```genui-example\n```spec\nordinary code',
    )
    expect(proseOf(result)).not.toContain('not visible raw protocol')
    expect(proseOf(result)).toContain('After.')
  })
})
