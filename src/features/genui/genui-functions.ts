import type { ComputedFunction } from '@json-render/core'
import {
  tryEvaluateExpression,
  type ExpressionValue,
} from './genui-expressions.ts'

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

export const genuiComputedFunctions: Record<string, ComputedFunction> = {
  /**
   * General-purpose calculation: evaluates a sandboxed expression against the
   * args bound from state, so a spec can compute anything it can describe
   * instead of waiting for a named function to exist. On any parse or budget
   * failure it returns null rather than throwing, which keeps the surrounding
   * interface renderable.
   *
   * Example: {"$computed":"expr","args":{"source":"v * cos(a) * t",
   * "v":{"$state":"/speed"},"a":{"$state":"/angle"},"t":{"$state":"/time"}}}
   */
  expr: (args) => {
    const source = typeof args.source === 'string' ? args.source : ''
    if (!source) return null
    const variables: Record<string, ExpressionValue> = {}
    for (const [key, value] of Object.entries(args)) {
      if (key === 'source') continue
      variables[key] = value as ExpressionValue
    }
    const result = tryEvaluateExpression(source, variables)
    return result.ok ? result.value : null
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
