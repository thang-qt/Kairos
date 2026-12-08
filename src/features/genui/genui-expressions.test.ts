import { describe, expect, it } from 'vitest'
import {
  evaluateExpression,
  expressionDependencies,
  tryEvaluateExpression,
  EXPRESSION_LIMITS,
} from './genui-expressions'
import type { ExpressionValue } from './genui-expressions'

function expectError(
  source: string,
  pattern: RegExp,
  variables?: Record<string, ExpressionValue>,
): void {
  expect(function () {
    evaluateExpression(source, variables)
  }).toThrow(pattern)
}

describe('arithmetic', function () {
  it('applies operator precedence', function () {
    expect(evaluateExpression('1 + 2 * 3')).toBe(7)
    expect(evaluateExpression('(1 + 2) * 3')).toBe(9)
    expect(evaluateExpression('2 * 3 + 4 / 2')).toBe(8)
    expect(evaluateExpression('1 + 2 * 3 - 4 / 2')).toBe(5)
  })

  it('is left associative for - / % and +', function () {
    expect(evaluateExpression('10 - 2 - 3')).toBe(5)
    expect(evaluateExpression('100 / 10 / 2')).toBe(5)
    expect(evaluateExpression('10 % 4 % 3')).toBe(2)
    expect(evaluateExpression('1 + 2 + 3')).toBe(6)
  })

  it('is right associative for **', function () {
    expect(evaluateExpression('2 ** 3 ** 2')).toBe(512)
    expect(evaluateExpression('(2 ** 3) ** 2')).toBe(64)
  })

  it('binds unary minus looser than **', function () {
    expect(evaluateExpression('-2 ** 2')).toBe(-4)
    expect(evaluateExpression('(-2) ** 2')).toBe(4)
    expect(evaluateExpression('2 ** -2')).toBe(0.25)
  })

  it('supports unary plus, minus and not', function () {
    expect(evaluateExpression('-(-5)')).toBe(5)
    expect(evaluateExpression('+3')).toBe(3)
    expect(evaluateExpression('-2 * 3')).toBe(-6)
    expect(evaluateExpression('!true')).toBe(false)
  })

  it('parses decimals, leading dots and exponents', function () {
    expect(evaluateExpression('1.5')).toBe(1.5)
    expect(evaluateExpression('.5')).toBe(0.5)
    expect(evaluateExpression('1.5e2')).toBe(150)
    expect(evaluateExpression('1e-3')).toBe(0.001)
    expect(evaluateExpression('6.02E23')).toBe(6.02e23)
  })

  it('rejects division by zero instead of returning Infinity', function () {
    expectError('1 / 0', /Division by zero/)
    expectError('5 % 0', /Division by zero/)
  })
})

describe('trigonometry', function () {
  it('computes exact quadrant values', function () {
    expect(evaluateExpression('sin(0)')).toBe(0)
    expect(evaluateExpression('cos(0)')).toBe(1)
    expect(evaluateExpression('sin(pi / 2)')).toBe(1)
  })

  it('converts between degrees and radians', function () {
    expect(evaluateExpression('deg(pi)')).toBe(180)
    expect(evaluateExpression('rad(180)')).toBeCloseTo(Math.PI, 12)
    expect(evaluateExpression('tan(rad(45))')).toBeCloseTo(1, 12)
    expect(evaluateExpression('sin(rad(30))')).toBeCloseTo(0.5, 12)
  })

  it('supports inverse trig', function () {
    expect(evaluateExpression('asin(1)')).toBeCloseTo(Math.PI / 2, 12)
    expect(evaluateExpression('acos(0)')).toBeCloseTo(Math.PI / 2, 12)
    expect(evaluateExpression('atan(1)')).toBeCloseTo(Math.PI / 4, 12)
    expect(evaluateExpression('atan2(1, 1)')).toBeCloseTo(Math.PI / 4, 12)
  })

  it('supports powers, roots, logs and hypot', function () {
    expect(evaluateExpression('sqrt(16)')).toBe(4)
    expect(evaluateExpression('pow(2, 10)')).toBe(1024)
    expect(evaluateExpression('hypot(3, 4)')).toBe(5)
    expect(evaluateExpression('exp(0)')).toBe(1)
    expect(evaluateExpression('log(e)')).toBe(1)
    expect(evaluateExpression('log10(1000)')).toBe(3)
    expect(evaluateExpression('log2(8)')).toBe(3)
  })
})

describe('rounding and formatting', function () {
  it('rounds with optional digits, half away from zero', function () {
    expect(evaluateExpression('round(2.5)')).toBe(3)
    expect(evaluateExpression('round(-1.5)')).toBe(-2)
    expect(evaluateExpression('round(2.3456, 2)')).toBe(2.35)
    expect(evaluateExpression('round(1234.5678, 2)')).toBe(1234.57)
    expect(evaluateExpression('round(-2.3456, 1)')).toBe(-2.3)
  })

  it('supports floor, ceil, trunc, abs and sign', function () {
    expect(evaluateExpression('floor(2.9)')).toBe(2)
    expect(evaluateExpression('ceil(2.1)')).toBe(3)
    expect(evaluateExpression('trunc(-2.9)')).toBe(-2)
    expect(evaluateExpression('abs(-3)')).toBe(3)
    expect(evaluateExpression('sign(-9)')).toBe(-1)
  })

  it('supports clamp and lerp', function () {
    expect(evaluateExpression('clamp(15, 0, 10)')).toBe(10)
    expect(evaluateExpression('clamp(-5, 0, 10)')).toBe(0)
    expect(evaluateExpression('clamp(4, 0, 10)')).toBe(4)
    expect(evaluateExpression('lerp(0, 10, 0.25)')).toBe(2.5)
    expect(evaluateExpression('lerp(10, 0, 0.5)')).toBe(5)
  })

  it('formats numbers with separators and fixed digits', function () {
    expect(evaluateExpression('formatNumber(1234567.891, 2)')).toBe(
      '1,234,567.89',
    )
    expect(evaluateExpression('formatNumber(1234)')).toBe('1,234')
    expect(evaluateExpression('formatNumber(1234.5, 2)')).toBe('1,234.50')
    expect(evaluateExpression('formatNumber(-1234.5)')).toBe('-1,235')
    expect(evaluateExpression('formatNumber(0)')).toBe('0')
    expect(evaluateExpression('formatNumber(999)')).toBe('999')
  })
})

describe('comparisons and logic', function () {
  it('compares numbers and strings', function () {
    expect(evaluateExpression('1 < 2')).toBe(true)
    expect(evaluateExpression('2 <= 2')).toBe(true)
    expect(evaluateExpression('3 > 4')).toBe(false)
    expect(evaluateExpression('4 >= 4')).toBe(true)
    expect(evaluateExpression('"a" < "b"')).toBe(true)
  })

  it('compares structurally without type coercion', function () {
    expect(evaluateExpression('1 == 1')).toBe(true)
    expect(evaluateExpression('1 != 2')).toBe(true)
    expect(evaluateExpression('[1, 2] == [1, 2]')).toBe(true)
    expect(evaluateExpression('[1] == [2]')).toBe(false)
    expect(evaluateExpression('{a: 1} == {a: 1}')).toBe(true)
    expect(evaluateExpression('0 == false')).toBe(false)
    expect(evaluateExpression('"1" == 1')).toBe(false)
    expect(evaluateExpression('null == null')).toBe(true)
  })

  it('short-circuits && and ||', function () {
    expect(evaluateExpression('false && 1 / 0')).toBe(false)
    expect(evaluateExpression('true || 1 / 0')).toBe(true)
    expect(evaluateExpression('true && 7')).toBe(7)
    expect(evaluateExpression('0 || "fallback"')).toBe('fallback')
    expect(evaluateExpression('true || false && false')).toBe(true)
  })

  it('uses javascript-like truthiness', function () {
    expect(evaluateExpression('!true')).toBe(false)
    expect(evaluateExpression('!0')).toBe(true)
    expect(evaluateExpression('!""')).toBe(true)
    expect(evaluateExpression('!"x"')).toBe(false)
    expect(evaluateExpression('!null')).toBe(true)
  })

  it('supports ?? for nullish defaults', function () {
    expect(evaluateExpression('null ?? 5')).toBe(5)
    expect(evaluateExpression('0 ?? 5')).toBe(0)
    expect(evaluateExpression('"" ?? "x"')).toBe('')
    expect(evaluateExpression('null ?? null ?? 3')).toBe(3)
  })

  it('supports the ternary operator lazily and right associatively', function () {
    expect(evaluateExpression('5 > 3 ? "big" : "small"')).toBe('big')
    expect(evaluateExpression('1 ? 2 : 3 ? 4 : 5')).toBe(2)
    expect(evaluateExpression('0 ? 1 : 0 ? 2 : 3')).toBe(3)
    expect(evaluateExpression('false ? 1 / 0 : 7')).toBe(7)
  })
})

describe('arrays and objects', function () {
  it('builds array literals', function () {
    expect(evaluateExpression('[1, 2, 3]')).toEqual([1, 2, 3])
    expect(evaluateExpression('[[1], [2, [3]]]')).toEqual([[1], [2, [3]]])
    expect(evaluateExpression('[1, 2, 3,]')).toEqual([1, 2, 3])
    expect(evaluateExpression('[]')).toEqual([])
    expect(evaluateExpression('[1, "two", true, null]')).toEqual([
      1,
      'two',
      true,
      null,
    ])
  })

  it('builds object literals with quoted keys', function () {
    expect(evaluateExpression('{a: 1, "b c": 2}')).toEqual({ a: 1, 'b c': 2 })
    expect(evaluateExpression('{a: 1,}')).toEqual({ a: 1 })
    expect(evaluateExpression('{}')).toEqual({})
    expect(evaluateExpression('{nested: {value: 2}}')).toEqual({
      nested: { value: 2 },
    })
  })

  it('reads members and indexes', function () {
    expect(evaluateExpression('[10, 20, 30][1]')).toBe(20)
    expect(evaluateExpression('{a: {b: 2}}.a.b')).toBe(2)
    expect(evaluateExpression('{a: 1}["a"]')).toBe(1)
    expect(evaluateExpression('"hello"[1]')).toBe('e')
    expect(evaluateExpression('[1, 2, 3].length')).toBe(3)
    expect(evaluateExpression('"hello".length')).toBe(5)
    expect(evaluateExpression('{list: [4, 5]}.list[0]')).toBe(4)
  })

  it('rejects missing members and out-of-range indexes', function () {
    expectError('{a: 1}.b', /Property "b" does not exist/)
    expectError('[1, 2][5]', /out of range/)
    expectError('[1, 2][-1]', /out of range/)
    expectError('[1, 2][0.5]', /must be an integer/)
    expectError('{a: 1}.a.b', /Cannot read property/)
  })
})

describe('variables', function () {
  it('resolves identifiers from the variables map', function () {
    expect(evaluateExpression('price * qty', { price: 120, qty: 3 })).toBe(360)
    expect(
      evaluateExpression('point.x + point.y', { point: { x: 1, y: 2 } }),
    ).toBe(3)
    expect(evaluateExpression('sum(values)', { values: [1, 2, 3] })).toBe(6)
  })

  it('shadows constants with variables', function () {
    expect(evaluateExpression('pi', { pi: 3 })).toBe(3)
    expect(evaluateExpression('pi')).toBe(Math.PI)
    expect(evaluateExpression('e')).toBe(Math.E)
  })

  it('rejects unknown identifiers instead of returning undefined', function () {
    expectError('foo + 1', /Unknown identifier "foo"/)
    expectError('item', /Unknown identifier "item"/)
    expectError('globalThis', /Unknown identifier "globalThis"/)
    expectError('this', /Unknown identifier "this"/)
  })

  it('does not read inherited properties off the variables map', function () {
    const variables = Object.create({ secret: 5 }) as unknown as Record<
      string,
      ExpressionValue
    >
    expectError('secret', /Unknown identifier "secret"/, variables)
  })

  it('does not mutate the variables map', function () {
    const variables: Record<string, ExpressionValue> = { values: [3, 1, 2] }
    evaluateExpression('sort(values)', variables)
    evaluateExpression('reverse(values)', variables)
    expect(variables.values).toEqual([3, 1, 2])
  })
})

describe('range, map and filter', function () {
  it('builds ranges with exclusive stops and optional steps', function () {
    expect(evaluateExpression('range(0, 5)')).toEqual([0, 1, 2, 3, 4])
    expect(evaluateExpression('range(0, 1, 0.25)')).toEqual([
      0, 0.25, 0.5, 0.75,
    ])
    expect(evaluateExpression('range(5, 0, -2)')).toEqual([5, 3, 1])
    expect(evaluateExpression('range(2, 2)')).toEqual([])
  })

  it('rejects impossible ranges', function () {
    expectError('range(0, 5, 0)', /step that is not zero/)
    expectError('range(0, 5, -1)', /positive step/)
    expectError('range(5, 0, 1)', /negative step/)
  })

  it('maps with item and index bound', function () {
    expect(evaluateExpression('map(range(0, 4), item * item)')).toEqual([
      0, 1, 4, 9,
    ])
    expect(evaluateExpression('map(range(0, 3), index)')).toEqual([0, 1, 2])
    expect(evaluateExpression('map(["a", "b"], upper(item))')).toEqual([
      'A',
      'B',
    ])
    expect(evaluateExpression('map([{v: 2}], item.v + 1)')).toEqual([3])
  })

  it('filters with item and index bound', function () {
    expect(evaluateExpression('filter(range(0, 6), item % 2 == 0)')).toEqual([
      0, 2, 4,
    ])
    expect(evaluateExpression('filter(range(0, 4), index > 1)')).toEqual([2, 3])
    expect(evaluateExpression('filter([1, 2, 3], item > 5)')).toEqual([])
  })

  it('nests map and filter with correct shadowing', function () {
    expect(
      evaluateExpression('map(range(0, 2), map(range(0, 2), item + 1))'),
    ).toEqual([
      [1, 2],
      [1, 2],
    ])
    // The inner scope shadows the outer item/index bindings: the outer index is
    // unreachable inside the nested body, so both rows are identical.
    expect(
      evaluateExpression('map(range(0, 2), map(range(0, 2), item + index))'),
    ).toEqual([
      [0, 2],
      [0, 2],
    ])
    expect(
      evaluateExpression(
        'map(range(0, 3), filter(range(0, 3), item == index))',
      ),
    ).toEqual([
      [0, 1, 2],
      [0, 1, 2],
      [0, 1, 2],
    ])
    // Caller variables named item/index are shadowed inside map/filter.
    expect(evaluateExpression('map([5], item)', { item: 99 })).toEqual([5])
  })

  it('composes with aggregates', function () {
    expect(evaluateExpression('sum(map(range(1, 5), item))')).toBe(10)
    expect(evaluateExpression('average(map(range(0, 4), item))')).toBe(1.5)
  })
})

describe('aggregates', function () {
  it('sums, averages and takes medians', function () {
    expect(evaluateExpression('sum([1, 2, 3])')).toBe(6)
    expect(evaluateExpression('sum(1, 2, 3)')).toBe(6)
    expect(evaluateExpression('sum([])')).toBe(0)
    expect(evaluateExpression('average([1, 2, 3])')).toBe(2)
    expect(evaluateExpression('median([3, 1, 2])')).toBe(2)
    expect(evaluateExpression('median([1, 2, 3, 4])')).toBe(2.5)
  })

  it('finds min and max from arrays or arguments', function () {
    expect(evaluateExpression('min([3, 1, 2])')).toBe(1)
    expect(evaluateExpression('max(3, 1, 2)')).toBe(3)
    expect(evaluateExpression('min(-1, 1)')).toBe(-1)
    expectError('min([])', /needs at least one value/)
    expectError('average([])', /needs at least one value/)
  })

  it('measures length of arrays, strings and objects', function () {
    expect(evaluateExpression('len([1, 2])')).toBe(2)
    expect(evaluateExpression('len("abc")')).toBe(3)
    expect(evaluateExpression('len({a: 1, b: 2})')).toBe(2)
  })

  it('sorts and reverses without mutating the input', function () {
    expect(evaluateExpression('sort([3, 1, 2])')).toEqual([1, 2, 3])
    expect(evaluateExpression('sort(["b", "a"])')).toEqual(['a', 'b'])
    expect(evaluateExpression('reverse([1, 2, 3])')).toEqual([3, 2, 1])
    expectError('sort([1, "a"])', /only numbers or only strings/)
  })

  it('slices, takes first/last and joins', function () {
    expect(evaluateExpression('slice([1, 2, 3, 4], 1, 3)')).toEqual([2, 3])
    expect(evaluateExpression('slice([1, 2, 3, 4], -2)')).toEqual([3, 4])
    expect(evaluateExpression('slice([1, 2], 5)')).toEqual([])
    expect(evaluateExpression('first([9, 8])')).toBe(9)
    expect(evaluateExpression('last([9, 8])')).toBe(8)
    expectError('first([])', /needs a non-empty array/)
    expect(evaluateExpression('join(["a", "b"], "-")')).toBe('a-b')
    expect(evaluateExpression('join([1, 2])')).toBe('1,2')
  })

  it('concatenates and tests containment', function () {
    expect(evaluateExpression('concat([1], [2, 3])')).toEqual([1, 2, 3])
    expect(evaluateExpression('concat("a", "b")')).toBe('ab')
    expect(evaluateExpression('contains([1, 2], 2)')).toBe(true)
    expect(evaluateExpression('contains([1, 2], 5)')).toBe(false)
    expect(evaluateExpression('contains("hello", "ell")')).toBe(true)
    expect(evaluateExpression('contains({a: 1}, "a")')).toBe(true)
  })
})

describe('strings', function () {
  it('changes case and trims', function () {
    expect(evaluateExpression('upper("abc")')).toBe('ABC')
    expect(evaluateExpression('lower("ABC")')).toBe('abc')
    expect(evaluateExpression('trim("  x  ")')).toBe('x')
  })

  it('parses string literals with escapes', function () {
    expect(evaluateExpression('"a\\nb"')).toBe('a\nb')
    expect(evaluateExpression(`'say "hi"'`)).toBe('say "hi"')
    expect(evaluateExpression("'it\\'s'")).toBe("it's")
    expect(evaluateExpression('"tab\\there"')).toBe('tab\there')
  })

  it('replaces every occurrence', function () {
    expect(evaluateExpression('replace("a-b-c", "-", "+")')).toBe('a+b+c')
    expect(evaluateExpression('replace("aaa", "aa", "b")')).toBe('ba')
    expectError('replace("a", "", "b")', /non-empty search/)
  })

  it('pads to a width', function () {
    expect(evaluateExpression('padStart("7", 3, "0")')).toBe('007')
    expect(evaluateExpression('padEnd("7", 3, "-")')).toBe('7--')
    expect(evaluateExpression('padEnd("7", 3)')).toBe('7  ')
    expect(evaluateExpression('padStart("1234", 2, "0")')).toBe('1234')
  })

  it('converts with toNumber and toString', function () {
    expect(evaluateExpression('toNumber("42.5")')).toBe(42.5)
    expect(evaluateExpression('toNumber(true)')).toBe(1)
    expect(evaluateExpression('toNumber(null)')).toBe(0)
    expectError('toNumber("abc")', /cannot convert/)
    expect(evaluateExpression('toString(42)')).toBe('42')
    expect(evaluateExpression('toString(true)')).toBe('true')
    expect(evaluateExpression('toString(null)')).toBe('')
    expectError('toString([1])', /cannot print/)
  })

  it('concatenates with + only for primitives', function () {
    expect(evaluateExpression('"a" + 1')).toBe('a1')
    expect(evaluateExpression('1 + "a"')).toBe('1a')
    expect(evaluateExpression('"a" + null')).toBe('a')
    expectError('[1] + 1', /Cannot add/)
    expectError('{a: 1} + 1', /Cannot add/)
  })

  it('has lazy if() and coalesce()', function () {
    expect(evaluateExpression('if(1 > 2, "a", "b")')).toBe('b')
    expect(evaluateExpression('if(true, "ok", 1 / 0)')).toBe('ok')
    expect(evaluateExpression('coalesce(null, null, 3)')).toBe(3)
    expect(evaluateExpression('coalesce(0, 5)')).toBe(0)
    expectError('if(true, 1)', /expects 3 arguments/)
  })
})

describe('budgets', function () {
  it('exports the enforced limits', function () {
    expect(EXPRESSION_LIMITS.maxSourceLength).toBe(2000)
    expect(EXPRESSION_LIMITS.maxTokens).toBe(512)
    expect(EXPRESSION_LIMITS.maxDepth).toBe(32)
    expect(EXPRESSION_LIMITS.maxSteps).toBe(20000)
    expect(EXPRESSION_LIMITS.maxArrayLength).toBe(1000)
    expect(EXPRESSION_LIMITS.maxRangeLength).toBe(1000)
    expect(EXPRESSION_LIMITS.maxStringLength).toBe(10000)
  })

  it('rejects oversized source text', function () {
    const source = '1 + '.repeat(700) + '1'
    expect(source.length).toBeGreaterThan(EXPRESSION_LIMITS.maxSourceLength)
    expectError(source, /source is too long/)
  })

  it('rejects too many tokens', function () {
    const source = Array.from({ length: 300 }, function () {
      return '1'
    }).join('+')
    expect(source.length).toBeLessThan(EXPRESSION_LIMITS.maxSourceLength)
    expectError(source, /too many tokens/)
  })

  it('rejects excessive parse and interpreter depth', function () {
    const parens = '('.repeat(40) + '1' + ')'.repeat(40)
    expectError(parens, /depth budget/)
    const brackets = '['.repeat(40) + '1' + ']'.repeat(40)
    expectError(brackets, /depth budget/)
    // Ten levels stay well inside the budget.
    expect(evaluateExpression('('.repeat(10) + '7' + ')'.repeat(10))).toBe(7)
  })

  it('rejects a runaway step count from nested map', function () {
    expectError(
      'map(range(0, 1000), map(range(0, 1000), item))',
      /evaluation step budget/,
    )
  })

  it('rejects oversized arrays', function () {
    expectError('range(0, 5000)', /range\(\) exceeded the length budget/)
    expectError('concat(range(0, 600), range(0, 600))', /array length budget/)
  })

  it('rejects oversized strings', function () {
    expectError('padStart("x", 20000, "-")', /string budget/)
    expectError('join(range(0, 1000), "----------")', /character budget/)
  })

  it('rejects oversized arrays supplied as variables', function () {
    const big = Array.from({ length: 2000 }, function (_, index) {
      return index
    })
    const variables: Record<string, ExpressionValue> = { values: big }
    expectError('map(values, item)', /array length budget/, variables)
    expectError('filter(values, item)', /array length budget/, variables)
    expectError('sort(values)', /array length budget/, variables)
    expectError('reverse(values)', /array length budget/, variables)
    expectError('slice(values, 0, 3)', /array length budget/, variables)
    expectError('join(values, "-")', /array length budget/, variables)
    expectError('contains(values, 1)', /array length budget/, variables)
    expectError('sum(values)', /array length budget/, variables)
    // Non-array readers stay available: len() never iterates the array.
    expect(evaluateExpression('len(values)', variables)).toBe(2000)
  })
})

describe('sandbox', function () {
  it('blocks prototype-polluting identifiers', function () {
    expectError('__proto__', /blocked/)
    expectError('constructor', /blocked/)
    expectError('prototype', /blocked/)
  })

  it('blocks prototype-polluting member reads', function () {
    expectError('value.__proto__', /blocked/, { value: { a: 1 } })
    expectError('value.constructor', /blocked/, { value: { a: 1 } })
    expectError('value.prototype', /blocked/, { value: { a: 1 } })
    expectError('value["__proto__"]', /blocked/, { value: { a: 1 } })
    expectError('value["constructor"]["prototype"]', /blocked/, {
      value: { a: 1 },
    })
    expectError('[1, 2].constructor', /blocked/)
    expectError('"abc".prototype', /blocked/)
  })

  it('blocks prototype-polluting object keys', function () {
    expectError('{__proto__: 1}', /blocked/)
    expectError('{"__proto__": 1}', /blocked/)
    expectError('{constructor: 1}', /blocked/)
    expectError('{prototype: 1}', /blocked/)
  })

  it('leaves Object.prototype untouched after pollution attempts', function () {
    const attempts = [
      '{__proto__: {polluted: 1}}',
      'x.__proto__.polluted = 1',
      'filter([1], item.__proto__)',
      'map([{}], item.constructor)',
    ]
    for (const attempt of attempts) {
      const result = tryEvaluateExpression(attempt)
      expect(result.ok).toBe(false)
    }
    const sample: Record<string, unknown> = {}
    expect(sample.polluted).toBeUndefined()
    expect(typeof sample.toString).toBe('function')
    expect(Object.getPrototypeOf(sample)).toBe(Object.prototype)
  })

  it('exposes no host functions or globals', function () {
    expectError('eval("1")', /Unknown function "eval"/)
    expectError('Function("1")', /Unknown function "Function"/)
    expectError('Math.max(1, 2)', /Only allowlisted functions/)
    expectError('window', /Unknown identifier "window"/)
    expectError('document', /Unknown identifier "document"/)
    expectError('Date', /Unknown identifier "Date"/)
  })

  it('refuses nondeterminism and assignment', function () {
    expectError('random()', /deterministic/)
    expectError('random(1, 2)', /deterministic/)
    expectError('a = 1', /Assignment is not supported/)
  })
})

describe('non-finite results', function () {
  it('reports Infinity, -Infinity and NaN as errors', function () {
    expectError('1 / 0', /Division by zero/)
    expectError('0 / 0', /Division by zero/)
    expectError('sqrt(-1)', /non-finite/)
    expectError('log(0)', /non-finite/)
    expectError('exp(1000)', /non-finite/)
    expectError('(-8) ** 0.5', /non-finite/)
    expectError('1e308 * 10', /non-finite/)
  })

  it('reports non-finite numbers in results', function () {
    const result = tryEvaluateExpression('10 ** 400')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/non-finite/)
  })
})

describe('errors and results', function () {
  it('reports malformed syntax with a message', function () {
    expectError('1 +', /Unexpected end of expression/)
    expectError('* 5', /Unexpected "\*"/)
    expectError('(1 + 2', /Expected "\)"/)
    expectError('[1 2]', /Expected "," or "\]"/)
    expectError('{a 1}', /Expected ":"/)
    expectError('1 ? 2', /Expected ":"/)
    expectError('"unterminated', /Unterminated string/)
    expectError('1 # 2', /Unexpected character/)
    expectError('   ', /Expression is empty/)
    expectError('{a: 1, a: 2}', /Duplicate object key/)
  })

  it('returns ok results and error strings from tryEvaluateExpression', function () {
    expect(tryEvaluateExpression('1 + 1')).toEqual({ ok: true, value: 2 })
    expect(tryEvaluateExpression('[1, 2]')).toEqual({ ok: true, value: [1, 2] })
    const failure = tryEvaluateExpression('nope(1)')
    expect(failure.ok).toBe(false)
    if (!failure.ok) expect(failure.error).toContain('nope')
  })

  it('never throws from tryEvaluateExpression', function () {
    const sources = [
      '',
      '((((',
      '1 +',
      '\u0000',
      'a.__proto__',
      'random()',
      '@',
    ]
    for (const source of sources) {
      const result = tryEvaluateExpression(source)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
    }
  })
})

describe('determinism', function () {
  it('returns deeply equal results for the same input', function () {
    const sources = [
      'map(range(0, 5), item * 2 + index)',
      '{series: map(range(0, 3), {x: item, y: item ** 2})}',
      'formatNumber(1234567.891, 2)',
      'sum(filter(range(0, 100), item % 3 == 0))',
    ]
    for (const source of sources) {
      const first = evaluateExpression(source)
      const second = evaluateExpression(source)
      expect(second).toEqual(first)
    }
  })

  it('produces no shared mutable state between evaluations', function () {
    const first = evaluateExpression('[1, 2, 3]') as Array<ExpressionValue>
    first.push(4)
    expect(evaluateExpression('[1, 2, 3]')).toEqual([1, 2, 3])
  })
})

describe('compact authoring dependencies', function () {
  it('discovers only free identifiers and does not normalize string literals', function () {
    const source =
      'map(rows, item.price * scale + index === 1 ? "===" : outside)'
    expect(expressionDependencies(source)).toEqual({
      ok: true,
      names: ['outside', 'rows', 'scale'],
      source: 'map(rows, item.price * scale + index == 1 ? "===" : outside)',
    })
    expect(expressionDependencies('item !== row[index]')).toEqual({
      ok: true,
      names: ['index', 'item', 'row'],
      source: 'item != row[index]',
    })
    expect(expressionDependencies('rows.constructor')).toMatchObject({
      ok: false,
    })
    expect(tryEvaluateExpression('1 === 1')).toMatchObject({
      ok: false,
      diagnostic: { code: 'unsupported_operation' },
    })
  })
})
