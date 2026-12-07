/**
 * Data grounding: does a spec's state carry the numbers the user supplied, or
 * did the model invent prettier ones?
 *
 * This is a heuristic, and the harness treats it as one. Every unmatched number
 * is reported with its state path so a human can see instantly whether the
 * answer reused the dataset or replaced it.
 */

const BASIC_NUMBER_RE = /^-?\d+(?:\.\d+)?$/
const NUMERIC_TOKEN_RE = /\d[\d,]*(?:\.\d+)?/g
const SUFFIX_RE = /^\s*(k|m|bn|b|thousand|million|billion)\b/i
const SCALE_FACTORS = [1, 1e3, 1e-3, 1e6, 1e-6, 100, 0.01]

/** Numbers a model must not invent: these come from the user's own text. */
export function promptNumbers(text) {
  const source = typeof text === 'string' ? text : ''
  const values = []
  const tokens = []
  NUMERIC_TOKEN_RE.lastIndex = 0
  let match = NUMERIC_TOKEN_RE.exec(source)
  while (match !== null) {
    const raw = match[0].replace(/,/g, '')
    const value = Number(raw)
    if (Number.isFinite(value)) {
      values.push(value)
      tokens.push(raw)
      const suffix = source
        .slice(match.index + match[0].length)
        .match(SUFFIX_RE)
      if (suffix) {
        const unit = suffix[1].toLowerCase()
        const multiplier =
          unit === 'k' || unit === 'thousand'
            ? 1e3
            : unit === 'm' || unit === 'million'
              ? 1e6
              : 1e9
        values.push(value * multiplier)
      }
    }
    match = NUMERIC_TOKEN_RE.exec(source)
  }
  return { values, tokens }
}

/** Numeric values a spec actually displays, with the state path they sit at. */
export function stateNumbers(state, options = {}) {
  const maxSample = options.maxSample ?? 12
  const entries = []
  const stack = [{ path: '', value: state }]
  while (stack.length > 0) {
    const { path: pointer, value } = stack.pop()
    if (value === null || value === undefined) continue
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        stack.push({ path: `${pointer}/${index}`, value: value[index] })
      }
      continue
    }
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        stack.push({ path: `${pointer}/${key}`, value: child })
      }
      continue
    }
    if (typeof value === 'number') {
      if (isStructural(value)) continue
      entries.push({ path: pointer, value })
      continue
    }
    if (typeof value === 'string' && BASIC_NUMBER_RE.test(value.trim())) {
      const parsed = Number(value.trim())
      if (Number.isFinite(parsed) && !isStructural(parsed)) {
        entries.push({ path: pointer, value: parsed })
      }
    }
  }
  entries.sort(function byPath(a, b) {
    return a.path.localeCompare(b.path)
  })
  return {
    values: entries.map(function toValue(entry) {
      return entry.value
    }),
    entries,
    sample: entries.slice(0, maxSample),
    count: entries.length,
  }
}

function isStructural(value) {
  // 0 and 1 are almost always toggles, indices or counts of "on", not data.
  return value === 0 || value === 1 || value === -1
}

function matchesAny(value, candidates) {
  for (const factor of SCALE_FACTORS) {
    const scaled = value * factor
    for (const candidate of candidates) {
      const tolerance = Math.max(1e-9, Math.abs(candidate) * 0.005)
      if (Math.abs(scaled - candidate) <= tolerance) return true
    }
  }
  return false
}

/**
 * Compare the numbers in a prompt with the numbers in a spec's state.
 * `applicable` is false when the prompt carries no dataset or the spec shows no
 * numbers, so the harness never invents a fabrication verdict out of nothing.
 */
export function compareGrounding(promptText, state) {
  const prompt = promptNumbers(promptText)
  const spec = stateNumbers(state)
  const result = {
    applicable: false,
    reason: null,
    promptNumberCount: prompt.values.length,
    stateNumberCount: spec.count,
    matchedCount: 0,
    ratio: null,
    verdict: 'not-applicable',
    unmatchedSample: [],
    matchedSample: [],
  }
  if (prompt.values.length < 2) {
    result.reason =
      'prompt supplies fewer than two numbers, nothing to check against'
    return result
  }
  if (spec.count < 3) {
    result.reason = 'spec state carries fewer than three numbers'
    return result
  }
  result.applicable = true
  result.reason = null
  for (const entry of spec.entries) {
    const matched = matchesAny(entry.value, prompt.values)
    if (matched) {
      result.matchedCount += 1
      if (result.matchedSample.length < 6) result.matchedSample.push(entry)
    } else if (result.unmatchedSample.length < 12) {
      result.unmatchedSample.push(entry)
    }
  }
  result.ratio = result.matchedCount / spec.count
  result.verdict =
    result.ratio >= 0.6
      ? 'grounded'
      : result.ratio >= 0.25
        ? 'partly-grounded'
        : 'fabricated'
  return result
}
