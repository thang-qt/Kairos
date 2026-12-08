/**
 * Offline replica of the parser Kairos uses to turn an assistant answer into
 * rendered interfaces.
 *
 * The real path is `splitAssistantText` (src/features/genui/split-spec-text.ts)
 * plus `parseSpecStreamLine` / `applySpecPatch` from `@json-render/core`. This
 * module reproduces those rules closely enough that scoring a recorded answer
 * tells you what the renderer would have done: which fences became blocks,
 * which patch lines were dropped or refused, what tree each block yields, and
 * which budget `overflow` would have hidden it.
 *
 * Deliberate scope: parsing and structural integrity only. Props are not
 * validated against the catalog, and expressions are not evaluated — scoring
 * must stay deterministic, offline and dependency-free.
 */

/** Budgets copied from split-spec-text.ts. Keep these in sync with it. */
export const LIMITS = {
  maxPatches: 4000,
  maxElements: 400,
  maxPatchBytes: 64 * 1024,
  maxSpecDepth: 24,
  maxExpandedNodes: 5000,
  maxRepeatItems: 1000,
  maxBlocks: 12,
}

const ALLOWED_OPS = new Set([
  'add',
  'remove',
  'replace',
  'move',
  'copy',
  'test',
])
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])
const SPEC_PATH_RE = /^\/(root|elements|state)(\/|$)/

function unescapeJsonPointer(token) {
  return token.replace(/~1/g, '/').replace(/~0/g, '~')
}

function parseJsonPointer(pointer) {
  const raw = pointer.startsWith('/')
    ? pointer.slice(1).split('/')
    : pointer.split('/')
  return raw.map(unescapeJsonPointer)
}

function isNumericIndex(segment) {
  return /^\d+$/.test(segment)
}

function denseIndex(array, segment) {
  if (!isNumericIndex(segment)) return undefined
  const index = Number(segment)
  return index <= array.length ? index : undefined
}

function hasOwn(target, key) {
  return Object.prototype.hasOwnProperty.call(target, key)
}

/** JSON Pointer read, mirroring @json-render/core's getByPath. */
export function getByPath(object, pointer) {
  if (!pointer || pointer === '/') return object
  const segments = parseJsonPointer(pointer)
  let current = object
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      current = current[parseInt(segment, 10)]
    } else if (typeof current === 'object' && hasOwn(current, segment)) {
      current = current[segment]
    } else {
      return undefined
    }
  }
  return current
}

function setByPath(object, pointer, value) {
  const segments = parseJsonPointer(pointer)
  if (segments.length === 0 || segments.includes('__proto__')) return
  let current = object
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    const next = segments[index + 1]
    const nextIsNumeric =
      next !== undefined && (isNumericIndex(next) || next === '-')
    if (Array.isArray(current)) {
      const position = denseIndex(current, segment)
      if (position === undefined) return
      if (
        current[position] === undefined ||
        typeof current[position] !== 'object'
      ) {
        current[position] = nextIsNumeric ? [] : {}
      }
      current = current[position]
    } else {
      if (!hasOwn(current, segment) || typeof current[segment] !== 'object') {
        current[segment] = nextIsNumeric ? [] : {}
      }
      current = current[segment]
    }
  }
  const last = segments[segments.length - 1]
  if (Array.isArray(current)) {
    if (last === '-') {
      current.push(value)
    } else {
      const position = denseIndex(current, last)
      if (position !== undefined) current[position] = value
    }
  } else {
    current[last] = value
  }
}

function addByPath(object, pointer, value) {
  const segments = parseJsonPointer(pointer)
  if (segments.length === 0 || segments.includes('__proto__')) return
  let current = object
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    const next = segments[index + 1]
    const nextIsNumeric =
      next !== undefined && (isNumericIndex(next) || next === '-')
    if (Array.isArray(current)) {
      const position = denseIndex(current, segment)
      if (position === undefined) return
      if (
        current[position] === undefined ||
        typeof current[position] !== 'object'
      ) {
        current[position] = nextIsNumeric ? [] : {}
      }
      current = current[position]
    } else {
      if (!hasOwn(current, segment) || typeof current[segment] !== 'object') {
        current[segment] = nextIsNumeric ? [] : {}
      }
      current = current[segment]
    }
  }
  const last = segments[segments.length - 1]
  if (Array.isArray(current)) {
    if (last === '-') {
      current.push(value)
    } else {
      const position = denseIndex(current, last)
      if (position !== undefined) current.splice(position, 0, value)
    }
  } else {
    current[last] = value
  }
}

function removeByPath(object, pointer) {
  const segments = parseJsonPointer(pointer)
  if (segments.length === 0 || segments.includes('__proto__')) return
  let current = object
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    if (Array.isArray(current)) {
      const position = parseInt(segment, 10)
      if (
        current[position] === undefined ||
        typeof current[position] !== 'object'
      ) {
        return
      }
      current = current[position]
    } else {
      if (!hasOwn(current, segment) || typeof current[segment] !== 'object') {
        return
      }
      current = current[segment]
    }
  }
  const last = segments[segments.length - 1]
  if (Array.isArray(current)) {
    const position = parseInt(last, 10)
    if (position >= 0 && position < current.length) current.splice(position, 1)
  } else {
    delete current[last]
  }
}

function deepEqual(a, b) {
  if (a === b) return true
  if (a === null || b === null) return false
  if (typeof a !== typeof b) return false
  if (typeof a !== 'object') return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    return a.every(function sameItem(item, index) {
      return deepEqual(item, b[index])
    })
  }
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every(function sameValue(key) {
    return deepEqual(a[key], b[key])
  })
}

function applyStreamPatch(spec, patch) {
  switch (patch.op) {
    case 'add':
      addByPath(spec, patch.path, patch.value)
      break
    case 'replace':
      setByPath(spec, patch.path, patch.value)
      break
    case 'remove':
      removeByPath(spec, patch.path)
      break
    case 'move': {
      if (!patch.from) break
      const moved = getByPath(spec, patch.from)
      removeByPath(spec, patch.from)
      addByPath(spec, patch.path, moved)
      break
    }
    case 'copy': {
      if (!patch.from) break
      addByPath(spec, patch.path, getByPath(spec, patch.from))
      break
    }
    case 'test': {
      const actual = getByPath(spec, patch.path)
      if (!deepEqual(actual, patch.value)) {
        throw new Error(`test operation failed at "${patch.path}"`)
      }
      break
    }
    default:
      break
  }
  return spec
}

/**
 * parseSpecStreamLine: a line counts as a patch only when it is a JSON object
 * with a truthy `op` and a defined `path`.
 */
export function parseStreamLine(line) {
  const trimmed = line.trim()
  if (!trimmed || !trimmed.startsWith('{')) return null
  try {
    const patch = JSON.parse(trimmed)
    if (patch && patch.op && patch.path !== undefined) return patch
    return null
  } catch {
    return null
  }
}

/** isSafePatch: only the spec's own three top-level trees, never a prototype. */
export function checkPatchSafety(patch) {
  if (!patch || typeof patch !== 'object') {
    return { safe: false, reason: 'patch is not an object' }
  }
  if (typeof patch.op !== 'string' || !ALLOWED_OPS.has(patch.op)) {
    return {
      safe: false,
      reason: `op ${JSON.stringify(patch.op)} is not allowed`,
    }
  }
  if (typeof patch.path !== 'string') {
    return { safe: false, reason: 'path is missing or not a string' }
  }
  if (!SPEC_PATH_RE.test(patch.path)) {
    return {
      safe: false,
      reason: `path "${patch.path}" is outside /root, /elements and /state`,
    }
  }
  const segments = patch.path.split('/')
  const forbidden = segments.find(function isForbidden(segment) {
    return FORBIDDEN_SEGMENTS.has(segment)
  })
  if (forbidden) {
    return { safe: false, reason: `path segment "${forbidden}" is forbidden` }
  }
  if (typeof patch.from === 'string') {
    if (!SPEC_PATH_RE.test(patch.from)) {
      return {
        safe: false,
        reason: `from "${patch.from}" is outside /root, /elements and /state`,
      }
    }
    const fromForbidden = patch.from
      .split('/')
      .find(function isForbidden(segment) {
        return FORBIDDEN_SEGMENTS.has(segment)
      })
    if (fromForbidden) {
      return {
        safe: false,
        reason: `from segment "${fromForbidden}" is forbidden`,
      }
    }
  }
  if (patch.value !== undefined) {
    let size = 0
    try {
      size = JSON.stringify(patch.value).length
    } catch {
      return { safe: false, reason: 'value is not serialisable' }
    }
    if (size > LIMITS.maxPatchBytes) {
      return {
        safe: false,
        reason: `value is ${size} bytes, over the ${LIMITS.maxPatchBytes} byte patch cap`,
      }
    }
  }
  return { safe: true, reason: null }
}

function joinPointer(base, child) {
  return `${base === '/' ? '' : base}/${child.startsWith('/') ? child.slice(1) : child}`
}

/** Measure the same conservative render work as the browser validator. */
export function measureGraph(spec) {
  const elements = spec?.elements ?? {}
  const graph = {
    depth: 0,
    expanded: 0,
    cyclic: false,
    runaway: false,
    droppedAtDepth: false,
    invalid: false,
  }
  const path = new Set()

  function charge() {
    if (++graph.expanded > LIMITS.maxExpandedNodes) graph.runaway = true
    return !graph.runaway
  }

  function visitChildren(children, depth, base) {
    if (children === undefined) return
    if (!Array.isArray(children)) {
      graph.invalid = true
      return
    }
    for (const child of children) {
      if (typeof child !== 'string') {
        graph.invalid = true
        return
      }
      visit(child, depth, base)
      if (
        graph.runaway ||
        graph.cyclic ||
        graph.invalid ||
        graph.droppedAtDepth
      )
        return
    }
  }

  function visit(key, depth, base) {
    if (!charge()) return
    graph.depth = Math.max(graph.depth, depth)
    if (depth > LIMITS.maxSpecDepth) {
      graph.droppedAtDepth = true
      return
    }
    if (path.has(key)) {
      graph.cyclic = true
      return
    }
    if (!hasOwn(elements, key)) return
    const element = elements[key]
    if (!element || typeof element !== 'object') {
      graph.invalid = true
      return
    }
    path.add(key)
    if (element.repeat) {
      const source = element.repeat.statePath
      if (
        typeof source !== 'string' &&
        (!source || typeof source.$item !== 'string')
      ) {
        graph.invalid = true
        return
      }
      const pointer =
        typeof source === 'string'
          ? source
          : base === undefined
            ? undefined
            : ['', '/'].includes(source.$item)
              ? base
              : joinPointer(base, source.$item)
      const items =
        pointer === undefined ? undefined : getByPath(spec.state, pointer)
      if (items != null && !Array.isArray(items)) {
        graph.invalid = true
        return
      }
      if (items && pointer !== undefined) {
        if (items.length > LIMITS.maxRepeatItems) {
          graph.runaway = true
          return
        }
        for (let index = 0; index < items.length; index += 1) {
          if (!charge()) return
          visitChildren(
            element.children,
            depth + 1,
            joinPointer(pointer, String(index)),
          )
          if (
            graph.runaway ||
            graph.cyclic ||
            graph.invalid ||
            graph.droppedAtDepth
          )
            return
        }
      }
    } else {
      visitChildren(element.children, depth + 1, base)
    }
    if (
      !(graph.runaway || graph.cyclic || graph.invalid || graph.droppedAtDepth)
    ) {
      for (const children of Object.values(element.slots ?? {})) {
        visitChildren(children, depth + 1, base)
        if (
          graph.runaway ||
          graph.cyclic ||
          graph.invalid ||
          graph.droppedAtDepth
        )
          break
      }
    }
    path.delete(key)
  }
  if (typeof spec?.root === 'string' && spec.root) visit(spec.root, 1)
  return graph
}

/**
 * Walks a value and reports how it refers to the state model, how much of it is
 * derived ($computed/"expr") versus hardcoded, and every number it puts on
 * screen. Everything is counted in one pass so scoring stays linear.
 */
export function collectUsage(value) {
  const usage = {
    computed: 0,
    computedSources: [],
    stateRefs: 0,
    stateRefPaths: [],
    bindState: 0,
    bindStatePaths: [],
    bindItem: 0,
    itemRefs: 0,
    indexRefs: 0,
    templates: 0,
    repeats: 0,
    repeatStatePaths: [],
    literalNumbers: 0,
  }
  const stack = [value]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || node === undefined) continue
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item)
      continue
    }
    if (typeof node !== 'object') continue
    for (const [key, child] of Object.entries(node)) {
      if (key === '$computed') {
        usage.computed += 1
        const source =
          child && typeof child === 'object' ? child.args?.source : null
        if (typeof source === 'string') usage.computedSources.push(source)
      } else if (key === '$state') {
        usage.stateRefs += 1
        if (typeof child === 'string') usage.stateRefPaths.push(child)
      } else if (key === '$bindState') {
        usage.bindState += 1
        if (typeof child === 'string') usage.bindStatePaths.push(child)
      } else if (key === '$bindItem') {
        usage.bindItem += 1
      } else if (key === '$item') {
        usage.itemRefs += 1
      } else if (key === '$index') {
        usage.indexRefs += 1
      } else if (key === '$template') {
        usage.templates += 1
      } else if (key === 'repeat' && child && typeof child === 'object') {
        usage.repeats += 1
        if (typeof child.statePath === 'string') {
          usage.repeatStatePaths.push(child.statePath)
        }
      } else if (typeof child === 'number') {
        usage.literalNumbers += 1
      }
      stack.push(child)
    }
  }
  return usage
}

function createBlock(index, fenced, lineStart, id) {
  return {
    id,
    index,
    fenced,
    lineStart,
    patchCount: 0,
    appliedCount: 0,
    dropped: [],
    overflow: null,
    closed: fenced ? false : true,
    spec: { root: '', elements: {} },
  }
}

/**
 * Parses an answer into ordered prose segments and spec blocks, mirroring
 * `splitAssistantText`'s segmentation (including the single "loose" block that
 * collects patches written outside a fence).
 */
export function parseAnswer(text) {
  const answer = typeof text === 'string' ? text : ''
  const pieces = []
  const state = {
    inFence: false,
    current: null,
    loose: null,
    blockCount: 0,
    droppedFences: 0,
    textBytes: 0,
  }

  function pushText(line) {
    state.textBytes += line.length + 1
    const last = pieces[pieces.length - 1]
    if (last && last.kind === 'text') {
      last.text += `${line}\n`
      return
    }
    pieces.push({ kind: 'text', text: `${line}\n` })
  }

  function applyPatch(block, patch, lineNumber) {
    // A refused block ignores every later patch, exactly like the client.
    if (block.overflow) return
    block.patchCount += 1
    if (block.patchCount > LIMITS.maxPatches) {
      block.overflow = {
        reason: 'patch_budget',
        detail: `block exceeded ${LIMITS.maxPatches} patches`,
      }
      return
    }
    const safety = checkPatchSafety(patch)
    if (!safety.safe) {
      block.overflow = { reason: 'unsafe_patch', detail: safety.reason }
      return
    }
    try {
      applyStreamPatch(block.spec, patch)
      block.appliedCount += 1
    } catch (error) {
      block.dropped.push({
        line: lineNumber,
        code: 'spec_error',
        message: error.message,
      })
      return
    }
    const elementCount = Object.keys(block.spec.elements ?? {}).length
    const graph = measureGraph(block.spec)
    if (elementCount > LIMITS.maxElements) {
      block.overflow = {
        reason: 'element_budget',
        detail: `${elementCount} elements exceeds the ${LIMITS.maxElements} element cap`,
      }
    } else if (graph.cyclic) {
      block.overflow = {
        reason: 'cyclic_children',
        detail: 'a child references one of its own ancestors',
      }
    } else if (graph.invalid) {
      block.overflow = {
        reason: 'invalid_tree',
        detail: 'a child list or repeat source is not renderable',
      }
    } else if (graph.runaway) {
      block.overflow = {
        reason: 'expanded_budget',
        detail: `render work exceeds ${LIMITS.maxExpandedNodes} nodes or ${LIMITS.maxRepeatItems} items per repeat`,
      }
    } else if (graph.depth > LIMITS.maxSpecDepth) {
      block.overflow = {
        reason: 'depth_budget',
        detail: `tree depth ${graph.depth} exceeds ${LIMITS.maxSpecDepth}`,
      }
    }
  }

  function openBlock(lineNumber) {
    state.inFence = true
    state.blockCount += 1
    if (state.blockCount > LIMITS.maxBlocks) {
      state.droppedFences += 1
      state.current = null
      return
    }
    const block = createBlock(
      pieces.length,
      true,
      lineNumber,
      `block-${state.blockCount}`,
    )
    state.current = block
    pieces.push({ kind: 'block', block })
  }

  function ensureLooseBlock() {
    if (state.loose) return state.loose
    state.blockCount += 1
    const block = createBlock(
      pieces.length,
      false,
      0,
      `block-${state.blockCount}`,
    )
    state.loose = block
    pieces.push({ kind: 'block', block })
    return block
  }

  const lines = answer.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const lineNumber = index + 1
    const trimmed = line.trim()
    if (!state.inFence && trimmed === '```spec') {
      openBlock(lineNumber)
      continue
    }
    if (state.inFence && trimmed === '```') {
      state.inFence = false
      if (state.current) state.current.closed = true
      state.current = null
      continue
    }
    if (state.inFence) {
      const patch = parseStreamLine(trimmed)
      if (patch && state.current) {
        applyPatch(state.current, patch, lineNumber)
        continue
      }
      if (!patch && trimmed && state.current) {
        state.current.dropped.push({
          line: lineNumber,
          code: trimmed.startsWith('{') ? 'invalid_json' : 'not_a_patch',
          message: `line inside the fence was dropped: ${trimmed.slice(0, 120)}`,
        })
      }
      continue
    }
    if (!trimmed) {
      pushText('')
      continue
    }
    const loosePatch = parseStreamLine(trimmed)
    if (loosePatch) {
      applyPatch(ensureLooseBlock(), loosePatch, lineNumber)
      continue
    }
    pushText(line)
  }

  // The answer has stopped streaming: an unterminated fence is scored as-is.
  const segments = []
  for (const piece of pieces) {
    if (piece.kind === 'text') {
      const trimmed = piece.text.replace(/\n+$/, '')
      if (!trimmed.trim()) continue
      segments.push({ kind: 'text', text: trimmed })
      continue
    }
    segments.push({ kind: 'block', block: piece.block })
  }
  return {
    segments,
    blocks: segments
      .filter(function isBlock(segment) {
        return segment.kind === 'block'
      })
      .map(function toBlock(segment) {
        return segment.block
      }),
    droppedFences: state.droppedFences,
    unterminatedFence: state.inFence,
  }
}

/**
 * Structural facts about one block: the things that decide whether the renderer
 * would draw a tree at all.
 */
export function analyseBlock(block) {
  const spec = block.spec ?? {}
  const elements =
    spec.elements &&
    typeof spec.elements === 'object' &&
    !Array.isArray(spec.elements)
      ? spec.elements
      : {}
  const keys = Object.keys(elements)
  const rootIsString = typeof spec.root === 'string' && spec.root !== ''
  const rootElement = rootIsString ? elements[spec.root] : undefined
  const rootExists = Boolean(rootElement && typeof rootElement === 'object')
  const graph = measureGraph(spec)

  const missingChildKeys = []
  const seenMissing = new Set()
  const elementTypes = {}
  let childRefCount = 0
  for (const [key, element] of Object.entries(elements)) {
    if (!element || typeof element !== 'object') continue
    const type = typeof element.type === 'string' ? element.type : '(untyped)'
    elementTypes[type] = (elementTypes[type] ?? 0) + 1
    const children = Array.isArray(element.children) ? element.children : []
    for (const child of children) {
      if (typeof child !== 'string') continue
      childRefCount += 1
      if (!Object.prototype.hasOwnProperty.call(elements, child)) {
        if (!seenMissing.has(child) && missingChildKeys.length < 20) {
          missingChildKeys.push({ element: key, child })
        }
        seenMissing.add(child)
      }
    }
  }

  const stateIsObject =
    spec.state !== null &&
    typeof spec.state === 'object' &&
    !Array.isArray(spec.state)
  const stateKeys = stateIsObject ? Object.keys(spec.state) : []
  const stateArraySizes = {}
  if (stateIsObject) {
    for (const [key, value] of Object.entries(spec.state)) {
      if (Array.isArray(value)) stateArraySizes[key] = value.length
    }
  }

  const stateUsage = collectUsage(spec.state ?? {})
  const treeUsage = collectUsage({
    root: spec.root,
    elements,
  })

  const emptyRepeatSources = []
  for (const statePath of new Set(treeUsage.repeatStatePaths)) {
    const value = getByPath(spec.state ?? {}, statePath)
    if (Array.isArray(value) && value.length === 0)
      emptyRepeatSources.push(statePath)
    else if (value === undefined)
      emptyRepeatSources.push(`${statePath} (missing)`)
  }

  return {
    rootIsString,
    root: typeof spec.root === 'string' ? spec.root : null,
    rootExists,
    elementCount: keys.length,
    elementKeys: keys.slice(0, 40),
    elementTypes,
    childRefCount,
    missingChildKeys,
    depth: graph.depth,
    expandedNodes: graph.expanded,
    cyclic: graph.cyclic,
    runaway: graph.runaway,
    depthExceeded: graph.depth > LIMITS.maxSpecDepth,
    elementCapExceeded: keys.length > LIMITS.maxElements,
    stateIsObject,
    stateKeys,
    stateArraySizes,
    stateDefined: stateKeys.length > 0,
    emptyRepeatSources: Array.from(new Set(emptyRepeatSources)),
    usage: {
      computed: treeUsage.computed,
      computedSources: treeUsage.computedSources.slice(0, 5),
      stateRefs: treeUsage.stateRefs,
      stateRefPaths: Array.from(new Set(treeUsage.stateRefPaths)).slice(0, 20),
      bindState: treeUsage.bindState,
      bindStatePaths: Array.from(new Set(treeUsage.bindStatePaths)).slice(
        0,
        20,
      ),
      bindItem: treeUsage.bindItem,
      itemRefs: treeUsage.itemRefs,
      indexRefs: treeUsage.indexRefs,
      templates: treeUsage.templates,
      repeats: treeUsage.repeats,
      repeatStatePaths: Array.from(new Set(treeUsage.repeatStatePaths)),
      literalNumbers: treeUsage.literalNumbers,
      stateLiteralNumbers: stateUsage.literalNumbers,
    },
  }
}
