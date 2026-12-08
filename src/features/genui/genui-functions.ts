import type { ComputedFunction, StateModel } from '@json-render/core'
import {
  tryEvaluateExpression,
  type ExpressionValue,
  type ExpressionDiagnostic,
  type ExpressionEvaluationResult,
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

/** The renderer and completed-block validator use the same evaluator. */
export function evaluateGenUIExpression(
  args: Record<string, unknown>,
): ExpressionEvaluationResult {
  const variables: Record<string, ExpressionValue> = Object.create(null)
  for (const [key, value] of Object.entries(args)) {
    if (isGenUIExpressionFailure(value)) {
      return {
        ok: false,
        error: value.diagnostic.message,
        diagnostic: value.diagnostic,
      }
    }
    if (key !== 'source') variables[key] = value as ExpressionValue
  }
  if (typeof args.source !== 'string') {
    const error = 'expr expects a string source'
    return {
      ok: false,
      error,
      diagnostic: { code: 'invalid_argument', message: error },
    }
  }
  return tryEvaluateExpression(args.source, variables)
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
    const result = evaluateGenUIExpression(args)
    return result.ok
      ? result.value
      : new GenUIExpressionFailure(result.diagnostic)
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

// Only compact compiler output receives this private computed function. Cache
// against the immutable store snapshot, not a global name or mutable state.
export function genuiFunctionsForGraph(
  graph: DerivedGraph | undefined,
  getState: () => StateModel,
): Record<string, ComputedFunction> {
  if (!graph) return genuiComputedFunctions
  const snapshots = new WeakMap<StateModel, Map<string, unknown>>()

  function failed(code: ExpressionDiagnostic['code'], message: string) {
    return new GenUIExpressionFailure({ code, message })
  }

  function lookup(
    name: string,
    state: StateModel,
    cache: Map<string, unknown>,
    active: Set<string>,
  ): unknown {
    if (cache.has(name)) return cache.get(name)
    if (active.has(name))
      return failed('invalid_argument', 'A compact derived value is cyclic.')
    if (active.size >= MAX_DERIVED_DEPTH || cache.size >= MAX_DERIVED_NODES)
      return failed(
        'budget_exceeded',
        'The compact derived evaluation budget was exceeded.',
      )
    if (!Object.hasOwn(graph!, name))
      return failed('missing_state', 'A compact derived value is unavailable.')
    const entry = graph![name]!
    const args: Record<string, unknown> = Object.create(null)
    args.source = entry.source
    for (const input of entry.inputs) {
      if (!Object.hasOwn(state, input)) {
        const result = failed(
          'missing_state',
          `Derived value needs state: ${input}.`,
        )
        cache.set(name, result)
        return result
      }
      args[input] = state[input]
    }
    active.add(name)
    for (const dependency of entry.dependencies)
      args[dependency] = lookup(dependency, state, cache, active)
    active.delete(name)
    const result = genuiComputedFunctions.expr!(args)
    cache.set(name, result)
    return result
  }

  function derived(args: Record<string, unknown>): unknown {
    if (typeof args.name !== 'string')
      return failed('invalid_argument', 'A derived name is required.')
    const state = getState()
    let cache = snapshots.get(state)
    if (!cache) {
      cache = new Map()
      snapshots.set(state, cache)
    }
    return lookup(args.name, state, cache, new Set())
  }

  return { ...genuiComputedFunctions, [COMPACT_DERIVED_FUNCTION]: derived }
}
