import { createHash } from 'node:crypto'
import { splitAssistantText } from '../src/features/genui/split-spec-text.ts'

const maxInputBytes = 64 * 1024
// Initial auto-repair scope: layout parameters that have no authority over
// state, actions, data values, or expressions driving interactive behavior.
const repairableProps = new Set(['flexGrow', 'flexShrink'])

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  )
}

function fingerprint(spec) {
  if (!spec) return null
  const elements = Object.fromEntries(
    Object.entries(spec.elements).map(([id, element]) => [
      id,
      {
        ...element,
        props: Object.fromEntries(
          Object.entries(element.props ?? {}).filter(
            ([key]) => !repairableProps.has(key),
          ),
        ),
      },
    ]),
  )
  return createHash('sha256')
    .update(JSON.stringify(canonical({ ...spec, elements })))
    .digest('hex')
}

export function inspectForRepair(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxInputBytes)
    throw new Error('GenUI validation input exceeds its limit')
  const result = splitAssistantText([text])
  if (result.overflow) return { overflow: true, blocks: [] }
  const blocks = result.segments
    .filter((entry) => entry.kind === 'spec')
    .map(({ block }) => ({
      id: block.id,
      committed: block.status === 'committed',
      range: block.sourceRange && {
        start: Buffer.byteLength(text.slice(0, block.sourceRange.start)),
        end: Buffer.byteLength(text.slice(0, block.sourceRange.end)),
      },
      repairable:
        block.status === 'fallback' &&
        block.diagnostics.length > 0 &&
        block.diagnostics.every(
          ({ code, prop }) =>
            code === 'invalid_value' && repairableProps.has(prop),
        ),
      diagnostics: block.diagnostics.map(({ code, prop, elementKey }) => ({
        code,
        prop,
        elementKey,
      })),
      fingerprint: fingerprint(block.spec ?? block.fallbackSpec),
    }))
  return { overflow: false, blocks }
}

async function main() {
  let size = 0
  const chunks = []
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > maxInputBytes) {
      process.exitCode = 1
      return
    }
    chunks.push(chunk)
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(
    Buffer.concat(chunks),
  )
  process.stdout.write(JSON.stringify(inspectForRepair(text)))
}

if (import.meta.main) {
  main().catch(function failed() {
    process.exitCode = 1
  })
}
