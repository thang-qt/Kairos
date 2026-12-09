import type { UIElement, VisibilityCondition } from '@json-render/core'
import { genuiCatalog } from './catalog.ts'
import {
  COMPACT_DERIVED_FUNCTION,
  MAX_DERIVED_DEPTH,
  MAX_DERIVED_EDGES,
  MAX_DERIVED_NODES,
  type CompactSpec,
  type DerivedNode,
} from './genui-derived.ts'
import { expressionDependencies } from './genui-expressions.ts'
import type { GenUIDiagnostic } from './genui-validation.ts'

const MAX_SOURCE = 64 * 1024
const MAX_TAG = 16 * 1024
const MAX_TAGS = 800
const MAX_ELEMENTS = 200
const MAX_DEPTH = 20
const MAX_DECLARATIONS = MAX_DERIVED_NODES
const MAX_EXPRESSIONS = 100
const MAX_DIAGNOSTICS = 12
const forbidden = new Set(['__proto__', 'constructor', 'prototype'])
const identifier = /^[A-Za-z_$][\w$]*$/
const explicitId = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const pathPattern = '[A-Za-z_$][\\w$]*(?:\\.(?:[A-Za-z_$][\\w$]*|0|[1-9]\\d*))*'

const bindings = {
  TextInput: 'value',
  Textarea: 'value',
  Slider: 'value',
  Select: 'value',
  Checkbox: 'checked',
  Switch: 'checked',
  RadioGroup: 'value',
} as const

type Attribute = { kind: 'quoted' | 'expression'; text: string }
type Tag = {
  name: string
  closing: boolean
  empty: boolean
  attrs: Map<string, Attribute>
}
type Frame = { name: string; key: string; slot?: string; repeat: boolean }
type Ref = { $state: string } | { $item: string } | { $index: true }
type Computed = {
  $computed: typeof COMPACT_DERIVED_FUNCTION
  args: Record<string, unknown>
}
type Definition = { text: string; line: number }

export type CompactGenUICompiler = {
  readonly spec: CompactSpec
  readonly diagnostics: GenUIDiagnostic[]
  readonly revision: number
  readonly overflow: boolean
  push: (delta: string) => void
  finish: () => void
}

class CompactIssue extends Error {
  readonly code: GenUIDiagnostic['code']

  constructor(code: GenUIDiagnostic['code'], message: string) {
    super(message)
    this.code = code
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeAttribute(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (entity, name: string) =>
    Object.hasOwn(ENTITIES, name) ? ENTITIES[name]! : entity,
  )
}

function skipSpace(value: string, start: number): number {
  let p = start
  while (p < value.length && /\s/.test(value[p]!)) p += 1
  return p
}

function scanExpression(value: string, start: number): number {
  let depth = 1
  let quote = ''
  for (let p = start; p < value.length; p += 1) {
    const char = value[p]!
    if (quote) {
      if (char === '\\') p += 1
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '{') depth += 1
    else if (char === '}' && --depth === 0) return p
  }
  return -1
}

function readTag(source: string): Tag | null {
  const match = /^<(\/?)([A-Za-z][A-Za-z0-9]*)/.exec(source)
  if (!match) return null
  const closing = match[1] === '/'
  const name = match[2]!
  const attrs = new Map<string, Attribute>()
  let p = match[0].length
  while (p < source.length) {
    const next = skipSpace(source, p)
    if (source[next] === '>' && next === source.length - 1)
      return { name, closing, empty: false, attrs }
    if (!closing && source.slice(next) === '/>')
      return { name, closing, empty: true, attrs }
    if (closing || next === p || attrs.size >= 32) return null
    const attr = /^[A-Za-z_][\w-]*/.exec(source.slice(next))?.[0]
    if (!attr || attrs.has(attr) || forbidden.has(attr)) return null
    p = skipSpace(source, next + attr.length)
    if (source[p] !== '=') return null
    p = skipSpace(source, p + 1)
    const start = source[p]
    if (start === '{') {
      const end = scanExpression(source, p + 1)
      if (end === -1) return null
      attrs.set(attr, {
        kind: 'expression',
        text: source.slice(p + 1, end).trim(),
      })
      p = end + 1
    } else if (start === '"' || start === "'") {
      const end = source.indexOf(start, p + 1)
      if (end === -1) return null
      attrs.set(attr, {
        kind: 'quoted',
        text: decodeAttribute(source.slice(p + 1, end)),
      })
      p = end + 1
    } else return null
  }
  return null
}

function attrText(entry: Attribute | undefined): string | undefined {
  return entry?.kind === 'quoted' ? entry.text : undefined
}

function parseLiteral(entry: Attribute): unknown {
  if (entry.kind === 'quoted') {
    // Quoted initial values use intuitive scalar spellings; braces contain JSON.
    if (!/^(?:-?\d|true$|false$|null$)/.test(entry.text)) return entry.text
    try {
      return JSON.parse(entry.text) as unknown
    } catch {
      return entry.text
    }
  }
  return JSON.parse(entry.text) as unknown
}

function isBoundedPlainData(value: unknown): boolean {
  let nodes = 1500
  function inspect(data: unknown, depth: number): boolean {
    if (--nodes < 0 || depth > 12) return false
    if (typeof data === 'number') return Number.isFinite(data)
    if (typeof data === 'string') return data.length <= 8000
    if (typeof data !== 'object' || data === null) return true
    if (Array.isArray(data))
      return (
        data.length <= 100 && data.every((item) => inspect(item, depth + 1))
      )
    return Object.entries(data).every(
      ([key, item]) =>
        !key.startsWith('$') && !forbidden.has(key) && inspect(item, depth + 1),
    )
  }
  return inspect(value, 0)
}

function isComponent(
  name: string,
): name is keyof typeof genuiCatalog.data.components {
  return Object.hasOwn(genuiCatalog.data.components, name)
}

export function createCompactGenUICompiler(): CompactGenUICompiler {
  const spec: CompactSpec = { root: '', state: {}, elements: {} }
  const diagnostics: GenUIDiagnostic[] = []
  const frames: Frame[] = []
  const defined = new Map<string, Definition>()
  const ignored: string[] = []
  let sourceSize = 0
  let tag = ''
  let quote = ''
  let braceDepth = 0
  let escaped = false
  let line = 1
  let tagLine = 1
  let tags = 0
  let elements = 0
  let expressions = 0
  let revision = 0
  let overflow = false
  let finished = false
  let visualStarted = false
  let derivedCompiled = false
  let unexpectedText = false

  function note(
    code: GenUIDiagnostic['code'],
    message: string,
    at = tagLine,
  ): void {
    if (diagnostics.length < MAX_DIAGNOSTICS)
      diagnostics.push({ code, message, line: at })
  }

  function noteError(error: unknown, fallback: string): void {
    if (overflow) return
    note(
      error instanceof CompactIssue ? error.code : 'invalid_value',
      error instanceof Error ? error.message : fallback,
    )
  }

  function refuse(reason: string): void {
    if (diagnostics.length >= MAX_DIAGNOSTICS) diagnostics.pop()
    note('validation_budget', reason)
    overflow = true
    revision += 1
  }

  function ref(path: string, repeat: boolean): Ref {
    const parts = path.split('.')
    if (
      !new RegExp(`^${pathPattern}$`).test(path) ||
      parts.some((part) => forbidden.has(part))
    )
      throw new CompactIssue(
        'invalid_binding',
        'Use a declared state name and a safe dotted field path.',
      )
    const [name, ...rest] = parts
    if (name === 'item' && repeat) return { $item: rest.join('/') }
    if (name === 'index' && repeat && !rest.length) return { $index: true }
    if (!Object.hasOwn(spec.state!, name!))
      throw new CompactIssue('missing_state', `Unknown state name: ${name}.`)
    return { $state: '/' + parts.join('/') }
  }

  function compileDerivedGraph(): void {
    if (derivedCompiled) return
    derivedCompiled = true
    const graph: Record<string, DerivedNode> = Object.create(null)
    const visited = new Map<string, number>()
    const rejected = new Set<string>()
    let edges = 0

    function visit(name: string): number {
      const prior = visited.get(name)
      if (prior === -1)
        throw new CompactIssue(
          'invalid_state',
          `Cyclic derived value: ${name}.`,
        )
      if (prior !== undefined) return prior
      if (rejected.has(name))
        throw new CompactIssue(
          'invalid_state',
          `Invalid derived value: ${name}.`,
        )
      visited.set(name, -1)
      const def = defined.get(name)!
      try {
        const parsed = expressionDependencies(def.text)
        if (!parsed.ok)
          throw new CompactIssue(
            parsed.diagnostic.code,
            parsed.diagnostic.message,
          )
        edges += parsed.names.length
        if (edges > MAX_DERIVED_EDGES) {
          refuse('The compact derived dependency graph has too many edges.')
          throw new Error('Dependency graph budget exceeded.')
        }
        const inputs: Array<string> = []
        const dependencies: Array<string> = []
        let depth = 1
        for (const dep of parsed.names) {
          if (defined.has(dep)) {
            dependencies.push(dep)
            depth = Math.max(depth, visit(dep) + 1)
          } else {
            ref(dep, false)
            inputs.push(dep)
          }
        }
        if (depth > MAX_DERIVED_DEPTH)
          throw new CompactIssue(
            'budget_exceeded',
            'The compact derived dependency chain is too deep.',
          )
        graph[name] = Object.freeze({
          source: parsed.source,
          inputs: Object.freeze(inputs),
          dependencies: Object.freeze(dependencies),
        })
        visited.set(name, depth)
        return depth
      } catch (error) {
        visited.delete(name)
        rejected.add(name)
        if (error instanceof CompactIssue && !overflow)
          note(error.code, error.message, def.line)
        throw error
      }
    }

    for (const name of defined.keys()) {
      if (overflow) return
      if (rejected.has(name)) continue
      try {
        visit(name)
      } catch {
        /* Reported at the relevant declaration. */
      }
    }
    if (!overflow) {
      spec.compactDerived = Object.freeze(graph)
      revision += 1
    }
  }

  function derivedReference(name: string) {
    if (!Object.hasOwn(spec.compactDerived ?? {}, name))
      throw new CompactIssue('invalid_state', `Invalid derived value: ${name}.`)
    return { $computed: COMPACT_DERIVED_FUNCTION, args: { name } }
  }

  function lowerExpression(text: string, repeat: boolean): Computed {
    if (++expressions > MAX_EXPRESSIONS) {
      refuse('This interface has too many inline expressions.')
      throw new Error('Expression budget exceeded.')
    }
    const parsed = expressionDependencies(text)
    if (!parsed.ok)
      throw new CompactIssue(parsed.diagnostic.code, parsed.diagnostic.message)
    const args: Record<string, unknown> = { source: parsed.source }
    for (const name of parsed.names) {
      if (forbidden.has(name) || name === 'source')
        throw new Error('This expression name is reserved.')
      if (defined.has(name)) continue
      // State is read on demand by the interpreter. Only repeat bindings
      // need the renderer's active item/index context in the wire descriptor.
      const reference = ref(name, repeat)
      if (!('$state' in reference)) args[name] = reference
    }
    return { $computed: COMPACT_DERIVED_FUNCTION, args }
  }

  function property(
    value: Attribute,
    repeat: boolean,
    schema: { safeParse: (value: unknown) => { success: boolean } },
  ): unknown {
    if (value.kind === 'expression') return lowerExpression(value.text, repeat)
    if (value.text.startsWith('@')) {
      const path = value.text.slice(1)
      return defined.has(path) ? derivedReference(path) : ref(path, repeat)
    }
    if (schema.safeParse(value.text).success) return value.text
    const scalar = parseLiteral(value)
    return schema.safeParse(scalar).success ? scalar : value.text
  }

  function visibility(value: Attribute, repeat: boolean): VisibilityCondition {
    const text = value.text.replace(/^@/, '').trim()
    if (text === 'true' || text === 'false') return text === 'true'
    const test = new RegExp(
      `^(!?)\\s*(${pathPattern})(?:\\s*(===|!==|==|!=|<=|>=|<|>)\\s*(.+))?$`,
    ).exec(text)
    if (!test)
      throw new Error('when expects one state flag or a basic comparison.')
    const [, negate, left, operator, right] = test
    const anchor = ref(left!, repeat)
    if (!operator) return negate ? { ...anchor, not: true } : anchor
    if (negate)
      throw new Error('Use an explicit comparison without a leading negation.')
    const names = {
      '===': 'eq',
      '==': 'eq',
      '!==': 'neq',
      '!=': 'neq',
      '>': 'gt',
      '>=': 'gte',
      '<': 'lt',
      '<=': 'lte',
    } as const
    const op = names[operator as keyof typeof names]
    let rhs: unknown
    try {
      rhs = JSON.parse(right!) as unknown
      if (rhs !== null && !['number', 'string', 'boolean'].includes(typeof rhs))
        throw new Error()
      if (typeof rhs === 'number' && !Number.isFinite(rhs)) throw new Error()
    } catch {
      const other = ref(right!, repeat)
      if (!('$state' in other))
        throw new Error(
          'when can compare to a JSON scalar or another named state value.',
        )
      rhs = other
    }
    if (
      op !== 'eq' &&
      op !== 'neq' &&
      typeof rhs !== 'number' &&
      !(rhs && typeof rhs === 'object' && '$state' in rhs)
    )
      throw new Error('Ordered comparisons require a number.')
    return { ...anchor, [op]: rhs }
  }

  function append(
    key: string,
    element: UIElement,
    parent: Frame | undefined,
  ): void {
    spec.elements[key] = element
    if (!parent) spec.root = key
    else {
      const target = spec.elements[parent.key]!
      if (parent.slot) {
        target.slots ??= {}
        ;(target.slots[parent.slot] ??= []).push(key)
      } else (target.children ??= []).push(key)
    }
    revision += 1
  }

  function declarations(entry: Tag): void {
    const { name, attrs, empty } = entry
    if (!empty || frames.length !== 1 || visualStarted)
      throw new Error(
        'State and Derived are self-closing declarations before the visual tree.',
      )
    const key = attrText(attrs.get('name'))
    if (
      !key ||
      !identifier.test(key) ||
      forbidden.has(key) ||
      ['source', 'item', 'index', 'true', 'false', 'null'].includes(key)
    )
      throw new Error('A declaration needs a nonreserved state name.')
    if (Object.hasOwn(spec.state!, key) || defined.has(key))
      throw new Error('Duplicate state or derived name.')
    if (Object.keys(spec.state!).length + defined.size >= MAX_DECLARATIONS) {
      refuse('Too many state declarations in this interface.')
      return
    }
    if (name === 'Derived') {
      const expr = attrs.get('expr')
      if (!expr?.text || attrs.size !== 2)
        throw new Error('Derived expects name and expr.')
      defined.set(key, { text: expr.text, line: tagLine })
    } else {
      const initial = attrs.get('initial')
      if (!initial || attrs.size !== 2)
        throw new Error('State expects name and initial.')
      const value = parseLiteral(initial)
      if (!isBoundedPlainData(value))
        throw new Error('State must contain bounded plain JSON data.')
      spec.state![key] = value
      revision += 1
    }
  }

  function consumeTag(value: string): void {
    if (++tags > MAX_TAGS) {
      refuse('Too many tags in this interface.')
      return
    }
    const entry = readTag(value)
    if (!entry) {
      note('invalid_syntax', 'Malformed component tag or attribute.')
      return
    }
    const { name, attrs, closing, empty } = entry
    if (ignored.length) {
      if (closing && ignored.at(-1) === name) ignored.pop()
      else if (!empty && !closing) {
        if (ignored.length + frames.length >= MAX_DEPTH)
          refuse('The interface is nested too deeply.')
        else ignored.push(name)
      }
      return
    }
    const parent = frames.at(-1)
    if (closing) {
      if (parent?.name !== name) {
        note('invalid_syntax', `Unexpected closing tag: ${name}.`)
      } else frames.pop()
      return
    }
    if (!parent) {
      if (name !== 'Interface' || spec.root || empty || attrs.size) {
        note('invalid_syntax', 'Expected one <Interface> root per fence.')
        return
      }
      append(
        'interface',
        { type: 'Stack', props: { direction: 'vertical' }, children: [] },
        undefined,
      )
      frames.push({ name, key: 'interface', repeat: false })
      return
    }
    if (!empty && frames.length >= MAX_DEPTH) {
      refuse('The interface is nested too deeply.')
      return
    }
    try {
      if (name === 'State' || name === 'Derived') {
        declarations(entry)
        return
      }
      if (!visualStarted) compileDerivedGraph()
      if (overflow) return
      visualStarted = true
      if (!parent.slot && name !== 'Slot') {
        const owner = spec.elements[parent.key]!.type
        if (
          !isComponent(owner) ||
          !genuiCatalog.data.components[owner].slots.some(
            (value) => value === 'default',
          )
        )
          throw new Error('This component cannot contain nested components.')
      }
      if (name === 'Slot') {
        const slot = attrText(attrs.get('name'))
        const owner = spec.elements[parent.key]!.type
        if (
          empty ||
          parent.slot ||
          !slot ||
          forbidden.has(slot) ||
          attrs.size !== 1 ||
          !isComponent(owner) ||
          !genuiCatalog.data.components[owner].slots.some(
            (value) => value === slot,
          )
        )
          throw new Error('This component does not define the requested slot.')
        frames.push({ name, key: parent.key, slot, repeat: parent.repeat })
        return
      }
      if (++elements > MAX_ELEMENTS) {
        refuse('Too many components in this interface.')
        return
      }
      const id = attrText(attrs.get('id'))
      if (attrs.has('id') && (!id || !explicitId.test(id)))
        throw new Error(
          'id must start with a letter and contain only letters, digits, hyphens or underscores.',
        )
      const key = id ? 'id-' + id : 'auto-' + elements
      if (Object.hasOwn(spec.elements, key))
        throw new Error('Duplicate component id.')
      if (name === 'Each') {
        const path = attrText(attrs.get('of'))
        const field = attrText(attrs.get('key'))
        if (
          !path ||
          empty ||
          [...attrs.keys()].some(
            (attribute) => !['id', 'of', 'key'].includes(attribute),
          ) ||
          (attrs.has('key') &&
            (!field || !identifier.test(field) || forbidden.has(field)))
        )
          throw new Error(
            'Each expects of="stateArray" and an optional key field.',
          )
        const source = ref(path, parent.repeat)
        if ('$index' in source)
          throw new Error('Each needs an array state path.')
        const element: UIElement = {
          type: 'Stack',
          props: { direction: 'vertical' },
          children: [],
          repeat: {
            statePath: '$state' in source ? source.$state : source,
            ...(field ? { key: field } : {}),
          },
        }
        append(key, element, parent)
        frames.push({ name, key, repeat: true })
        return
      }
      if (!isComponent(name)) {
        note(
          'unknown_component',
          `The component ${name} is not in the catalog.`,
        )
        if (!empty) ignored.push(name)
        return
      }
      const component = genuiCatalog.data.components[name]
      const shape = component.props.shape as Record<
        string,
        { safeParse: (value: unknown) => { success: boolean } }
      >
      const props: Record<string, unknown> = {}
      for (const [prop, raw] of attrs) {
        if (['id', 'when', 'bind', 'set', 'to'].includes(prop)) continue
        if (!Object.hasOwn(shape, prop)) {
          note('unknown_property', `${name} does not define ${prop}.`)
          continue
        }
        // A numeric literal is an unambiguous spelling of the heading enum.
        // Do not coerce dynamic values, arbitrary enums, or out-of-range levels.
        if (
          name === 'Heading' &&
          prop === 'level' &&
          raw.kind === 'expression' &&
          /^[1-4]$/.test(raw.text.trim()) &&
          shape[prop]!.safeParse(raw.text.trim()).success
        ) {
          props[prop] = raw.text.trim()
          continue
        }
        props[prop] = property(raw, parent.repeat, shape[prop]!)
      }
      if (attrs.has('bind')) {
        const path = attrText(attrs.get('bind'))
        const prop = bindings[name as keyof typeof bindings]
        if (!prop || !path || Object.hasOwn(props, prop))
          throw new Error(
            'bind needs a supported input and replaces its explicit value.',
          )
        const target = ref(path, parent.repeat)
        if ('$index' in target)
          throw new Error('An iteration index cannot be edited.')
        props[prop] =
          '$state' in target
            ? { $bindState: target.$state }
            : { $bindItem: target.$item }
      }
      const element: UIElement = { type: name, props }
      const when = attrs.get('when')
      if (when) element.visible = visibility(when, parent.repeat)
      if (attrs.has('set') || attrs.has('to')) {
        const path = attrText(attrs.get('set'))
        const to = attrs.get('to')
        if (name !== 'Button' || !path || !to)
          throw new Error(
            'Only Button supports set="state" with to={JSON} or to="@state".',
          )
        const target = ref(path, false)
        if (!('$state' in target))
          throw new Error('The action target must be named state.')
        const next =
          to.kind === 'quoted' && to.text.startsWith('@')
            ? ref(to.text.slice(1), false)
            : parseLiteral(to)
        if (
          !isBoundedPlainData(next) &&
          !(to.kind === 'quoted' && to.text.startsWith('@'))
        )
          throw new Error(
            'Button actions can use only bounded plain JSON values.',
          )
        element.on = {
          press: {
            action: 'setState',
            params: { statePath: target.$state, value: next },
          },
        }
      }
      append(key, element, parent)
      if (!empty) frames.push({ name, key, repeat: parent.repeat })
    } catch (error) {
      noteError(error, 'Invalid compact authoring value.')
      if (!empty) ignored.push(name)
    }
  }

  function push(delta: string): void {
    if (overflow || finished) return
    sourceSize += delta.length
    if (sourceSize > MAX_SOURCE) {
      refuse('The compact fence exceeds its source budget.')
      return
    }
    for (const char of delta) {
      if (char === '\n') line += 1
      if (!tag) {
        if (char === '<') {
          tag = char
          tagLine = line
          unexpectedText = false
        } else if (!/\s/.test(char) && !unexpectedText) {
          unexpectedText = true
          note(
            'invalid_syntax',
            'Use component properties for text inside the interface.',
            line,
          )
        }
        continue
      }
      tag += char
      if (tag.length > MAX_TAG) {
        refuse('This tag exceeds the attribute budget.')
        return
      }
      if (quote) {
        if (escaped) escaped = false
        else if (char === '\\' && braceDepth) escaped = true
        else if (char === quote) quote = ''
      } else if (char === '"' || char === "'") quote = char
      else if (char === '{') braceDepth += 1
      else if (char === '}' && braceDepth) braceDepth -= 1
      else if (char === '>' && !braceDepth) {
        const complete = tag
        tag = ''
        consumeTag(complete)
        if (overflow) return
      }
    }
  }

  function finish(): void {
    if (finished) return
    finished = true
    if (overflow) return
    if (tag || frames.length || ignored.length)
      note(
        'invalid_syntax',
        'The compact interface ended with an unfinished tag or unclosed component.',
      )
    if (!spec.root)
      note('missing_root', 'The compact interface is missing its root.')
    compileDerivedGraph()
  }

  return {
    spec,
    diagnostics,
    get revision() {
      return revision
    },
    get overflow() {
      return overflow
    },
    push,
    finish,
  }
}
