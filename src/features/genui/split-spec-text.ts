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
import {
  validateCompletedGenUISpec,
  type GenUIDiagnostic,
  type GenUIDiagnosticCode,
} from './genui-validation.ts'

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
  | { kind: 'text'; id: string; text: string; part: number }
  | { kind: 'spec'; part: number; block: SpecBlock }

/**
 * One independent generated interface. An answer may contain several: each
 * fence is its own tree with its own root, elements and state, rendered at its
 * own position in the message.
 */
export type SpecBlock = {
  /** Stable for the life of the fence, so React state survives streaming. */
  id: string
  revision: number
  /** The block's own spec, or null while it has nothing renderable yet. */
  spec: Spec | null
  /** Patches can still arrive for this fence while the answer streams. */
  streaming: boolean
  /** The fence was refused (hostile, malformed or over budget) and is hidden. */
  overflow: boolean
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

type BlockState = {
  id: string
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
  /** Published snapshot, rebuilt only when the block actually changed. */
  published: SpecBlock | null
}

type Piece =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'spec'; block: BlockState }

type PartState = {
  /** Text already fed to this part, so appends can be processed incrementally. */
  text: string
  buffer: string
  pieces: Array<Piece>
  /** Number of prose pieces created so far, used for stable React keys. */
  textCount: number
}

type SplitterState = {
  parts: Array<PartState | undefined>
  /** Fence state is shared across parts: a fence may span content entries. */
  inFence: boolean
  markdownFence: string | null
  nextRevision: () => number
  current: BlockState | null
  loose: BlockState | null
  blockCount: number
  textBytes: number
  textOverflow: boolean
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

function finishBlock(block: BlockState, unterminated = false): void {
  if (block.closed) return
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

function publishBlock(block: BlockState): SpecBlock {
  if (block.published) return block.published
  let spec: Spec | null = null
  if (!block.overflow) {
    if (!isEmptySpec(block.spec)) {
      // The library's patch applier mutates nested objects. Never expose its
      // working tree to a mounted renderer or to state reconciliation.
      spec = sanitizeGenUIWatchers(structuredClone(block.spec))
    }
  }
  block.published = {
    id: block.id,
    revision: block.revision,
    spec,
    streaming: !block.closed,
    overflow: block.overflow,
    diagnostics:
      block.closed && !block.overflow && block.attemptedSpec
        ? [
            ...block.protocolDiagnostics,
            ...validateCompletedGenUISpec(spec ?? block.spec),
          ]
        : NO_DIAGNOSTICS,
  }
  return block.published
}

function createBlock(id: string): BlockState {
  return {
    id,
    spec: { root: '', elements: {} },
    patchCount: 0,
    revision: 0,
    overflow: false,
    closed: false,
    attemptedSpec: false,
    bodyLine: 0,
    protocolDiagnostics: [],
    raw: '',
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

function pushText(state: SplitterState, part: PartState, line: string): void {
  state.textBytes += line.length + 1
  if (state.textBytes > MAX_TOTAL_TEXT_BYTES) {
    state.textOverflow = true
    return
  }
  const last = part.pieces[part.pieces.length - 1]
  if (last && last.kind === 'text') {
    last.text += `${line}\n`
    return
  }
  part.textCount += 1
  part.pieces.push({
    kind: 'text',
    id: `text-${part.textCount}`,
    text: `${line}\n`,
  })
}

function openBlock(state: SplitterState, part: PartState): void {
  state.blockCount += 1
  if (state.blockCount > MAX_BLOCKS) {
    state.current = null
    return
  }
  const block = createBlock(`block-${state.blockCount}`)
  state.current = block
  part.pieces.push({ kind: 'spec', block })
}

function ensureLooseBlock(state: SplitterState, part: PartState): BlockState {
  if (state.loose) return state.loose
  state.blockCount += 1
  const block = createBlock(`block-${state.blockCount}`)
  state.loose = block
  part.pieces.push({ kind: 'spec', block })
  return block
}

function processLine(
  state: SplitterState,
  part: PartState,
  line: string,
): void {
  const trimmed = line.trim()
  if (state.markdownFence) {
    const marker = /^(?:`{3,}|~{3,})$/.exec(trimmed)?.[0]
    if (marker?.startsWith(state.markdownFence)) state.markdownFence = null
    pushText(state, part, line)
    return
  }
  if (!state.inFence && trimmed === '```spec') {
    state.inFence = true
    openBlock(state, part)
    return
  }
  if (state.inFence && trimmed === '```') {
    state.inFence = false
    if (state.current) finishBlock(state.current)
    state.current = null
    return
  }
  if (state.inFence) {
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
  // Patches outside a fence still render (models occasionally forget the
  // fence); anything else is prose.
  const patch = parseSpecStreamLine(trimmed)
  if (patch) {
    const block = ensureLooseBlock(state, part)
    block.bodyLine += 1
    applyBlockPatch(block, patch, state.nextRevision)
    return
  }
  pushText(state, part, line)
}

function isPendingSpecMarker(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.length > 0 && '```spec'.startsWith(trimmed)
}

function assemble(state: SplitterState): SplitAssistantTextResult {
  const segments: Array<AssistantSegment> = []
  let hasSpec = false
  let overflow = false
  for (let index = 0; index < state.parts.length; index += 1) {
    const part = state.parts[index]
    if (!part) continue
    const tail = index === state.parts.length - 1 ? part.buffer : ''
    const pendingMarker =
      !state.inFence && !state.markdownFence && isPendingSpecMarker(tail)
    hasSpec ||= pendingMarker
    const visibleTail =
      !state.inFence &&
      !pendingMarker &&
      (state.markdownFence || !/^\s*\{\s*(?:"op"|"path")/.test(tail)) &&
      !state.textOverflow
        ? tail.slice(0, MAX_TOTAL_TEXT_BYTES - state.textBytes)
        : ''
    const last = part.pieces.at(-1)
    for (const piece of part.pieces) {
      if (piece.kind === 'text') {
        const text = (piece.text + (piece === last ? visibleTail : '')).replace(
          /\n+$/,
          '',
        )
        if (!text.trim()) continue
        segments.push({ kind: 'text', id: piece.id, text, part: index })
        continue
      }
      // Any fence makes this the GenUI rendering path, even before its first
      // patch lands: that keeps raw patch lines out of the answer.
      hasSpec = true
      const blockState = piece.block
      // A closed fence that never produced a usable tree (the model wrote
      // prose or a code sample in a ```spec block) falls back to that text
      // instead of vanishing.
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
          part: index,
        })
        continue
      }
      const block = publishBlock(blockState)
      if (block.overflow) overflow = true
      // A refused block still gets a segment so the UI can say the interface
      // was dropped; an in-flight block with nothing to draw yet stays hidden.
      if (!block.spec && !block.overflow && block.diagnostics.length === 0)
        continue
      segments.push({ kind: 'spec', part: index, block })
    }
    if (last?.kind !== 'text' && visibleTail.trim()) {
      segments.push({
        kind: 'text',
        id: `text-${part.textCount + 1}`,
        text: visibleTail,
        part: index,
      })
    }
  }
  return { segments, hasSpec, overflow }
}

function createState(nextRevision: () => number): SplitterState {
  return {
    parts: [],
    inFence: false,
    markdownFence: null,
    nextRevision,
    current: null,
    loose: null,
    blockCount: 0,
    textBytes: 0,
    textOverflow: false,
  }
}

/**
 * Builds a streaming splitter. Each call only processes text appended since the
 * previous call, so a long answer costs nothing extra per render, and each
 * ```spec fence becomes an independent block with its own tree and state.
 *
 * Keep the last line uncommitted until its newline or EOF. Prose on that
 * line is previewed unless it might be a GenUI marker or patch.
 */
export function createSpecSplitter(): SpecSplitter {
  let revision = 0
  function nextRevision() {
    revision += 1
    return revision
  }
  let state = createState(nextRevision)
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
      state = createState(nextRevision)
      ended = false
    }
    if (ended) return assemble(state)
    for (let index = 0; index < parts.length; index += 1) {
      const text = typeof parts[index] === 'string' ? parts[index] : ''
      let part = state.parts[index]
      if (!part) {
        part = { text: '', buffer: '', pieces: [], textCount: 0 }
        state.parts[index] = part
      }
      const current: PartState = part
      if (text.length > current.text.length) {
        current.buffer += text.slice(current.text.length)
        current.text = text
      }
      const lines = current.buffer.split('\n')
      if (final || index < parts.length - 1) {
        if (lines.at(-1) === '') lines.pop()
        current.buffer = ''
      } else {
        current.buffer = lines.pop() ?? ''
      }
      for (const line of lines) processLine(state, current, line)
      if (current.buffer.length > MAX_TOTAL_TEXT_BYTES) {
        state.textOverflow = true
        if (state.current) {
          state.current.overflow = true
          state.current.published = null
        }
      }
    }
    if (final && state.current) finishBlock(state.current, true)
    if (final && state.loose) finishBlock(state.loose)
    ended = final
    return assemble(state)
  }

  return { split }
}

/** One-shot split for callers that already have the whole answer. */
export function splitAssistantText(
  parts: ReadonlyArray<string>,
): SplitAssistantTextResult {
  return createSpecSplitter().split(parts, true)
}

/** True when the text contains at least one spec fence opener. Cheap pre-check. */
export function mayContainSpec(text: string): boolean {
  return text.includes('```spec')
}
