import {
  evaluateVisibility,
  splitRepeatVisibility,
  VisibilityConditionStrictSchema,
  getByPath,
  resolvePropValue,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  type ComputedFunction,
  type PropResolutionContext,
  type Spec,
  type VisibilityCondition,
} from '@json-render/core'
import { z } from 'zod'
import { genuiCatalog } from './catalog.ts'
import { compactDerivedGraph } from './genui-derived.ts'
import type { ExpressionDiagnosticCode } from './genui-expressions.ts'
import {
  genuiFunctionsForGraph,
  isGenUIAggregateBudgetFailure,
  isGenUIExpressionFailure,
} from './genui-functions.ts'

export type GenUIDiagnosticCode =
  | ExpressionDiagnosticCode
  | 'malformed_patch'
  | 'unclosed_fence'
  | 'validation_budget'
  | 'invalid_value'
  | 'invalid_binding'
  | 'invalid_state_value'
  | 'unknown_component'
  | 'invalid_children'
  | 'unknown_slot'
  | 'invalid_props'
  | 'unknown_property'
  | 'invalid_state'
  | 'missing_root'
  | 'missing_child'

export type GenUIDiagnostic = {
  code: GenUIDiagnosticCode
  message: string
  elementKey?: string
  prop?: string
  /** One-based line number within the fence body. */
  line?: number
}

const MAX_DIAGNOSTICS = 24
const MAX_VALIDATION_NODES = 16000
const MAX_VALIDATION_EVALUATIONS = 128
const MAX_REPEAT_SAMPLES = 4
const stateDirectives = ['$state', '$bindState', '$item', '$bindItem'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasDirective(value: unknown): boolean {
  return (
    isRecord(value) &&
    ['$computed', '$cond', '$template', '$index', ...stateDirectives].some(
      (name) => Object.hasOwn(value, name),
    )
  )
}

function validPath(value: unknown, relative: boolean): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 1024 ||
    (!relative && !value.startsWith('/')) ||
    /~(?:[^01]|$)/.test(value)
  )
    return false
  return !value
    .split('/')
    .some((key) => ['constructor', 'prototype', '__proto__'].includes(key))
}

/**
 * The prompt and renderer use nullable catalog fields as optional. Supply
 * null for omitted nullable fields when validating, including nested shapes
 * and chart series. Do not alter the actual props or accept a supplied value
 * which doesn't match its catalog type.
 */
function normalizeMissingNullable(type: unknown, value: unknown): unknown {
  if (type instanceof z.ZodLazy)
    return normalizeMissingNullable(type.unwrap(), value)
  if (type instanceof z.ZodOptional || type instanceof z.ZodNullable) {
    if (value === undefined) return type instanceof z.ZodNullable ? null : value
    if (value === null) return value
    return normalizeMissingNullable(type.unwrap(), value)
  }
  if (type instanceof z.ZodArray && Array.isArray(value)) {
    return value.map((item) =>
      normalizeMissingNullable(type.element as z.ZodType, item),
    )
  }
  if (type instanceof z.ZodObject && isRecord(value)) {
    const entries = Object.entries(type.shape as Record<string, z.ZodType>)
    return Object.fromEntries(
      entries.map(([key, child]) => [
        key,
        normalizeMissingNullable(
          child,
          Object.hasOwn(value, key) ? value[key] : undefined,
        ),
      ]),
    )
  }
  return value
}

/**
 * Inspect a completed fence once against the same catalog and prop resolver
 * used by the renderer. Repeat contexts are sampled, not fully expanded, and
 * the entire pass shares budgets even when props resolve to generated arrays.
 */
export function validateCompletedGenUISpec(
  spec: Spec,
): ReadonlyArray<GenUIDiagnostic> {
  const diagnostics: Array<GenUIDiagnostic> = []
  const seen = new Set<string>()
  const elements = isRecord(spec.elements) ? spec.elements : {}
  const state =
    spec.state === undefined || isRecord(spec.state) ? (spec.state ?? {}) : {}
  let current: Pick<GenUIDiagnostic, 'elementKey' | 'prop'> = {}
  let spent = 0
  let exhausted = false

  function mark(code: GenUIDiagnosticCode, message: string): void {
    const key = JSON.stringify([
      code,
      current.elementKey,
      current.prop,
      message,
    ])
    if (seen.has(key) || diagnostics.length >= MAX_DIAGNOSTICS) return
    seen.add(key)
    diagnostics.push({ code, message: message.slice(0, 160), ...current })
  }

  function take(): boolean {
    if (exhausted) return false
    if (++spent <= MAX_VALIDATION_NODES) return true
    exhausted = true
    mark(
      'validation_budget',
      'The completed interface exceeds the validation budget.',
    )
    return false
  }

  const functions = Object.create(null) as Record<string, ComputedFunction>
  const registered = genuiFunctionsForGraph(
    compactDerivedGraph(spec),
    () => state,
    { maxCalls: MAX_VALIDATION_EVALUATIONS },
  )
  for (const [name, fn] of Object.entries(registered)) {
    functions[name] = function evaluateComputed(args) {
      if (exhausted) return undefined
      const result = fn(args)
      if (isGenUIExpressionFailure(result)) {
        if (isGenUIAggregateBudgetFailure(result)) {
          exhausted = true
          mark(
            'validation_budget',
            'The completed interface exceeds the shared calculation validation budget.',
          )
        } else {
          mark(result.diagnostic.code, result.diagnostic.message)
        }
      }
      return result
    }
  }

  function inspectResolvedValue(value: unknown): boolean {
    if (!take()) return false
    if (isGenUIExpressionFailure(value)) {
      mark(value.diagnostic.code, value.diagnostic.message)
      return false
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      mark('invalid_value', 'The property resolved to a non-finite number.')
      return false
    }
    if (Array.isArray(value)) return value.every(inspectResolvedValue)
    if (isRecord(value)) return Object.values(value).every(inspectResolvedValue)
    return true
  }

  function checkReference(
    path: unknown,
    ctx: PropResolutionContext,
    relative: boolean,
    resolve: boolean,
  ): boolean {
    if (!validPath(path, relative)) {
      mark('invalid_binding', 'Expected a valid state path.')
      return false
    }
    if (!resolve) return true
    if (relative && ctx.repeatBasePath === undefined) {
      mark(
        'missing_state',
        'The property refers to a repeat item outside a repeat.',
      )
      return false
    }
    const actual = getByPath(relative ? ctx.repeatItem : state, path)
    if (actual === undefined) {
      mark(
        'missing_state',
        `State path ${path || '(repeat item)'} was not initialized in this block.`,
      )
      return false
    }
    if (hasDirective(actual)) {
      mark(
        'invalid_state_value',
        `State path ${path || '(repeat item)'} holds a directive instead of literal data.`,
      )
      return false
    }
    return true
  }

  function inspect(
    value: unknown,
    ctx: PropResolutionContext,
    resolve = true,
  ): boolean {
    if (!take()) return false
    if (Array.isArray(value))
      return value.every((entry) => inspect(entry, ctx, resolve))
    if (!isRecord(value)) return true
    for (const directive of stateDirectives) {
      if (Object.hasOwn(value, directive)) {
        return checkReference(
          value[directive],
          ctx,
          directive === '$item' || directive === '$bindItem',
          resolve,
        )
      }
    }
    if (Object.hasOwn(value, '$index')) {
      if (value.$index === true && (!resolve || ctx.repeatIndex !== undefined))
        return true
      mark(
        'invalid_binding',
        'Repeat indexes require $index: true inside a repeat.',
      )
      return false
    }
    if (Object.hasOwn(value, '$computed')) {
      if (
        typeof value.$computed !== 'string' ||
        !Object.hasOwn(functions, value.$computed)
      ) {
        mark(
          'unsupported_operation',
          'The property uses an unknown computed function.',
        )
        return false
      }
      if (value.args === undefined) return true
      if (!isRecord(value.args)) {
        mark(
          'invalid_argument',
          'Computed function arguments must be an object.',
        )
        return false
      }
      return Object.values(value.args).every((arg) =>
        inspect(arg, ctx, resolve),
      )
    }
    if (Object.hasOwn(value, '$cond')) {
      if (!VisibilityConditionStrictSchema.safeParse(value.$cond).success) {
        mark('invalid_binding', 'Expected a valid condition.')
        return false
      }
      if (!inspect(value.$cond, ctx, resolve)) return false
      if (!resolve) {
        const thenValid = inspect(value.$then, ctx, false)
        return inspect(value.$else, ctx, false) && thenValid
      }
      const selected = evaluateVisibility(
        value.$cond as VisibilityCondition,
        ctx,
      )
      return inspect(selected ? value.$then : value.$else, ctx)
    }
    if (Object.hasOwn(value, '$template')) {
      if (typeof value.$template !== 'string') {
        mark('invalid_binding', 'A template must be a string.')
        return false
      }
      let valid = true
      for (const [, path] of value.$template.matchAll(/\$\{([^}]+)\}/g)) {
        if (path?.startsWith('/'))
          valid = checkReference(path, ctx, false, resolve) && valid
        else if (
          path &&
          (!resolve || getByPath(ctx.repeatItem, path) == null)
        ) {
          valid = checkReference('/' + path, ctx, false, resolve) && valid
        }
        if (!take()) return false
      }
      return valid
    }
    return Object.values(value).every((entry) => inspect(entry, ctx, resolve))
  }

  function containsDynamic(value: unknown): boolean {
    if (hasDirective(value)) return true
    if (Array.isArray(value)) return value.some(containsDynamic)
    return isRecord(value) && Object.values(value).some(containsDynamic)
  }

  function checkCatalogValue(
    schema: z.ZodType,
    value: unknown,
    elementType: string,
    prop: string,
  ): void {
    if (
      elementType === 'Metric' &&
      prop === 'value' &&
      typeof value === 'string' &&
      value.trim() === ''
    ) {
      mark('invalid_value', 'A metric needs a non-empty value.')
      return
    }
    const typed = schema.safeParse(normalizeMissingNullable(schema, value))
    if (!typed.success) {
      const path = typed.error.issues[0]?.path.join('.')
      mark(
        'invalid_value',
        path
          ? `Property does not match the catalog type at ${path}.`
          : 'Property does not match the catalog type.',
      )
    }
  }

  const invalidVisibility = new Set<string>()
  const invalidRepeats = new Set<string>()
  const structuralContext: PropResolutionContext = {
    stateModel: state,
    functions,
  }

  for (const [key, el] of Object.entries(elements)) {
    current = { elementKey: key }
    if (!take()) break
    if (
      !isRecord(el) ||
      typeof el.type !== 'string' ||
      !Object.hasOwn(genuiCatalog.data.components, el.type)
    ) {
      mark(
        'unknown_component',
        'The block contains a component outside the catalog.',
      )
      continue
    }
    const def =
      genuiCatalog.data.components[
        el.type as keyof typeof genuiCatalog.data.components
      ]
    function children(value: unknown, label: string) {
      current = { elementKey: key, prop: label }
      if (value === undefined) return
      if (
        !Array.isArray(value) ||
        value.some((child) => typeof child !== 'string')
      ) {
        mark('invalid_children', 'Expected an array of component IDs.')
        return
      }
      for (const child of value) {
        if (!take()) break
        if (!Object.hasOwn(elements, child)) {
          mark(
            'missing_child',
            `The block references missing component ${String(child).slice(0, 100)}.`,
          )
        }
      }
    }
    children(el.children, 'children')
    if (el.slots !== undefined && !isRecord(el.slots)) {
      current = { elementKey: key, prop: 'slots' }
      mark('invalid_children', 'Expected an object of named slots.')
    }
    if (isRecord(el.slots)) {
      for (const [name, ids] of Object.entries(el.slots)) {
        current = { elementKey: key, prop: `slots.${name}` }
        if (!def.slots.some((slot) => slot === name))
          mark('unknown_slot', 'The component does not define this named slot.')
        children(ids, `slots.${name}`)
      }
    }
    current = { elementKey: key, prop: 'props' }
    if (el.props !== undefined && !isRecord(el.props))
      mark('invalid_props', 'Component properties must be an object.')
    if (isRecord(el.props))
      for (const name of Object.keys(el.props)) {
        if (!take()) break
        current = { elementKey: key, prop: name }
        if (!Object.hasOwn(def.props.shape, name))
          mark(
            'unknown_property',
            'This property is not defined in the catalog.',
          )
      }
    if (el.visible !== undefined) {
      current = { elementKey: key, prop: 'visible' }
      if (
        !inspect(el.visible, structuralContext, false) ||
        !VisibilityConditionStrictSchema.safeParse(el.visible).success
      ) {
        invalidVisibility.add(key)
        mark('invalid_binding', 'Expected a valid visibility condition.')
      }
    }
    if (el.repeat !== undefined) {
      current = { elementKey: key, prop: 'repeat.statePath' }
      const source = isRecord(el.repeat) ? el.repeat.statePath : undefined
      if (
        !validPath(source, false) &&
        !(isRecord(source) && validPath(source.$item, true))
      ) {
        invalidRepeats.add(key)
        mark(
          'invalid_binding',
          'A repeat needs an absolute state path or a relative repeat item path.',
        )
      }
    }
    const rawProps = isRecord(el.props) ? el.props : {}
    for (const [prop, schema] of Object.entries(
      def.props.shape as Record<string, z.ZodType>,
    )) {
      if (!take()) break
      current = { elementKey: key, prop }
      const raw = Object.hasOwn(rawProps, prop) ? rawProps[prop] : undefined
      if (!inspect(raw, structuralContext, false)) continue
      if (!containsDynamic(raw)) checkCatalogValue(schema, raw, el.type, prop)
    }
  }

  current = {}
  if (state !== spec.state && spec.state !== undefined)
    mark('invalid_state', 'A block must initialize state with an object.')
  if (
    typeof spec.root !== 'string' ||
    !spec.root ||
    !Object.hasOwn(elements, spec.root)
  ) {
    mark(
      'missing_root',
      'The completed block does not have a renderable root component.',
    )
    return diagnostics
  }

  const active = new Set<string>()
  function visit(key: string, ctx: PropResolutionContext, depth: number): void {
    if (
      !take() ||
      depth > 24 ||
      active.has(key) ||
      !Object.hasOwn(elements, key)
    )
      return
    const el = elements[key]
    if (
      !isRecord(el) ||
      typeof el.type !== 'string' ||
      !Object.hasOwn(genuiCatalog.data.components, el.type)
    )
      return
    if (invalidVisibility.has(key)) return
    const condition = el.visible as VisibilityCondition | undefined
    const { container, itemFilter } =
      isRecord(el.repeat) && ctx.repeatBasePath === undefined
        ? splitRepeatVisibility(condition)
        : { container: condition, itemFilter: undefined }
    current = { elementKey: key, prop: 'visible' }
    if (!inspect(container, ctx) || !evaluateVisibility(container, ctx)) return
    active.add(key)
    const def =
      genuiCatalog.data.components[
        el.type as keyof typeof genuiCatalog.data.components
      ]
    const rawProps = isRecord(el.props) ? el.props : {}
    for (const [prop, schema] of Object.entries(
      def.props.shape as Record<string, z.ZodType>,
    )) {
      if (!take()) break
      current = { elementKey: key, prop }
      const raw = Object.hasOwn(rawProps, prop) ? rawProps[prop] : undefined
      if (!containsDynamic(raw)) continue
      try {
        if (!inspect(raw, ctx)) continue
        const resolved = resolvePropValue(raw, ctx)
        if (exhausted || !inspectResolvedValue(resolved)) continue
        if (raw !== undefined && resolved === undefined) {
          mark(
            'invalid_value',
            'The supplied property did not resolve to a value.',
          )
          continue
        }
        checkCatalogValue(schema, resolved, el.type, prop)
      } catch {
        mark('invalid_value', 'The property could not be resolved.')
      }
    }
    function visitChildren(children: unknown, scope: PropResolutionContext) {
      if (!Array.isArray(children)) return
      for (const child of children) {
        if (exhausted) break
        if (typeof child === 'string') visit(child, scope, depth + 1)
      }
    }
    if (isRecord(el.repeat) && !invalidRepeats.has(key)) {
      current = { elementKey: key, prop: 'repeat.statePath' }
      const source = el.repeat.statePath
      const absolute = validPath(source, false)
      const relative = isRecord(source) && validPath(source.$item, true)
      if (absolute || relative) {
        const pointer = resolveRepeatStatePath(
          source as string | { $item: string },
          ctx.repeatBasePath,
        )
        const items =
          pointer === undefined ? undefined : getByPath(state, pointer)
        if (items === undefined)
          mark(
            'missing_state',
            'The repeat array was not initialized in this block.',
          )
        else if (!Array.isArray(items))
          mark('invalid_value', 'A repeated state value must be an array.')
        else if (pointer !== undefined) {
          const indexes = [
            ...new Set([0, 1, Math.floor(items.length / 2), items.length - 1]),
          ].slice(0, MAX_REPEAT_SAMPLES)
          for (const index of indexes) {
            if (index < 0 || index >= items.length) continue
            const itemContext = {
              ...ctx,
              repeatBasePath: resolveRepeatItemStatePath(pointer, index),
              repeatItem: items[index],
              repeatIndex: index,
            }
            current = { elementKey: key, prop: 'visible' }
            if (
              inspect(itemFilter, itemContext) &&
              evaluateVisibility(itemFilter, itemContext)
            )
              visitChildren(el.children, itemContext)
          }
        }
      }
    } else if (el.repeat === undefined) {
      visitChildren(el.children, ctx)
    }
    if (isRecord(el.slots)) {
      for (const children of Object.values(el.slots))
        visitChildren(children, ctx)
    }
    active.delete(key)
  }

  visit(spec.root, { stateModel: state, functions }, 0)
  return diagnostics
}
