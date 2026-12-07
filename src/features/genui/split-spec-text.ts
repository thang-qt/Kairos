import {
  applySpecPatch,
  createMixedStreamParser,
  type Spec,
  type SpecStreamLine,
} from '@json-render/core'

/**
 * Splits assistant answer text into prose segments and a cumulative GenUI spec.
 *
 * The model interleaves prose with ```spec fenced blocks of JSONL RFC 6902
 * patch lines (json-render's inline mode). We replay the patches through the
 * same parser the reference implementation uses, so a spec renders
 * progressively while the text is still streaming, and a reloaded conversation
 * rebuilds the exact same spec from the persisted text.
 */

export type AssistantSegment =
  | { kind: 'text'; text: string; part: number }
  | { kind: 'spec'; part: number }

export type SplitAssistantTextResult = {
  segments: Array<AssistantSegment>
  /** Cumulative spec built from all patch lines seen so far, null when none. */
  spec: Spec | null
  hasSpec: boolean
  /**
   * True when the spec had to be dropped (malicious or oversized output).
   * Callers should fall back to rendering the raw text so nothing is lost.
   */
  overflow: boolean
}

// Bounds that keep a hostile or runaway generation from exhausting the client.
const MAX_PATCHES = 4000
const MAX_ELEMENTS = 400
const MAX_PATCH_BYTES = 64 * 1024
const MAX_SPEC_DEPTH = 24
const MAX_TOTAL_TEXT_BYTES = 512 * 1024
const ALLOWED_PATCH_OPS = new Set([
  'add',
  'remove',
  'replace',
  'move',
  'copy',
  'test',
])
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

function isSafePatch(patch: SpecStreamLine): boolean {
  if (!patch || typeof patch !== 'object') return false
  if (typeof patch.op !== 'string' || !ALLOWED_PATCH_OPS.has(patch.op)) {
    return false
  }
  if (typeof patch.path !== 'string') return false
  // Only the spec's own top-level keys may be patched.
  if (!/^\/(root|elements|state)(\/|$)/.test(patch.path)) return false
  const segments = patch.path.split('/')
  if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment))) return false
  if (typeof patch.from === 'string') {
    if (!/^\/(root|elements|state)(\/|$)/.test(patch.from)) return false
    if (
      patch.from.split('/').some((segment) => FORBIDDEN_SEGMENTS.has(segment))
    ) {
      return false
    }
  }
  if (patch.value !== undefined) {
    try {
      if (JSON.stringify(patch.value).length > MAX_PATCH_BYTES) return false
    } catch {
      return false
    }
  }
  return true
}

function specDepth(spec: Spec): number {
  const elements = spec.elements ?? {}
  let maxDepth = 0
  const visited = new Set<string>()
  function walk(key: string, depth: number) {
    if (visited.has(key)) return
    visited.add(key)
    if (depth > maxDepth) maxDepth = depth
    if (depth > MAX_SPEC_DEPTH) return
    const element = elements[key]
    const children = Array.isArray(element?.children) ? element.children : []
    for (const child of children) {
      if (typeof child === 'string') walk(child, depth + 1)
    }
  }
  if (typeof spec.root === 'string' && spec.root) walk(spec.root, 1)
  return maxDepth
}

/**
 * Split answer text parts into ordered prose/spec segments and one cumulative
 * spec. Parts are fed through a single parser in order, so patch lines from
 * different parts accumulate into the same spec (the model emits one logical
 * stream; parts are just content-entry boundaries). A ```spec fence must live
 * within a single part to be recognized — an interrupted fence simply remains
 * prose.
 */
export function splitAssistantText(
  parts: ReadonlyArray<string>,
): SplitAssistantTextResult {
  const spec: Spec = { root: '', elements: {} }
  const segments: Array<AssistantSegment> = []
  let hasSpec = false
  let overflow = false
  let patchCount = 0
  let textBytes = 0
  let currentPart = 0

  const parser = createMixedStreamParser({
    onText(text) {
      if (!text) return
      textBytes += text.length
      if (textBytes > MAX_TOTAL_TEXT_BYTES) {
        overflow = true
        return
      }
      segments.push({ kind: 'text', text, part: currentPart })
    },
    onPatch(patch) {
      if (overflow) return
      patchCount += 1
      if (patchCount > MAX_PATCHES || !isSafePatch(patch)) {
        overflow = true
        return
      }
      try {
        applySpecPatch(spec, patch)
      } catch {
        // A malformed patch must never break rendering; skip it.
        return
      }
      const elementCount = Object.keys(spec.elements ?? {}).length
      if (elementCount > MAX_ELEMENTS || specDepth(spec) > MAX_SPEC_DEPTH) {
        overflow = true
        return
      }
      if (!hasSpec) {
        hasSpec = true
        segments.push({ kind: 'spec', part: currentPart })
      }
    },
  })

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    if (typeof part !== 'string' || part.length === 0) continue
    currentPart = index
    if (overflow) break
    // Terminate the part's last line so the scanner classifies it; parts are
    // rendered as separate blocks anyway, so the newline is invisible.
    parser.push(part.endsWith('\n') ? part : `${part}\n`)
  }
  if (!overflow) parser.flush()

  if (overflow) {
    return { segments: [], spec: null, hasSpec: false, overflow: true }
  }

  const usable =
    hasSpec &&
    typeof spec.root === 'string' &&
    Boolean(spec.elements?.[spec.root])

  return {
    segments,
    spec: usable ? spec : null,
    hasSpec: usable,
    overflow: false,
  }
}

/** True when the text contains at least one spec fence opener. Cheap pre-check. */
export function mayContainSpec(text: string): boolean {
  return text.includes('```spec')
}
