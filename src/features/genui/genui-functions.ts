import type { ComputedFunction, StateModel } from '@json-render/core'
import {
  tryEvaluateExpression,
  GENUI_SHARED_WORK_BUDGET_MESSAGE,
  type ExpressionValue,
  type ExpressionDiagnostic,
  type ExpressionEvaluationResult,
  type ExpressionEvaluationOptions,
} from './genui-expressions.ts'

import {
  COMPACT_DERIVED_FUNCTION,
  MAX_DERIVED_DEPTH,
  MAX_DERIVED_NODES,
  type DerivedGraph,
} from './genui-derived.ts'

/**
 * Allowlisted `$computed` functions available to generated specs.
 *
 * These are the only ways a spec can derive values: pure, numeric, bounded
 * functions registered by name. The model references them with
 * `{ "$computed": "name", "args": { ... } }`; args may contain `$state`
 * references. There is deliberately no eval/generic-execution surface: `expr`
 * runs the sandboxed interpreter in genui-expressions.ts, not JavaScript.
 */

const MAX_ARRAY_ITEMS = 1000
const MAX_YEARS = 100

function toNumber(value: unknown, fallback = 0): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : Number.NaN
  return Number.isFinite(parsed) ? parsed : fallback
}

function toNumberArray(value: unknown): Array<number> {
  if (!Array.isArray(value)) return []
  const out: Array<number> = []
  for (const item of value.slice(0, MAX_ARRAY_ITEMS)) {
    const parsed = toNumber(item, Number.NaN)
    if (Number.isFinite(parsed)) out.push(parsed)
  }
  return out
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/** Not model-supplied JSON; only the evaluator can create this value. */
class GenUIExpressionFailure {
  readonly diagnostic: ExpressionDiagnostic

  constructor(diagnostic: ExpressionDiagnostic) {
    this.diagnostic = diagnostic
  }
}

export function isGenUIExpressionFailure(
  value: unknown,
): value is GenUIExpressionFailure {
  return value instanceof GenUIExpressionFailure
}

export function isGenUIAggregateBudgetFailure(value: unknown): boolean {
  return (
    isGenUIExpressionFailure(value) &&
    value.diagnostic.code === 'budget_exceeded' &&
    value.diagnostic.message === GENUI_SHARED_WORK_BUDGET_MESSAGE
  )
}

function failed(code: ExpressionDiagnostic['code'], message: string) {
  return new GenUIExpressionFailure({ code, message })
}

function asExpressionResult(value: unknown): ExpressionEvaluationResult {
  if (isGenUIExpressionFailure(value)) {
    return {
      ok: false,
      error: value.diagnostic.message,
      diagnostic: value.diagnostic,
    }
  }
  if (value === undefined) {
    const error = 'A state value is unavailable.'
    return {
      ok: false,
      error,
      diagnostic: { code: 'missing_state', message: error },
    }
  }
  return { ok: true, value: value as ExpressionValue }
}

/** The renderer and completed-block validator use the same evaluator. */
export function evaluateGenUIExpression(
  args: Record<string, unknown>,
  options: ExpressionEvaluationOptions = {},
): ExpressionEvaluationResult {
  if (typeof args.source !== 'string') {
    const error = 'expr expects a string source'
    return {
      ok: false,
      error,
      diagnostic: { code: 'invalid_argument', message: error },
    }
  }
  return tryEvaluateExpression(args.source, undefined, {
    ...options,
    resolve(name) {
      // A failed resolved argument is relevant only if the AST reads it.
      if (name !== 'source' && Object.hasOwn(args, name))
        return asExpressionResult(args[name])
      return options.resolve?.(name)
    },
  })
}

function displayResult(result: ExpressionEvaluationResult): unknown {
  return result.ok
    ? result.value
    : new GenUIExpressionFailure(result.diagnostic)
}

export const genuiComputedFunctions: Record<string, ComputedFunction> = {
  /**
   * General-purpose calculation: evaluates a sandboxed expression against the
   * args bound from state, so a spec can compute anything it can describe
   * instead of waiting for a named function to exist. Return a typed failure
   * as data so one unavailable value does not throw through the renderer.
   *
   * Example: {"$computed":"expr","args":{"source":"v * cos(a) * t",
   * "v":{"$state":"/speed"},"a":{"$state":"/angle"},"t":{"$state":"/time"}}}
   */
  expr: function expression(args) {
    return displayResult(evaluateGenUIExpression(args))
  },
  /** Yearly compound-interest projection. rate is a percent (e.g. 5 = 5%). */
  compoundSeries: (args) => {
    const principal = toNumber(args.principal)
    const rate = toNumber(args.rate) / 100
    const years = Math.min(
      MAX_YEARS,
      Math.max(0, Math.floor(toNumber(args.years))),
    )
    const rows: Array<{ year: string; balance: number }> = []
    let balance = principal
    for (let year = 0; year <= years; year += 1) {
      rows.push({ year: String(year), balance: round2(balance) })
      balance *= 1 + rate
    }
    return rows
  },
  /** Final balance after compounding. */
  compoundFinal: (args) => {
    const rows = genuiComputedFunctions.compoundSeries?.(args)
    if (!Array.isArray(rows) || rows.length === 0) return 0
    const last = rows[rows.length - 1] as { balance: number }
    return round2(last.balance)
  },
  // Display-oriented results are rounded to cents to avoid FP artifacts.
  sum: (args) => round2(toNumberArray(args.values).reduce((a, b) => a + b, 0)),
  average: (args) => {
    const values = toNumberArray(args.values)
    return values.length === 0
      ? 0
      : round2(values.reduce((a, b) => a + b, 0) / values.length)
  },
  min: (args) => {
    const values = toNumberArray(args.values)
    return values.length === 0 ? 0 : Math.min(...values)
  },
  max: (args) => {
    const values = toNumberArray(args.values)
    return values.length === 0 ? 0 : Math.max(...values)
  },
  subtract: (args) => round2(toNumber(args.a) - toNumber(args.b)),
  clamp: (args) => {
    const value = toNumber(args.value)
    const min = toNumber(args.min, -Infinity)
    const max = toNumber(args.max, Infinity)
    return Math.min(max, Math.max(min, value))
  },
  round: (args) => {
    const value = toNumber(args.value)
    const decimals = Math.min(
      10,
      Math.max(0, Math.floor(toNumber(args.decimals, 0))),
    )
    const factor = 10 ** decimals
    return Math.round(value * factor) / factor
  },
}

export const GENUI_COMPUTATION_LIMITS = {
  maxWork: 160_000,
  maxCalls: 1024,
} as const

export type GenUIComputationOptions = {
  maxWork?: number
  maxCalls?: number
}

type SnapshotComputations = {
  work: number
  calls: number
  identities: WeakMap<object, number>
  nextIdentity: number
  values: Map<string, unknown>
  derived: Map<string, unknown>
  active: Set<string>
}

/**
 * Cache immutable-snapshot computations by actual resolved inputs, including
 * repeat item identity/index when used. Remounts and unchanged-state renders
 * don't spend additional interpreter work. Only internal compiler output can
 * dispatch the private compact function.
 */
export function genuiFunctionsForGraph(
  graph: DerivedGraph | undefined,
  getState: () => StateModel,
  limits: GenUIComputationOptions = {},
): Record<string, ComputedFunction> {
  const snapshots = new WeakMap<StateModel, SnapshotComputations>()
  const maxWork = limits.maxWork ?? GENUI_COMPUTATION_LIMITS.maxWork
  const maxCalls = limits.maxCalls ?? GENUI_COMPUTATION_LIMITS.maxCalls
  const budgetFailure = failed(
    'budget_exceeded',
    GENUI_SHARED_WORK_BUDGET_MESSAGE,
  )

  function frame(state: StateModel): SnapshotComputations {
    let value = snapshots.get(state)
    if (!value) {
      value = {
        work: 0,
        calls: 0,
        nextIdentity: 0,
        identities: new WeakMap(),
        values: new Map(),
        derived: new Map(),
        active: new Set(),
      }
      snapshots.set(state, value)
    }
    return value
  }

  function takeWork(value: SnapshotComputations, units: number): boolean {
    if (value.work + units > maxWork) {
      value.work = maxWork
      return false
    }
    value.work += units
    return true
  }

  function start(value: SnapshotComputations): boolean {
    if (value.calls >= maxCalls || value.work >= maxWork) return false
    value.calls += 1
    return takeWork(value, 1)
  }

  function memoKey(
    value: SnapshotComputations,
    fn: string,
    args: Record<string, unknown>,
  ): string | undefined {
    const keys = Object.keys(args).sort()
    if (keys.length > 128) return undefined
    let keyBytes = fn.length
    const parts: unknown[] = [fn]
    for (const key of keys) {
      const item = args[key]
      keyBytes += key.length + (typeof item === 'string' ? item.length : 16)
      if (keyBytes > 8192) return undefined
      if (item && typeof item === 'object') {
        let id = value.identities.get(item)
        if (id === undefined) {
          id = value.nextIdentity++
          value.identities.set(item, id)
        }
        parts.push([key, 'object', id])
      } else if (typeof item === 'number') {
        parts.push([key, 'number', Object.is(item, -0) ? '-0' : String(item)])
      } else if (
        item === undefined ||
        item === null ||
        typeof item === 'string' ||
        typeof item === 'boolean'
      ) {
        parts.push([key, typeof item, item])
      } else return undefined
    }
    return JSON.stringify(parts)
  }

  function named(
    name: string,
    state: StateModel,
    snapshot: SnapshotComputations,
  ): unknown {
    if (snapshot.derived.has(name)) return snapshot.derived.get(name)
    if (snapshot.active.has(name))
      return failed('invalid_argument', 'A compact derived value is cyclic.')
    if (
      snapshot.active.size >= MAX_DERIVED_DEPTH ||
      snapshot.derived.size + snapshot.active.size >= MAX_DERIVED_NODES
    )
      return failed(
        'budget_exceeded',
        'The compact derived evaluation budget was exceeded.',
      )
    if (!graph || !Object.hasOwn(graph, name))
      return failed('missing_state', 'A compact derived value is unavailable.')
    if (!start(snapshot)) return budgetFailure
    const entry = graph[name]!
    snapshot.active.add(name)
    try {
      const result = displayResult(
        tryEvaluateExpression(entry.source, undefined, {
          takeWork: (units) => takeWork(snapshot, units),
          resolve(identifier) {
            if (entry.dependencies.includes(identifier))
              return asExpressionResult(named(identifier, state, snapshot))
            if (entry.inputs.includes(identifier))
              return Object.hasOwn(state, identifier)
                ? asExpressionResult(state[identifier])
                : asExpressionResult(undefined)
            return undefined
          },
        }),
      )
      snapshot.derived.set(name, result)
      return result
    } finally {
      snapshot.active.delete(name)
    }
  }

  function memoized(
    name: string,
    args: Record<string, unknown>,
    snapshot: SnapshotComputations,
    evaluate: () => unknown,
  ): unknown {
    const key = memoKey(snapshot, name, args)
    if (key !== undefined && snapshot.values.has(key))
      return snapshot.values.get(key)
    if (!start(snapshot)) return budgetFailure
    const result = evaluate()
    if (key !== undefined) snapshot.values.set(key, result)
    return result
  }

  function compact(args: Record<string, unknown>): unknown {
    const state = getState()
    const snapshot = frame(state)
    if (typeof args.name === 'string') return named(args.name, state, snapshot)
    if (typeof args.source !== 'string')
      return failed('invalid_argument', 'A compact calculation needs a source.')
    return memoized(COMPACT_DERIVED_FUNCTION, args, snapshot, () =>
      displayResult(
        evaluateGenUIExpression(args, {
          takeWork: (units) => takeWork(snapshot, units),
          resolve(identifier) {
            if (graph && Object.hasOwn(graph, identifier))
              return asExpressionResult(named(identifier, state, snapshot))
            if (Object.hasOwn(state, identifier))
              return asExpressionResult(state[identifier])
            return undefined
          },
        }),
      ),
    )
  }

  const functions: Record<string, ComputedFunction> = Object.create(null)
  for (const [name, fn] of Object.entries(genuiComputedFunctions)) {
    functions[name] = function computed(args) {
      const snapshot = frame(getState())
      return memoized(name, args, snapshot, () => {
        if (name === 'expr')
          return displayResult(
            evaluateGenUIExpression(args, {
              takeWork: (units) => takeWork(snapshot, units),
            }),
          )
        let units = 1
        if (
          ['sum', 'average', 'min', 'max'].includes(name) &&
          Array.isArray(args.values)
        )
          units += Math.min(args.values.length, MAX_ARRAY_ITEMS) * 2
        if (name === 'compoundSeries' || name === 'compoundFinal')
          units +=
            Math.min(MAX_YEARS, Math.max(0, Math.floor(toNumber(args.years)))) *
            3
        return takeWork(snapshot, units) ? fn(args) : budgetFailure
      })
    }
  }
  if (graph) functions[COMPACT_DERIVED_FUNCTION] = compact
  return functions
}
