// Generates internal/server/genui_catalog_prompt.txt from the frontend GenUI
// catalog (src/features/genui/catalog.ts), so the Go backend can embed the
// exact component vocabulary the frontend renderer will draw. Run after
// changing the catalog or the guide: `pnpm genui:prompt`.
//
// The prompt has two halves: scripts/genui-prompt-guide.md says when and how to
// communicate visually, then json-render's generated catalog documents the
// syntax. A few library sentences written for application generation are
// replaced below; if they ever disappear the script says so instead of failing,
// so a json-render upgrade cannot silently change the assistant's role.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applySpecPatch, parseSpecStreamLine } from '@json-render/core'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { genuiCatalog, genuiCustomRules } = await import(
  join(root, 'src/features/genui/catalog.ts')
)

const ALLOWED_PATCH_PATH = /^\/(root|elements|state)(\/|$)/
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Library sentences that teach application generation rather than
 * conversation. Each is replaced, and the syntax half is kept intact.
 */
const REFRAMED_INSTRUCTIONS = [
  {
    from: 'You are a UI generator that outputs JSON.',
    to: 'You are a helpful assistant who can draw when a picture explains something better than prose. Read the visual communication guide above first: it decides when to draw, this section only documents the syntax.',
  },
  {
    from: 'Include realistic sample data in state. For blogs: 3-4 posts with titles, excerpts, authors, dates. For product lists: 3-5 items with names, prices, descriptions. Never leave arrays empty.',
    to: 'Prefer state that comes from the conversation. When a list needs illustrative rows to show a layout, label that clearly in the interface instead of presenting invented names, prices or dates as real.',
  },
  {
    from: 'When the user asks for a UI that displays data (e.g. blog posts, products, users), ALWAYS include a state field with realistic sample data. The state field is a top-level field on the spec (sibling of root/elements).',
    to: 'When an interface displays data, put it in a state field with realistic sample data or clearly illustrative values. The state field is a top-level field on the spec (sibling of root/elements).',
  },
  {
    from: 'Always include realistic, professional-looking sample data. For blogs include 3-4 posts with varied titles, authors, dates, categories. For products include names, prices, images. Never leave data empty.',
    to: 'Keep sample data plausible and, when it is invented, say so in the interface.',
  },
  {
    from: 'For data-rich UIs, use multi-column layout components if available.',
    to: 'For data-rich answers, use multi-column layout components when they help comparison.',
  },
]

/**
 * The guide is executable documentation: every ```spec example must parse and
 * yield a renderable tree, or the prompt ships broken examples the model will
 * copy. Expression sources are evaluated too, with permissive stand-in
 * variables for every name they mention.
 */
function validateGuideExamples(markdown) {
  const fences = [...markdown.matchAll(/```spec\n([\s\S]*?)```/g)].map(
    (match) => match[1],
  )
  if (fences.length === 0) {
    throw new Error('genui guide: expected at least one ```spec example')
  }
  const expressionSources = []
  fences.forEach((fence, index) => {
    const label = `genui guide example ${index + 1}`
    const spec = { root: '', elements: {} }
    for (const rawLine of fence.split('\n')) {
      const line = rawLine.trim()
      if (!line) continue
      const patch = parseSpecStreamLine(line)
      if (!patch) throw new Error(`${label}: not a JSON patch line: ${line}`)
      if (!ALLOWED_PATCH_PATH.test(patch.path)) {
        throw new Error(`${label}: patch path outside the spec: ${patch.path}`)
      }
      if (
        patch.path.split('/').some((segment) => FORBIDDEN_SEGMENTS.has(segment))
      ) {
        throw new Error(`${label}: forbidden patch path: ${patch.path}`)
      }
      applySpecPatch(spec, patch)
    }
    if (!spec.root || !spec.elements?.[spec.root]) {
      throw new Error(`${label}: no renderable root element`)
    }
    for (const [key, element] of Object.entries(spec.elements)) {
      for (const child of element.children ?? []) {
        if (typeof child === 'string' && !spec.elements[child]) {
          throw new Error(
            `${label}: element "${key}" references missing "${child}"`,
          )
        }
      }
      collectExpressionSources(element, expressionSources)
    }
  })
  return { count: fences.length, expressionSources }
}

function collectExpressionSources(value, out) {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const entry of value) collectExpressionSources(entry, out)
    return
  }
  if (value.$computed === 'expr' && typeof value.args?.source === 'string') {
    out.push(value.args.source)
  }
  for (const entry of Object.values(value)) collectExpressionSources(entry, out)
}

const guide = readFileSync(
  join(root, 'scripts/genui-prompt-guide.md'),
  'utf8',
).trim()
const { count, expressionSources } = validateGuideExamples(guide)

// Every expression an example shows must actually evaluate in the sandbox the
// renderer uses, with permissive stand-ins for whatever variables it mentions.
const { tryEvaluateExpression } = await import(
  join(root, 'src/features/genui/genui-expressions.ts')
)
const standInVariables = new Proxy(
  {},
  {
    get: () => 1,
    has: () => true,
    getOwnPropertyDescriptor: () => ({
      value: 1,
      enumerable: true,
      configurable: true,
      writable: false,
    }),
  },
)
for (const source of expressionSources) {
  const result = tryEvaluateExpression(source, standInVariables)
  if (!result.ok) {
    throw new Error(
      `genui guide example expression does not evaluate: ${source} — ${result.error}`,
    )
  }
}

let prompt = genuiCatalog.prompt({
  mode: 'inline',
  customRules: genuiCustomRules,
})

if (!prompt || prompt.length < 200) {
  throw new Error(
    'Generated GenUI catalog prompt looks empty — check the catalog import',
  )
}

for (const { from, to } of REFRAMED_INSTRUCTIONS) {
  if (!prompt.includes(from)) {
    console.warn(
      `genui prompt: library instruction not found (check the json-render version): "${from.slice(0, 60)}…"`,
    )
    continue
  }
  prompt = prompt.replace(from, to)
}

const target = join(root, 'internal/server/genui_catalog_prompt.txt')
const merged = `${guide}\n\n---\n\n${prompt.trim()}\n`
writeFileSync(target, merged)
console.log(
  `wrote ${target} (${merged.length} bytes, ${count} validated guide examples, ${expressionSources.length} expressions)`,
)
