import {
  applySpecPatch,
  parseSpecStreamLine,
  getByPath,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  type Spec,
  type SpecStreamLine,
  type UIElement,
} from '@json-render/core'
import { createCompactGenUICompiler } from './compact-genui.ts'
import { compactDerivedGraph, type CompactSpec } from './genui-derived.ts'
import {
  validateCompletedGenUISpec,
  type GenUIDiagnostic,
  type GenUIDiagnosticCode,
} from './genui-validation.ts'

/**
 * Splits assistant answer text into prose segments and a cumulative GenUI spec.
 *
 * Both legacy JSON Patch (```spec) and compact declarative (```genui) fences
 * publish the same renderer-facing representation. Only the active fence
 * consumes new input; closed or reloaded blocks reconstruct deterministically.
 */

export type AssistantSegment =
  | { kind: 'text'; id: string; text: string; part: number }
  | { kind: 'spec'; part: number; block: SpecBlock }

/**
 * One independent generated interface. An answer may contain several: each
 * fence is its own tree with its own root, elements and state, rendered at its
 * own position in the message.
 */
export type SpecBlock = {
  /** UTF-16 body offsets of a complete compact fence; delimiters excluded. */
  sourceRange: { start: number; end: number } | null
  /** Stable for the life of the fence, so React state survives streaming. */
  id: string
  revision: number
  /** The block's own spec, or null while it has nothing renderable yet. */
  spec: Spec | null
  /** Patches can still arrive for this fence while the answer streams. */
  streaming: boolean
  /** The fence was refused (hostile, malformed or over budget) and is hidden. */
  overflow: boolean
  /** Compact output is committed only after final validation. */
  status: 'streaming' | 'committed' | 'fallback'
  /** Non-executable candidate used solely for bounded literal recovery. */
  fallbackSpec: Spec | null
  /** Protocol and semantic issues confirmed only after this block closes. */
  diagnostics: ReadonlyArray<GenUIDiagnostic>
}

export type SplitAssistantTextResult = {
  segments: Array<AssistantSegment>
  hasSpec: boolean
  /** True when at least one fence was refused; the remaining blocks still render. */
  overflow: boolean
}

export type SpecSplitter = {
  /**
   * Appends any new text in `parts` and returns the current segmentation.
   * Finished blocks are reused by reference, so only the fence that is still
   * streaming costs anything to re-derive. `final` releases the last
   * unterminated line once the answer stops streaming.
   */
  split: (
    parts: ReadonlyArray<string>,
    final?: boolean,
  ) => SplitAssistantTextResult
}

// Bounds that keep a hostile or runaway generation from exhausting the client.
const MAX_PATCHES = 4000
const MAX_ELEMENTS = 400
const MAX_PATCH_BYTES = 64 * 1024
const MAX_SPEC_DEPTH = 24
// Budgets on the *rendered* tree: a repeat over a long array multiplies a
// single element into thousands of nodes, which the element cap cannot see.
const MAX_EXPANDED_NODES = 5000
const MAX_REPEAT_ITEMS = 1000
const MAX_TOTAL_TEXT_BYTES = 512 * 1024
// Each block is a separate renderer with its own state store, so the number of
// blocks in one answer is capped too.
const MAX_BLOCKS = 12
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
    if (patch.path.startsWith(patch.from + '/')) return false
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

/** Validate the actual render tree, including relative repeats and named slots. */
export function isWithinGenUITreeBudget(
  spec: Spec,
  state: Spec['state'] = spec.state,
  allowIncomplete = false,
): boolean {
  const elements = spec.elements ?? {}
  const path = new Set<string>()
  let work = 0

  function visitChildren(
    children: unknown,
    depth: number,
    base?: string,
  ): boolean {
    if (children === undefined) return true
    if (!Array.isArray(children)) return allowIncomplete
    return children.every((child) =>
      typeof child === 'string' ? visit(child, depth, base) : allowIncomplete,
    )
  }

  function visit(key: string, depth: number, base?: string): boolean {
    if (++work > MAX_EXPANDED_NODES || path.has(key) || depth > MAX_SPEC_DEPTH)
      return false
    if (!Object.hasOwn(elements, key)) return true
    const element = elements[key]
    if (!element || typeof element !== 'object') return allowIncomplete
    path.add(key)
    if (element.repeat) {
      const source = element.repeat.statePath
      if (
        typeof source !== 'string' &&
        (!source || typeof source.$item !== 'string')
      ) {
        path.delete(key)
        return allowIncomplete
      }
      const pointer = resolveRepeatStatePath(element.repeat.statePath, base)
      const items =
        pointer === undefined ? undefined : getByPath(state, pointer)
      if (items != null && !Array.isArray(items) && !allowIncomplete)
        return false
      if (Array.isArray(items) && pointer !== undefined) {
        if (items.length > MAX_REPEAT_ITEMS) return false
        for (let index = 0; index < items.length; index += 1) {
          if (
            ++work > MAX_EXPANDED_NODES ||
            !visitChildren(
              element.children,
              depth + 1,
              resolveRepeatItemStatePath(pointer, index),
            )
          )
            return false
        }
      }
    } else if (!visitChildren(element.children, depth + 1, base)) {
      return false
    }
    for (const children of Object.values(element.slots ?? {})) {
      if (!visitChildren(children, depth + 1, base)) return false
    }
    path.delete(key)
    return true
  }

  return !spec.root || visit(spec.root, 1)
}

const WATCH_SAFE_ACTIONS = new Set(['setState'])

function isWatchPointer(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.length > 1024
  )
    return false
  return value
    .slice(1)
    .split('/')
    .every(
      (segment) =>
        /^(?:[a-zA-Z_$][a-zA-Z_$0-9-]*|0|[1-9][0-9]*)$/.test(segment) &&
        !FORBIDDEN_SEGMENTS.has(segment),
    )
}

function overlaps(left: string, right: string): boolean {
  return (
    left === right ||
    left.startsWith(right + '/') ||
    right.startsWith(left + '/')
  )
}

/** A watcher can write only to a literal path no watcher reads (including ancestors).
 * This preserves one-hop local responses without relying on effect or action ordering.
 */
export function sanitizeGenUIWatchers(spec: Spec): Spec {
  const elements = { ...spec.elements }
  const sources = new Set<string>()
  for (const element of Object.values(elements)) {
    for (const path of Object.keys(element?.watch ?? {})) {
      if (isWatchPointer(path)) sources.add(path)
    }
  }
  let budget = 24
  for (const [key, element] of Object.entries(elements)) {
    if (!element?.watch) continue
    const watch: NonNullable<UIElement['watch']> = {}
    for (const [path, binding] of Object.entries(element.watch)) {
      if (!isWatchPointer(path)) continue
      const entries = Array.isArray(binding) ? binding : [binding]
      const safe = entries.filter((entry) => {
        if (budget <= 0 || !entry || !WATCH_SAFE_ACTIONS.has(entry.action))
          return false
        const target = entry.params?.statePath
        if (
          !isWatchPointer(target) ||
          [...sources].some((source) => overlaps(source, target))
        )
          return false
        if ('onSuccess' in entry || 'onError' in entry || 'confirm' in entry)
          return false
        budget -= 1
        return true
      })
      if (safe.length > 0)
        watch[path] = Array.isArray(binding) ? safe : safe[0]!
    }
    elements[key] = {
      ...element,
      watch: Object.keys(watch).length ? watch : undefined,
    }
  }
  return { ...spec, elements }
}

type CompactCompiler = ReturnType<typeof createCompactGenUICompiler>

type BlockState = {
  compact: CompactCompiler | null
  id: string
  sourceStart: number | null
  sourceRange: SpecBlock['sourceRange']
  spec: Spec
  patchCount: number
  revision: number
  overflow: boolean
  closed: boolean
  attemptedSpec: boolean
  bodyLine: number
  protocolDiagnostics: Array<GenUIDiagnostic>
  /** Raw fence body, kept so unusable fences can fall back to prose. */
  raw: string
  /** Last validated streaming preview, never persisted as a final answer. */
  preview: { spec: Spec; revision: number } | null
  previewChecks: number
  checkedRevision: number
  /** Published snapshot, rebuilt only when the block actually changed. */
  published: SpecBlock | null
}

type Piece =
  | { kind: 'text'; id: string; text: string; part: number }
  | { kind: 'spec'; block: BlockState; part: number }

type PartState = {
  /** Text already fed to this part, so appends can be processed incrementally. */
  text: string
}

type CompactMarker = {
  chunks: Array<string>
  backticks: number
  trailingSpace: boolean
  length: number
}

function createCompactMarker(): CompactMarker {
  return { chunks: [], backticks: 0, trailingSpace: false, length: 0 }
}

type SplitterState = {
  legacyPatch: boolean
  parts: Array<PartState | undefined>
  pieces: Array<Piece>
  /** Provider metadata changes don't end a Markdown line. */
  line: string
  linePart: number | null
  lineOverflow: boolean
  /** Fence state is shared across parts: a fence may span content entries. */
  fence: 'spec' | 'genui' | null
  /** At compact line start, retain only a still-possible closing marker. */
  compactMarker: CompactMarker | null
  markdownFence: string | null
  nextRevision: (increment?: number) => number
  current: BlockState | null
  loose: BlockState | null
  blockCount: number
  textCount: number
  textBytes: number
  textOverflow: boolean
  offset: number
  lineStart: number
}

function isEmptySpec(spec: Spec): boolean {
  const root = spec.root
  return (
    typeof root !== 'string' ||
    !root ||
    !Object.hasOwn(spec.elements ?? {}, root)
  )
}

/**
 * Snapshot of a block for the renderer. Finished blocks keep the same object,
 * so React can skip re-rendering them while a later fence streams.
 */
const NO_DIAGNOSTICS: ReadonlyArray<GenUIDiagnostic> = []

function noteProtocolIssue(
  block: BlockState,
  code: GenUIDiagnosticCode,
  message: string,
): void {
  if (block.protocolDiagnostics.length >= 12) return
  block.protocolDiagnostics.push({ code, message, line: block.bodyLine })
}

function finishBlock(
  state: SplitterState,
  block: BlockState,
  unterminated = false,
): void {
  if (block.closed) return
  if (block.compact && !block.overflow) {
    const previousRevision = block.compact.revision
    block.compact.finish()
    syncCompact(state, block, block.compact, previousRevision)
    block.protocolDiagnostics.push(...block.compact.diagnostics.slice(0, 12))
  }
  if (unterminated && block.attemptedSpec && !block.overflow) {
    noteProtocolIssue(
      block,
      'unclosed_fence',
      'The response ended before closing this interface fence.',
    )
  }
  block.closed = true
  block.published = null
}

function snapshotSpec(spec: Spec): Spec {
  // The patch applier and compiler mutate their working trees; never hand
  // them to React. Derived graph metadata is immutable, and shared as-is.
  const graph = compactDerivedGraph(spec)
  if (!graph) return sanitizeGenUIWatchers(structuredClone(spec))
  const snapshot = { ...spec } as CompactSpec
  delete snapshot.compactDerived
  const published = sanitizeGenUIWatchers(
    structuredClone(snapshot),
  ) as CompactSpec
  published.compactDerived = graph
  return published
}

const MAX_PREVIEW_CHECKS = 24
const EAGER_PREVIEW_CHECKS = 8
const PREVIEW_REVISION_STEP = 16

function publishBlock(block: BlockState): SpecBlock {
  if (block.published) return block.published
  let spec: Spec | null = null
  let fallbackSpec: Spec | null = null
  let revision = block.revision
  let diagnostics = NO_DIAGNOSTICS
  let status: SpecBlock['status'] = block.closed ? 'committed' : 'streaming'
  if (block.overflow) {
    status = 'fallback'
  } else if (block.closed && block.attemptedSpec) {
    const candidate = snapshotSpec(block.spec)
    diagnostics = [
      ...block.protocolDiagnostics,
      ...validateCompletedGenUISpec(candidate),
    ]
    if (block.compact && diagnostics.length > 0) {
      // Never replay a stream-dependent preview as a completed answer. A
      // failed block has the same fallback after reload or composite chunks.
      status = 'fallback'
      fallbackSpec = isEmptySpec(candidate) ? null : candidate
    } else if (!isEmptySpec(candidate)) {
      // The legacy JSON Patch evaluation baseline deliberately stays intact.
      spec = candidate
    }
  } else if (block.compact) {
    const canCheck =
      block.previewChecks < MAX_PREVIEW_CHECKS &&
      block.revision !== block.checkedRevision &&
      (block.previewChecks < EAGER_PREVIEW_CHECKS ||
        block.revision - block.checkedRevision >= PREVIEW_REVISION_STEP)
    if (
      canCheck &&
      block.compact.diagnostics.length === 0 &&
      !isEmptySpec(block.spec)
    ) {
      block.previewChecks += 1
      block.checkedRevision = block.revision
      const candidate = snapshotSpec(block.spec)
      if (validateCompletedGenUISpec(candidate).length === 0) {
        block.preview = { spec: candidate, revision: block.revision }
      }
    }
    if (block.preview) {
      spec = block.preview.spec
      revision = block.preview.revision
    }
  } else if (!isEmptySpec(block.spec)) {
    spec = snapshotSpec(block.spec)
  }
  block.published = {
    id: block.id,
    sourceRange: block.sourceRange,
    revision,
    spec,
    status,
    fallbackSpec,
    streaming: !block.closed,
    overflow: block.overflow,
    diagnostics,
  }
  return block.published
}

function createBlock(
  id: string,
  format: 'spec' | 'genui' = 'spec',
): BlockState {
  const compact = format === 'genui' ? createCompactGenUICompiler() : null
  return {
    compact,
    id,
    sourceStart: null,
    sourceRange: null,
    spec: { root: '', elements: {} },
    patchCount: 0,
    revision: 0,
    overflow: false,
    closed: false,
    attemptedSpec: compact !== null,
    bodyLine: 0,
    protocolDiagnostics: [],
    raw: '',
    preview: null,
    previewChecks: 0,
    checkedRevision: -1,
    published: null,
  }
}

function fitsWireBudget(value: unknown): boolean {
  let remaining = MAX_TOTAL_TEXT_BYTES
  function visit(entry: unknown, depth: number): boolean {
    if (depth > 40 || (remaining -= 8) < 0) return false
    if (typeof entry === 'string') return (remaining -= entry.length) >= 0
    if (entry && typeof entry === 'object') {
      if (Array.isArray(entry) && entry.length > 5000) return false
      for (const key in entry) {
        if (!Object.hasOwn(entry, key)) continue
        if (
          FORBIDDEN_SEGMENTS.has(key) ||
          (remaining -= key.length) < 0 ||
          !visit((entry as Record<string, unknown>)[key], depth + 1)
        )
          return false
      }
    }
    return true
  }
  return visit(value, 0)
}

function applyBlockPatch(
  block: BlockState,
  patch: SpecStreamLine,
  nextRevision: () => number,
): void {
  if (block.overflow) return
  block.attemptedSpec = true
  block.patchCount += 1
  block.revision = nextRevision()
  if (
    typeof patch.op !== 'string' ||
    !ALLOWED_PATCH_OPS.has(patch.op) ||
    typeof patch.path !== 'string'
  ) {
    noteProtocolIssue(
      block,
      'malformed_patch',
      'Expected a supported patch operation and a string path.',
    )
    return
  }
  if (
    (patch.op === 'add' || patch.op === 'replace' || patch.op === 'test') &&
    !Object.hasOwn(patch, 'value')
  ) {
    noteProtocolIssue(
      block,
      'malformed_patch',
      'This patch is missing its value.',
    )
    return
  }
  if (
    (patch.op === 'copy' || patch.op === 'move') &&
    typeof patch.from !== 'string'
  ) {
    noteProtocolIssue(
      block,
      'malformed_patch',
      'This patch is missing its source path.',
    )
    return
  }
  if (block.patchCount > MAX_PATCHES || !isSafePatch(patch)) {
    block.overflow = true
    block.published = null
    return
  }
  try {
    if (
      (patch.op === 'copy' || patch.op === 'move') &&
      typeof patch.from === 'string'
    ) {
      const value = getByPath(block.spec, patch.from)
      if (value === undefined) {
        noteProtocolIssue(
          block,
          'malformed_patch',
          'The source path does not exist.',
        )
        return
      }
      if (patch.op === 'copy') {
        applySpecPatch(block.spec, {
          op: 'add',
          path: patch.path,
          value: structuredClone(value),
        })
      } else applySpecPatch(block.spec, patch)
    } else applySpecPatch(block.spec, patch)
  } catch {
    // Skip the malformed patch to keep the current interface renderable.
    noteProtocolIssue(
      block,
      'malformed_patch',
      'This patch could not be applied.',
    )
    return
  }
  const elementCount = Object.keys(block.spec.elements ?? {}).length
  if (
    elementCount > MAX_ELEMENTS ||
    !fitsWireBudget(block.spec) ||
    !isWithinGenUITreeBudget(block.spec, block.spec.state, true)
  ) {
    block.overflow = true
  }
  block.published = null
}

function pushText(state: SplitterState, part: number, line: string): void {
  state.textBytes += line.length + 1
  if (state.textBytes > MAX_TOTAL_TEXT_BYTES) {
    state.textOverflow = true
    return
  }
  const last = state.pieces.at(-1)
  if (last?.kind === 'text') {
    last.text += `${line}\n`
    return
  }
  state.textCount += 1
  state.pieces.push({
    kind: 'text',
    id: `text-${state.textCount}`,
    text: `${line}\n`,
    part,
  })
}

function openBlock(
  state: SplitterState,
  part: number,
  format: 'spec' | 'genui',
): void {
  state.fence = format
  state.compactMarker = format === 'genui' ? createCompactMarker() : null
  state.blockCount += 1
  if (state.blockCount > MAX_BLOCKS) {
    state.current = null
    return
  }
  const block = createBlock(`block-${state.blockCount}`, format)
  if (format === 'genui') block.sourceStart = state.offset
  state.current = block
  state.pieces.push({ kind: 'spec', block, part })
}

function ensureLooseBlock(state: SplitterState, part: number): BlockState {
  if (state.loose) return state.loose
  state.blockCount += 1
  const block = createBlock(`block-${state.blockCount}`)
  state.loose = block
  state.pieces.push({ kind: 'spec', block, part })
  return block
}

function syncCompact(
  state: SplitterState,
  block: BlockState,
  compiler: CompactCompiler,
  previousRevision: number,
): void {
  const changes = compiler.revision - previousRevision
  if (changes > 0) {
    block.spec = compiler.spec
    block.revision = state.nextRevision(changes)
    block.published = null
  }
  if (
    compiler.overflow ||
    (changes > 0 &&
      (Object.keys(block.spec.elements).length > MAX_ELEMENTS ||
        !fitsWireBudget(block.spec) ||
        !isWithinGenUITreeBudget(block.spec, block.spec.state, true)))
  ) {
    block.overflow = true
    block.published = null
  }
}

function pushCompact(state: SplitterState, delta: string): void {
  const block = state.current
  const compiler = block?.compact
  if (!block || !compiler || block.overflow || delta.length === 0) return
  const previousRevision = compiler.revision
  compiler.push(delta)
  syncCompact(state, block, compiler, previousRevision)
}

function scanCompactMarker(marker: CompactMarker, delta: string): boolean {
  if (marker.length + delta.length > MAX_PATCH_BYTES) return false
  for (const char of delta) {
    if (char === '`' && marker.backticks < 3 && !marker.trailingSpace) {
      marker.backticks += 1
    } else if (!char.trim()) {
      if (marker.backticks > 0) marker.trailingSpace = true
    } else {
      return false
    }
  }
  marker.length += delta.length
  if (delta.length > 0) marker.chunks.push(delta)
  return true
}

function processCompact(
  state: SplitterState,
  delta: string,
  terminator: '' | '\n' | 'eof',
): void {
  const marker = state.compactMarker
  if (marker !== null) {
    const stillPossible = scanCompactMarker(marker, delta)
    if (stillPossible && !terminator) return
    if (stillPossible && marker.backticks === 3) {
      if (state.current) {
        if (state.current.sourceStart !== null) {
          state.current.sourceRange = {
            start: state.current.sourceStart,
            end: state.lineStart,
          }
        }
        finishBlock(state, state.current)
      }
      state.current = null
      state.fence = null
      state.compactMarker = null
      return
    }
    // The line is body content. Release the withheld prefix exactly once.
    delta = marker.chunks.join('') + (stillPossible ? '' : delta)
    state.compactMarker = null
  }
  pushCompact(state, delta + (terminator === '\n' ? '\n' : ''))
  if (terminator === '\n') {
    state.compactMarker = createCompactMarker()
    if (state.current) state.current.bodyLine += 1
  }
}

function processLine(state: SplitterState, part: number, line: string): void {
  const trimmed = line.trim()
  if (state.markdownFence) {
    const marker = /^(?:`{3,}|~{3,})$/.exec(trimmed)?.[0]
    if (marker?.startsWith(state.markdownFence)) state.markdownFence = null
    pushText(state, part, line)
    return
  }
  if (
    !state.fence &&
    (trimmed === '```genui' || (state.legacyPatch && trimmed === '```spec'))
  ) {
    openBlock(state, part, trimmed === '```spec' ? 'spec' : 'genui')
    return
  }
  if (state.fence && trimmed === '```') {
    state.fence = null
    if (state.current) finishBlock(state, state.current)
    state.current = null
    return
  }
  if (state.fence) {
    const block = state.current
    if (!block || block.overflow) return
    block.bodyLine += 1
    const patch = parseSpecStreamLine(trimmed)
    if (patch) {
      applyBlockPatch(block, patch, state.nextRevision)
      return
    }
    if (trimmed) {
      if (trimmed.startsWith('{') && /["'](?:op|path)["']\s*:/.test(trimmed))
        block.attemptedSpec = true
      noteProtocolIssue(
        block,
        'malformed_patch',
        'This fence line is not a valid JSON patch.',
      )
      if (block.raw.length < MAX_PATCH_BYTES)
        block.raw += `${line.slice(0, MAX_PATCH_BYTES - block.raw.length)}\n`
    }
    return
  }
  const markdownMarker = /^(?:`{3,}|~{3,})/.exec(trimmed)?.[0]
  if (markdownMarker) {
    state.markdownFence = markdownMarker
    pushText(state, part, line)
    return
  }
  if (!trimmed) {
    pushText(state, part, '')
    return
  }
  // Legacy evaluation also covers models that omit the patch fence.
  const patch = state.legacyPatch ? parseSpecStreamLine(trimmed) : null
  if (patch) {
    const block = ensureLooseBlock(state, part)
    block.bodyLine += 1
    applyBlockPatch(block, patch, state.nextRevision)
    return
  }
  pushText(state, part, line)
}

function isPendingSpecMarker(line: string, legacyPatch: boolean): boolean {
  const trimmed = line.trim()
  return (
    trimmed.length > 0 &&
    ('```genui'.startsWith(trimmed) ||
      (legacyPatch && '```spec'.startsWith(trimmed)))
  )
}

function assemble(state: SplitterState): SplitAssistantTextResult {
  const segments: Array<AssistantSegment> = []
  const tail = state.line
  const pendingMarker =
    !state.fence &&
    !state.markdownFence &&
    isPendingSpecMarker(tail, state.legacyPatch)
  let hasSpec = pendingMarker
  let overflow = false
  const visibleTail =
    !state.fence &&
    !pendingMarker &&
    (!state.legacyPatch ||
      state.markdownFence ||
      !/^\s*\{\s*(?:"op"|"path")/.test(tail)) &&
    !state.textOverflow
      ? tail.slice(0, MAX_TOTAL_TEXT_BYTES - state.textBytes)
      : ''
  const last = state.pieces.at(-1)
  for (const piece of state.pieces) {
    if (piece.kind === 'text') {
      const text = (piece.text + (piece === last ? visibleTail : '')).replace(
        /\n+$/,
        '',
      )
      if (text.trim()) {
        segments.push({ kind: 'text', id: piece.id, text, part: piece.part })
      }
      continue
    }
    // A protocol fence takes the GenUI path even before there is a usable
    // tree. Raw structural text is not Markdown.
    hasSpec = true
    const blockState = piece.block
    if (
      !blockState.overflow &&
      blockState.closed &&
      !blockState.attemptedSpec &&
      isEmptySpec(blockState.spec) &&
      blockState.raw.trim()
    ) {
      segments.push({
        kind: 'text',
        id: `${blockState.id}-raw`,
        text: blockState.raw.replace(/\n+$/, ''),
        part: piece.part,
      })
      continue
    }
    const block = publishBlock(blockState)
    if (block.overflow) overflow = true
    if (!block.spec && !block.overflow && block.diagnostics.length === 0)
      continue
    segments.push({ kind: 'spec', part: piece.part, block })
  }
  const tailPart = state.linePart
  if (last?.kind !== 'text' && tailPart !== null && visibleTail.trim()) {
    segments.push({
      kind: 'text',
      id: `text-${state.textCount + 1}`,
      text: visibleTail,
      part: tailPart,
    })
  }
  return { segments, hasSpec, overflow }
}

function appendFragment(
  state: SplitterState,
  part: number,
  fragment: string,
  terminator: '' | '\n' | 'eof',
): void {
  state.offset += fragment.length + (terminator === '\n' ? 1 : 0)
  if (state.fence === 'genui') {
    processCompact(state, fragment, terminator)
    if (terminator) state.lineStart = state.offset
    return
  }
  if (fragment.length > 0) {
    state.linePart ??= part
    if (state.line.length + fragment.length > MAX_TOTAL_TEXT_BYTES) {
      state.lineOverflow = true
      state.line = ''
      state.textOverflow = true
      if (state.current) {
        state.current.overflow = true
        state.current.published = null
      }
    } else if (!state.lineOverflow) {
      state.line += fragment
    }
  }
  if (terminator) {
    const line = state.line
    const linePart = state.linePart ?? part
    const lineOverflow = state.lineOverflow
    state.line = ''
    state.linePart = null
    state.lineOverflow = false
    if (!lineOverflow && (line || terminator === '\n'))
      processLine(state, linePart, line)
    state.lineStart = state.offset
  }
}

function appendPartDelta(
  state: SplitterState,
  part: number,
  delta: string,
): void {
  let start = 0
  while (start < delta.length) {
    const newline = delta.indexOf('\n', start)
    if (newline === -1) {
      appendFragment(state, part, delta.slice(start), '')
      return
    }
    appendFragment(state, part, delta.slice(start, newline), '\n')
    start = newline + 1
  }
}

function createState(
  nextRevision: SplitterState['nextRevision'],
  legacyPatch: boolean,
): SplitterState {
  return {
    legacyPatch,
    parts: [],
    pieces: [],
    line: '',
    linePart: null,
    lineOverflow: false,
    fence: null,
    compactMarker: null,
    markdownFence: null,
    nextRevision,
    current: null,
    loose: null,
    blockCount: 0,
    textCount: 0,
    textBytes: 0,
    textOverflow: false,
    offset: 0,
    lineStart: 0,
  }
}

/**
 * Builds a streaming splitter. Each call only processes text appended since the
 * previous call, so a long answer costs nothing extra per render, and each
 * protocol fence becomes an independent block with its own tree and state.
 *
 * JSON Patch and prose retain their line semantics. Compact body bytes feed
 * the incremental compiler immediately once they cannot be a closing fence.
 */
export function createSpecSplitter({ legacyPatch = false } = {}): SpecSplitter {
  let revision = 0
  function nextRevision(increment = 1) {
    revision += increment
    return revision
  }
  let state = createState(nextRevision, legacyPatch)
  let ended = false

  function split(
    parts: ReadonlyArray<string>,
    final = false,
  ): SplitAssistantTextResult {
    if (
      (ended &&
        (!final ||
          parts.length !== state.parts.length ||
          state.parts.some((part, index) => part?.text !== parts[index]))) ||
      parts.length < state.parts.length ||
      state.parts.some(
        (part, index) =>
          part &&
          ((!parts[index]?.startsWith(part.text) &&
            parts[index] !== part.text) ||
            (index < state.parts.length - 1 && parts[index] !== part.text)),
      )
    ) {
      state = createState(nextRevision, legacyPatch)
      ended = false
    }
    if (ended) return assemble(state)
    for (let index = 0; index < parts.length; index += 1) {
      const text = typeof parts[index] === 'string' ? parts[index] : ''
      let part = state.parts[index]
      if (!part) {
        part = { text: '' }
        state.parts[index] = part
      }
      if (text.length > part.text.length) {
        appendPartDelta(state, index, text.slice(part.text.length))
        part.text = text
      }
    }
    if (final && parts.length > 0) {
      appendFragment(state, parts.length - 1, '', 'eof')
    }
    if (final && state.current) finishBlock(state, state.current, true)
    if (final && state.loose) finishBlock(state, state.loose)
    ended = final
    return assemble(state)
  }

  return { split }
}

/** One-shot split for callers that already have the whole answer. */
export function splitAssistantText(
  parts: ReadonlyArray<string>,
  options?: { legacyPatch?: boolean },
): SplitAssistantTextResult {
  return createSpecSplitter(options).split(parts, true)
}

/** True when the text contains at least one spec fence opener. Cheap pre-check. */
export function mayContainSpec(text: string): boolean {
  return text.includes('```genui')
}
