import {
  applySpecPatch,
  parseSpecStreamLine,
  type Spec,
  type SpecStreamLine,
  type UIElement,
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
  /** The block's own spec, or null while it has nothing renderable yet. */
  spec: Spec | null
  /** Patches can still arrive for this fence while the answer streams. */
  streaming: boolean
  /** The fence was refused (hostile, malformed or over budget) and is hidden. */
  overflow: boolean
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

type SpecGraph = {
  /** Deepest element path in the tree. */
  depth: number
  /** Nodes the renderer would mount once `repeat` is expanded. */
  expanded: number
  /** A child references one of its own ancestors, so the tree recurses. */
  cyclic: boolean
  /** Set when the walk had to stop early to stay bounded. */
  runaway: boolean
}

/** Resolve a JSON Pointer against the spec state (arrays supported). */
function readStatePointer(state: unknown, pointer: string): unknown {
  let current: unknown = state
  for (const segment of pointer.split('/').slice(1)) {
    if (current === null || typeof current !== 'object') return undefined
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~')
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

/**
 * How many times an element's children are repeated. `{ $item }` paths read an
 * array that only exists inside a parent's repeat scope, so they cannot be
 * sized here; the enclosing multiplier still accounts for them.
 */
function repeatFactor(element: UIElement | undefined, state: unknown): number {
  const statePath = element?.repeat?.statePath
  if (typeof statePath !== 'string') return 1
  const value = readStatePointer(state, statePath)
  if (!Array.isArray(value)) return 1
  return Math.max(1, Math.min(value.length, MAX_REPEAT_ITEMS))
}

/**
 * Measures the spec as a tree rather than as a key set: cycles are rejected
 * outright and budget checks count the nodes that would actually render, so a
 * small element map cannot expand into a pathological list.
 */
function measureSpecGraph(spec: Spec): SpecGraph {
  const elements = (spec.elements ?? {}) as Record<
    string,
    UIElement | undefined
  >
  const graph: SpecGraph = {
    depth: 0,
    expanded: 0,
    cyclic: false,
    runaway: false,
  }
  const path: Array<string> = []

  function walk(key: string, depth: number, multiplier: number) {
    if (graph.cyclic || graph.runaway) return
    if (path.includes(key)) {
      graph.cyclic = true
      return
    }
    const element = elements[key]
    if (!element) return
    graph.depth = Math.max(graph.depth, depth)
    if (depth > MAX_SPEC_DEPTH) return
    const scale = multiplier * repeatFactor(element, spec.state)
    graph.expanded += scale
    if (graph.expanded > MAX_EXPANDED_NODES) {
      graph.runaway = true
      return
    }
    path.push(key)
    const children = Array.isArray(element.children) ? element.children : []
    for (const child of children) {
      if (typeof child === 'string') walk(child, depth + 1, scale)
    }
    path.pop()
  }

  if (typeof spec.root === 'string' && spec.root) walk(spec.root, 1, 1)
  return graph
}

/** Actions a watcher may fire: local state edits only, never side effects. */
const WATCH_SAFE_ACTIONS = new Set(['setState', 'pushState', 'removeState'])

/**
 * Watchers fire automatically whenever watched state changes, so they must
 * never reach actions that leave the interface: `send_message` starts another
 * inference, `open_link` navigates, `copy_text` writes the clipboard. Those
 * stay bound to real user events (`on.press`), where intent is explicit.
 */
function sanitizeWatchActions(spec: Spec): void {
  const elements = (spec.elements ?? {}) as Record<
    string,
    UIElement | undefined
  >
  for (const element of Object.values(elements)) {
    if (!element?.watch) continue
    for (const [statePath, binding] of Object.entries(element.watch)) {
      const bindings = Array.isArray(binding) ? binding : [binding]
      const safe = bindings.filter((entry) =>
        WATCH_SAFE_ACTIONS.has(entry.action),
      )
      if (safe.length === bindings.length) continue
      if (safe.length === 0) {
        delete element.watch[statePath]
      } else {
        element.watch[statePath] = safe
      }
    }
    if (Object.keys(element.watch).length === 0) delete element.watch
  }
}

type BlockState = {
  id: string
  spec: Spec
  patchCount: number
  overflow: boolean
  closed: boolean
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
  current: BlockState | null
  loose: BlockState | null
  blockCount: number
  textBytes: number
  textOverflow: boolean
}

function isEmptySpec(spec: Spec): boolean {
  const root = spec.root
  return typeof root !== 'string' || !root || !spec.elements?.[root]
}

/**
 * Snapshot of a block for the renderer. Finished blocks keep the same object,
 * so React can skip re-rendering them while a later fence streams.
 */
function publishBlock(block: BlockState): SpecBlock {
  if (block.published) return block.published
  let spec: Spec | null = null
  if (!block.overflow) {
    // Watchers are re-sanitized here because patches can replace an element
    // wholesale after the fence was parsed.
    sanitizeWatchActions(block.spec)
    if (!isEmptySpec(block.spec)) {
      spec = {
        root: block.spec.root,
        elements: block.spec.elements ?? {},
        state: block.spec.state,
      }
    }
  }
  block.published = {
    id: block.id,
    spec,
    streaming: !block.closed,
    overflow: block.overflow,
  }
  return block.published
}

function createBlock(id: string): BlockState {
  return {
    id,
    spec: { root: '', elements: {} },
    patchCount: 0,
    overflow: false,
    closed: false,
    raw: '',
    published: null,
  }
}

function applyBlockPatch(block: BlockState, patch: SpecStreamLine): void {
  if (block.overflow) return
  block.patchCount += 1
  if (block.patchCount > MAX_PATCHES || !isSafePatch(patch)) {
    block.overflow = true
    block.published = null
    return
  }
  try {
    applySpecPatch(block.spec, patch)
  } catch {
    // A malformed patch must never break rendering; skip it.
    return
  }
  const elementCount = Object.keys(block.spec.elements ?? {}).length
  const graph = measureSpecGraph(block.spec)
  if (
    elementCount > MAX_ELEMENTS ||
    graph.cyclic ||
    graph.runaway ||
    graph.depth > MAX_SPEC_DEPTH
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
  block.closed = true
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
  if (!state.inFence && trimmed.startsWith('```spec')) {
    state.inFence = true
    openBlock(state, part)
    return
  }
  if (state.inFence && trimmed === '```') {
    state.inFence = false
    if (state.current) {
      state.current.closed = true
      state.current.published = null
    }
    state.current = null
    return
  }
  if (state.inFence) {
    // Inside a fence nothing is ever shown as prose: an unparseable or
    // half-written patch line is simply dropped.
    const patch = parseSpecStreamLine(trimmed)
    if (patch && state.current) {
      applyBlockPatch(state.current, patch)
      return
    }
    if (state.current && state.current.raw.length < MAX_PATCH_BYTES) {
      state.current.raw += `${line}\n`
    }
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
    applyBlockPatch(ensureLooseBlock(state, part), patch)
    return
  }
  pushText(state, part, line)
}

function assemble(state: SplitterState): SplitAssistantTextResult {
  const segments: Array<AssistantSegment> = []
  let hasSpec = false
  let overflow = false
  for (let index = 0; index < state.parts.length; index += 1) {
    const part = state.parts[index]
    if (!part) continue
    for (const piece of part.pieces) {
      if (piece.kind === 'text') {
        const text = piece.text.replace(/\n+$/, '')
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
      if (!block.spec && !block.overflow) continue
      segments.push({ kind: 'spec', part: index, block })
    }
  }
  return { segments, hasSpec, overflow }
}

function createState(): SplitterState {
  return {
    parts: [],
    inFence: false,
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
 * `final` releases the last unterminated line: while streaming, a partial line
 * is held back so half-written prose or JSON never renders.
 */
export function createSpecSplitter(): SpecSplitter {
  const state = createState()

  function split(
    parts: ReadonlyArray<string>,
    final = false,
  ): SplitAssistantTextResult {
    for (let index = 0; index < parts.length; index += 1) {
      const text = typeof parts[index] === 'string' ? parts[index] : ''
      let part = state.parts[index]
      // A part that shrank or changed identity means the caller switched to a
      // different message: reparse that part from scratch.
      if (!part || !text.startsWith(part.text)) {
        part = { text: '', buffer: '', pieces: [], textCount: 0 }
        state.parts[index] = part
      }
      const current: PartState = part
      if (text.length > current.text.length) {
        current.buffer += text.slice(current.text.length)
        current.text = text
      }
      const lines = current.buffer.split('\n')
      if (final) {
        current.buffer = ''
      } else {
        current.buffer = lines.pop() ?? ''
      }
      for (const line of lines) processLine(state, current, line)
      // A complete patch line (or fence marker) is applied as soon as it
      // arrives even without its newline; anything else waits, so a
      // half-written line never renders as prose. This runs after the
      // complete lines so a fence opener is always seen first.
      if (!final) {
        const tail = current.buffer.trim()
        if (tail && (tail.startsWith('```') || parseSpecStreamLine(tail))) {
          processLine(state, current, current.buffer)
          current.buffer = ''
        }
      }
    }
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
