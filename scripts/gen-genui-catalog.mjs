// Generate the Go-embedded prompt. Kairos owns the conversational and stream
// contract; json-render supplies only the versioned component/action vocabulary.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import {
  applySpecPatch,
  parseSpecStreamLine,
  resolveElementProps,
} from '@json-render/core'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { genuiCatalog, genuiExpressionReference } = await import(
  join(root, 'src/features/genui/catalog.ts')
)
const { genuiComputedFunctions } = await import(
  join(root, 'src/features/genui/genui-functions.ts')
)

function parseExamples(guide) {
  return [...guide.matchAll(/```spec\n([\s\S]*?)```/g)].map((match) => {
    const spec = { root: '', elements: {} }
    for (const line of match[1].split('\n').filter((raw) => raw.trim())) {
      const patch = parseSpecStreamLine(line)
      assert.ok(patch, `Invalid example patch: ${line}`)
      assert.match(patch.path, /^\/(root|elements|state)(\/|$)/)
      assert.ok(
        !patch.path
          .split('/')
          .some((segment) =>
            ['__proto__', 'constructor', 'prototype'].includes(segment),
          ),
      )
      applySpecPatch(spec, patch)
    }
    assert.ok(spec.elements[spec.root], 'Expected a renderable root')
    for (const element of Object.values(spec.elements)) {
      assert.ok(
        genuiCatalog.data.components[element.type],
        `Unknown component: ${element.type}`,
      )
      const childKeys = [
        ...element.children,
        ...Object.values(element.slots ?? {}).flat(),
      ]
      for (const child of childKeys)
        assert.ok(spec.elements[child], `Missing child: ${child}`)
      for (const bindings of Object.values(element.watch ?? {})) {
        for (const binding of [bindings].flat())
          assert.equal(binding.action, 'setState')
      }
    }
    return spec
  })
}

function resolve(example, key, changedState = {}) {
  return resolveElementProps(example.elements[key].props, {
    stateModel: { ...example.state, ...changedState },
    functions: genuiComputedFunctions,
  })
}

function checkBehaviors(examples) {
  const [physics, overview, edge, requestPath, funnel] = examples
  assert.equal(examples.length, 5)
  assert.equal(resolve(physics, 'range').value, 40.8)
  assert.equal(resolve(physics, 'range', { angle: 30 }).value, 35.3)
  assert.equal(resolve(physics, 'apex', { angle: 30 }).value, 5.1)
  assert.equal(resolve(overview, 'latency').value, '120 ms')
  assert.deepEqual(
    resolve(edge, 'chart').data.map((row) => row.edges),
    [1, 2, 3],
  )
  assert.equal(resolve(edge, 'chart', { edges: 8 }).data.at(-1).latency, 60)
  assert.equal(resolve(requestPath, 'sketch').title, 'Request path')
  assert.equal(resolve(funnel, 'metric').value, 54)
  assert.equal(
    resolve(funnel, 'metric', {
      funnel: [
        { stage: 'Landing', left: 200 },
        { stage: 'Signup', left: 150 },
      ],
    }).value,
    25,
  )
}

const guide = readFileSync(
  join(root, 'scripts/genui-prompt-guide.md'),
  'utf8',
).trim()
const examples = parseExamples(guide)
checkBehaviors(examples)

const generated = genuiCatalog.prompt({ mode: 'inline' })
const vocabulary = generated
  .match(/^(AVAILABLE COMPONENTS[^\n]*:\n[\s\S]*?)^EVENTS \(/m)?.[1]
  .trim()
assert.ok(
  vocabulary?.includes('AVAILABLE ACTIONS:'),
  'json-render vocabulary sections changed',
)

const contract = [
  'GENUI OUTPUT CONTRACT',
  'Place an exact opening line of three backticks followed by spec and close it with three backticks on a line of their own. Put one JSON Patch object per line inside. Set /root first, then add /elements/<key> with type, props, and children (array of element keys, empty for leaves). Use only listed component types. Every reachable child or named slot key must exist; avoid cycles. Seed referenced /state values early so controls and displays mount with data. Paths are JSON Pointers, not dotted paths.',
  'Props may read state with {"$state":"/path"}, write back with {"$bindState":"/path"}, display templates using ${/state/path}, or select values using {"$cond":{"$state":"/tab","eq":"a"},"$then":1,"$else":0}. Put visible, on, watch, repeat and slots beside props. For a repeated array use repeat:{"statePath":"/rows","key":"id"}; read an item with {"$item":"field"}, bind it via {"$bindItem":"field"}, and use {"$item":"nested"} as a nested repeat statePath. Use a stable item key.',
  'Bind explicit user events using an on map, e.g. a Button on.press with {"action":"setState","params":{"statePath":"/tab","value":"details"}}. Only explicit user events may call send_message, open_link or copy_text. For a one-hop local reset, watch:{"/form/country":{"action":"setState","params":{"statePath":"/form/city","value":""}}}. Watchers accept only setState with literal paths; a target cannot overlap any watched path. Derive values instead of watching state wherever possible.',
  'Use Svg shapes for diagrams, never raw SVG markup. Prefer meaningful labels and responsive layouts; use semantic colors and no fake data.',
  genuiExpressionReference,
]
  .filter(Boolean)
  .join('\n\n')

const target = join(root, 'internal/server/genui_catalog_prompt.txt')
const merged = `${guide}\n\n---\n\n${contract}\n\n${vocabulary}\n`
writeFileSync(target, merged)
console.log(
  `wrote ${target} (${Buffer.byteLength(merged)} bytes, ${examples.length} behavior-checked examples)`,
)
