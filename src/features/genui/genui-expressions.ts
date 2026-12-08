/**
 * Sandboxed declarative expression evaluator for Kairos generative UI.
 *
 * Model-generated specs need derived values (a projectile path, a trig table,
 * an arbitrary graphable series). Instead of one hard-coded `$computed`
 * function per use case, a spec can carry a small deterministic expression
 * language evaluated in the user's browser.
 *
 * Rules that must not be relaxed:
 * - A hand-written tokenizer feeds a precedence-climbing parser that builds an
 *   AST; an interpreter walks that AST. Source text is never turned into code:
 *   no eval, no new Function, no timers, no dynamic import, no globals.
 * - Every budget in EXPRESSION_LIMITS is enforced before or during evaluation,
 *   so a hostile expression fails fast with a descriptive Error instead of
 *   hanging, overflowing the stack, or allocating unbounded memory.
 * - Identifiers resolve only from the caller-supplied variables map plus the
 *   `item`/`index` bindings of map/filter. There is no global scope.
 * - Member access is an own-property read on a value we built. `__proto__`,
 *   `constructor` and `prototype` are rejected by the parser and again by the
 *   interpreter, so a spec can neither read Object.prototype nor pollute it.
 *   Member access never returns a callable and function calls are allowlisted
 *   by name only, so no host method can be invoked.
 * - Results are pure data. Non-finite numbers (Infinity, -Infinity, NaN) are
 *   reported as errors instead of being returned: a UI cannot render them, and
 *   storing one would silently poison every downstream calculation. So
 *   `1 / 0`, `sqrt(-1)`, `log(0)` and `exp(1000)` are evaluation errors.
 * - No nondeterminism: there is no random(), no Date, no Math object exposure.
 *   The same source plus variables always produces a deeply equal result.
 */

export type ExpressionValue =
  | number
  | string
  | boolean
  | null
  | Array<ExpressionValue>
  | { [key: string]: ExpressionValue }

export type ExpressionDiagnosticCode =
  | 'missing_state'
  | 'invalid_syntax'
  | 'unsupported_operation'
  | 'invalid_argument'
  | 'budget_exceeded'

export type ExpressionDiagnostic = {
  code: ExpressionDiagnosticCode
  message: string
}

class ExpressionDiagnosticError extends Error {
  readonly code: ExpressionDiagnosticCode

  constructor(code: ExpressionDiagnosticCode, message: string) {
    super(message)
    this.name = 'ExpressionDiagnosticError'
    this.code = code
  }
}

function expressionError(
  code: ExpressionDiagnosticCode,
  message: string,
): Error {
  return new ExpressionDiagnosticError(code, message)
}

export type ExpressionEvaluationResult =
  | { ok: true; value: ExpressionValue }
  | { ok: false; error: string; diagnostic: ExpressionDiagnostic }

/** Every enforced budget. Exceeding any of them throws an Error. */
export const EXPRESSION_LIMITS = {
  /** Characters in the source text. */
  maxSourceLength: 2000,
  /** Tokens produced by the tokenizer (comments do not exist; EOF excluded). */
  maxTokens: 512,
  /** Nesting depth of the AST, enforced while parsing and while interpreting. */
  maxDepth: 32,
  /** AST nodes visited during one evaluation, shared by nested map/filter. */
  maxSteps: 20000,
  /** Length of any array value (literals, map/filter/sort/slice/concat). */
  maxArrayLength: 1000,
  /** Length of a range() result. */
  maxRangeLength: 1000,
  /** Characters in any string value. */
  maxStringLength: 10000,
  /** Values visited while validating the final result. */
  maxResultNodes: 20000,
} as const

/** Names that would let an expression touch a prototype chain. */
const BLOCKED_NAMES = new Set<string>(['__proto__', 'constructor', 'prototype'])

const IDENTIFIER_START = /[A-Za-z_$]/
const IDENTIFIER_PART = /[A-Za-z0-9_$]/
const DIGIT = /[0-9]/
const HEX_ESCAPE = /^[0-9a-fA-F]{4}$/

const PUNCTUATORS: Array<string> = [
  '**',
  '??',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '+',
  '-',
  '*',
  '/',
  '%',
  '!',
  '<',
  '>',
  '?',
  ':',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  ',',
  '.',
]

/* -------------------------------------------------------------------------- */
/* Tokenizer                                                                  */
/* -------------------------------------------------------------------------- */

type Token =
  | { kind: 'number'; value: number; position: number }
  | { kind: 'string'; value: string; position: number }
  | { kind: 'identifier'; value: string; position: number }
  | { kind: 'punct'; value: string; position: number }
  | { kind: 'eof'; position: number }

function isDigit(char: string): boolean {
  return char.length === 1 && DIGIT.test(char)
}

function isIdentifierStart(char: string): boolean {
  return char.length === 1 && IDENTIFIER_START.test(char)
}

function isIdentifierPart(char: string): boolean {
  return char.length === 1 && IDENTIFIER_PART.test(char)
}

/** Split source text into tokens, enforcing the token budget. */
function tokenize(
  source: string,
  onStrictEquality?: (position: number) => void,
): Array<Token> {
  const tokens: Array<Token> = []
  let position = 0

  function push(token: Token): void {
    if (tokens.length >= EXPRESSION_LIMITS.maxTokens) {
      throw expressionError(
        'budget_exceeded',
        `Expression has too many tokens: more than ${EXPRESSION_LIMITS.maxTokens} is not supported`,
      )
    }
    tokens.push(token)
  }

  while (position < source.length) {
    const char = source.charAt(position)
    if (
      char === ' ' ||
      char === '\t' ||
      char === '\n' ||
      char === '\r' ||
      char === '\u00a0'
    ) {
      position += 1
      continue
    }
    const start = position

    // Numbers: 42, 1.5, .5, 1e-3, 6.02E23.
    if (
      isDigit(char) ||
      (char === '.' && isDigit(source.charAt(position + 1)))
    ) {
      let hasDot = false
      if (char === '.') {
        hasDot = true
        position += 1
      }
      while (position < source.length && isDigit(source.charAt(position))) {
        position += 1
      }
      if (!hasDot && source.charAt(position) === '.') {
        hasDot = true
        position += 1
        while (position < source.length && isDigit(source.charAt(position))) {
          position += 1
        }
      }
      const exponentMarker = source.charAt(position)
      if (exponentMarker === 'e' || exponentMarker === 'E') {
        let cursor = position + 1
        const sign = source.charAt(cursor)
        if (sign === '+' || sign === '-') cursor += 1
        if (!isDigit(source.charAt(cursor))) {
          throw expressionError(
            'invalid_syntax',
            `Invalid number literal at position ${start}`,
          )
        }
        position = cursor
        while (position < source.length && isDigit(source.charAt(position))) {
          position += 1
        }
      }
      if (isIdentifierPart(source.charAt(position))) {
        throw expressionError(
          'invalid_syntax',
          `Invalid number literal "${source.slice(start, position + 1)}" at position ${start}`,
        )
      }
      const raw = source.slice(start, position)
      const value = Number(raw)
      if (!Number.isFinite(value)) {
        throw expressionError(
          'invalid_argument',
          `Number literal "${raw}" is not finite`,
        )
      }
      push({ kind: 'number', value, position: start })
      continue
    }

    // Strings: both quote styles, a small escape set, no raw newlines.
    if (char === '"' || char === "'") {
      const quote = char
      position += 1
      let text = ''
      let closed = false
      while (position < source.length) {
        const current = source.charAt(position)
        if (current === '\\') {
          const escape = source.charAt(position + 1)
          if (escape === '') break
          position += 2
          if (escape === 'n') {
            text += '\n'
          } else if (escape === 'r') {
            text += '\r'
          } else if (escape === 't') {
            text += '\t'
          } else if (escape === 'b') {
            text += '\b'
          } else if (escape === 'f') {
            text += '\f'
          } else if (
            escape === '\\' ||
            escape === "'" ||
            escape === '"' ||
            escape === '/'
          ) {
            text += escape
          } else if (escape === 'u') {
            const hex = source.slice(position, position + 4)
            if (!HEX_ESCAPE.test(hex)) {
              throw expressionError(
                'invalid_syntax',
                `Invalid unicode escape at position ${position}`,
              )
            }
            text += String.fromCharCode(Number.parseInt(hex, 16))
            position += 4
          } else {
            throw expressionError(
              'invalid_syntax',
              `Unsupported escape sequence "\\${escape}" at position ${position - 2}`,
            )
          }
          continue
        }
        if (current === quote) {
          position += 1
          closed = true
          break
        }
        if (current === '\n' || current === '\r') break
        text += current
        position += 1
      }
      if (!closed) {
        throw expressionError(
          'invalid_syntax',
          `Unterminated string literal at position ${start}`,
        )
      }
      push({ kind: 'string', value: text, position: start })
      continue
    }

    if (isIdentifierStart(char)) {
      position += 1
      while (
        position < source.length &&
        isIdentifierPart(source.charAt(position))
      ) {
        position += 1
      }
      push({
        kind: 'identifier',
        value: source.slice(start, position),
        position: start,
      })
      continue
    }

    const equivalence = source.slice(position, position + 3)
    if (equivalence === '===' || equivalence === '!==') {
      if (onStrictEquality) {
        onStrictEquality(start + 2)
        push({ kind: 'punct', value: equivalence.slice(0, 2), position: start })
        position += 3
        continue
      }
      throw expressionError(
        'unsupported_operation',
        `Operator "${equivalence}" is not supported at position ${start}; use "${equivalence.slice(0, 2)}", which compares without coercion`,
      )
    }

    if (source.startsWith('=>', position)) {
      throw expressionError(
        'unsupported_operation',
        `Arrow functions are not supported at position ${start}; map() and filter() evaluate their second argument with item and index`,
      )
    }

    let matched = ''
    for (const punctuator of PUNCTUATORS) {
      if (source.startsWith(punctuator, position)) {
        matched = punctuator
        break
      }
    }
    if (matched !== '') {
      position += matched.length
      push({ kind: 'punct', value: matched, position: start })
      continue
    }

    if (char === '=') {
      throw expressionError(
        'unsupported_operation',
        `Assignment is not supported at position ${start}; use "==" to compare`,
      )
    }
    throw expressionError(
      'invalid_syntax',
      `Unexpected character "${char}" at position ${start}`,
    )
  }

  tokens.push({ kind: 'eof', position: source.length })
  return tokens
}

function describeToken(token: Token): string {
  switch (token.kind) {
    case 'number':
      return `number ${token.value}`
    case 'string':
      return 'string literal'
    case 'identifier':
      return `identifier "${token.value}"`
    case 'punct':
      return `"${token.value}"`
    case 'eof':
      return 'end of expression'
  }
}

function unexpectedToken(token: Token): Error {
  return expressionError(
    'invalid_syntax',
    token.kind === 'eof'
      ? 'Unexpected end of expression'
      : `Unexpected ${describeToken(token)} at position ${token.position}`,
  )
}

/* -------------------------------------------------------------------------- */
/* AST                                                                        */
/* -------------------------------------------------------------------------- */

type ExpressionNode =
  | { kind: 'literal'; value: ExpressionValue }
  | { kind: 'array'; items: Array<ExpressionNode> }
  | { kind: 'object'; entries: Array<{ key: string; value: ExpressionNode }> }
  | { kind: 'identifier'; name: string }
  | { kind: 'unary'; operator: string; operand: ExpressionNode }
  | {
      kind: 'binary'
      operator: string
      left: ExpressionNode
      right: ExpressionNode
    }
  | {
      kind: 'ternary'
      test: ExpressionNode
      consequent: ExpressionNode
      alternate: ExpressionNode
    }
  | { kind: 'member'; object: ExpressionNode; property: string }
  | { kind: 'index'; object: ExpressionNode; index: ExpressionNode }
  | { kind: 'call'; callee: string; args: Array<ExpressionNode> }

type BinaryOperatorInfo = {
  precedence: number
  rightAssociative: boolean
}

const BINARY_OPERATORS = new Map<string, BinaryOperatorInfo>([
  ['??', { precedence: 1, rightAssociative: false }],
  ['||', { precedence: 2, rightAssociative: false }],
  ['&&', { precedence: 3, rightAssociative: false }],
  ['==', { precedence: 4, rightAssociative: false }],
  ['!=', { precedence: 4, rightAssociative: false }],
  ['<', { precedence: 5, rightAssociative: false }],
  ['<=', { precedence: 5, rightAssociative: false }],
  ['>', { precedence: 5, rightAssociative: false }],
  ['>=', { precedence: 5, rightAssociative: false }],
  ['+', { precedence: 6, rightAssociative: false }],
  ['-', { precedence: 6, rightAssociative: false }],
  ['*', { precedence: 7, rightAssociative: false }],
  ['/', { precedence: 7, rightAssociative: false }],
  ['%', { precedence: 7, rightAssociative: false }],
  ['**', { precedence: 8, rightAssociative: true }],
])

/** `??` sits at the lowest binary precedence; ternary binds looser still. */
const LOWEST_BINARY_PRECEDENCE = 1
/** Unary operators bind looser than `**` but tighter than `*`: -2 ** 2 === -4. */
const UNARY_OPERAND_PRECEDENCE = 8

function assertDepth(depth: number): void {
  if (depth > EXPRESSION_LIMITS.maxDepth) {
    throw expressionError(
      'budget_exceeded',
      `Expression nesting exceeds the depth budget of ${EXPRESSION_LIMITS.maxDepth}`,
    )
  }
}

type ParserState = {
  tokens: Array<Token>
  index: number
}

function peek(parser: ParserState): Token {
  const token = parser.tokens[parser.index]
  return token ?? { kind: 'eof', position: 0 }
}

function advance(parser: ParserState): Token {
  const token = peek(parser)
  if (token.kind !== 'eof') parser.index += 1
  return token
}

function isPunct(token: Token, value: string): boolean {
  return token.kind === 'punct' && token.value === value
}

function expectPunct(parser: ParserState, value: string): void {
  const token = peek(parser)
  if (!isPunct(token, value)) {
    if (token.kind === 'eof') {
      throw expressionError(
        'invalid_syntax',
        `Expected "${value}" but the expression ended`,
      )
    }
    throw expressionError(
      'invalid_syntax',
      `Expected "${value}" but found ${describeToken(token)} at position ${token.position}`,
    )
  }
  advance(parser)
}

/** Parse a whole source string into an AST. */
function parseTokens(tokens: Array<Token>): ExpressionNode {
  const parser: ParserState = { tokens, index: 0 }
  const node = parseExpression(parser, 1)
  const token = peek(parser)
  if (token.kind !== 'eof') throw unexpectedToken(token)
  return node
}

/** Ternary level: `cond ? a : b`, right associative and non-associative with `??`. */
function parseExpression(parser: ParserState, depth: number): ExpressionNode {
  assertDepth(depth)
  const condition = parseBinary(parser, LOWEST_BINARY_PRECEDENCE, depth)
  if (!isPunct(peek(parser), '?')) return condition
  advance(parser)
  const consequent = parseExpression(parser, depth + 1)
  expectPunct(parser, ':')
  const alternate = parseExpression(parser, depth + 1)
  return { kind: 'ternary', test: condition, consequent, alternate }
}

function parseBinary(
  parser: ParserState,
  minPrecedence: number,
  depth: number,
): ExpressionNode {
  assertDepth(depth)
  let left = parseUnary(parser, depth)
  for (;;) {
    const token = peek(parser)
    if (token.kind !== 'punct') break
    const info = BINARY_OPERATORS.get(token.value)
    if (!info || info.precedence < minPrecedence) break
    advance(parser)
    const nextPrecedence = info.rightAssociative
      ? info.precedence
      : info.precedence + 1
    const right = parseBinary(parser, nextPrecedence, depth + 1)
    left = { kind: 'binary', operator: token.value, left, right }
  }
  return left
}

function parseUnary(parser: ParserState, depth: number): ExpressionNode {
  const token = peek(parser)
  if (
    token.kind === 'punct' &&
    (token.value === '-' || token.value === '+' || token.value === '!')
  ) {
    advance(parser)
    const operand = parseBinary(parser, UNARY_OPERAND_PRECEDENCE, depth + 1)
    return { kind: 'unary', operator: token.value, operand }
  }
  return parsePostfix(parser, depth)
}

function parsePostfix(parser: ParserState, depth: number): ExpressionNode {
  assertDepth(depth)
  let node = parsePrimary(parser, depth)
  for (;;) {
    const token = peek(parser)
    if (isPunct(token, '.')) {
      advance(parser)
      const property = peek(parser)
      if (property.kind !== 'identifier') {
        throw expressionError(
          'invalid_syntax',
          property.kind === 'eof'
            ? 'Expected a property name but the expression ended'
            : `Expected a property name after "." at position ${token.position}`,
        )
      }
      advance(parser)
      if (BLOCKED_NAMES.has(property.value)) {
        throw expressionError(
          'unsupported_operation',
          `Property "${property.value}" is blocked`,
        )
      }
      node = { kind: 'member', object: node, property: property.value }
      continue
    }
    if (isPunct(token, '[')) {
      advance(parser)
      const index = parseExpression(parser, depth + 1)
      expectPunct(parser, ']')
      node = { kind: 'index', object: node, index }
      continue
    }
    if (isPunct(token, '(')) {
      if (node.kind !== 'identifier') {
        throw expressionError(
          'unsupported_operation',
          `Only allowlisted functions can be called (position ${token.position}); method calls are not supported`,
        )
      }
      advance(parser)
      const args: Array<ExpressionNode> = []
      for (;;) {
        if (isPunct(peek(parser), ')')) {
          advance(parser)
          break
        }
        if (args.length >= EXPRESSION_LIMITS.maxArrayLength) {
          throw expressionError(
            'budget_exceeded',
            `Function call "${node.name}" has too many arguments (limit ${EXPRESSION_LIMITS.maxArrayLength})`,
          )
        }
        args.push(parseExpression(parser, depth + 1))
        const separator = peek(parser)
        if (isPunct(separator, ',')) {
          advance(parser)
          continue
        }
        if (isPunct(separator, ')')) {
          advance(parser)
          break
        }
        throw expressionError(
          'invalid_syntax',
          `Expected "," or ")" in the call to "${node.name}" at position ${separator.position}`,
        )
      }
      node = { kind: 'call', callee: node.name, args }
      continue
    }
    break
  }
  return node
}

function parseArrayLiteral(parser: ParserState, depth: number): ExpressionNode {
  const items: Array<ExpressionNode> = []
  while (true) {
    if (isPunct(peek(parser), ']')) {
      advance(parser)
      break
    }
    if (items.length >= EXPRESSION_LIMITS.maxArrayLength) {
      throw expressionError(
        'budget_exceeded',
        `Array literal exceeds the length budget of ${EXPRESSION_LIMITS.maxArrayLength}`,
      )
    }
    items.push(parseExpression(parser, depth + 1))
    const separator = peek(parser)
    if (isPunct(separator, ',')) {
      advance(parser)
      continue
    }
    if (isPunct(separator, ']')) {
      advance(parser)
      break
    }
    throw expressionError(
      'invalid_syntax',
      `Expected "," or "]" in the array literal at position ${separator.position}`,
    )
  }
  return { kind: 'array', items }
}

function parseObjectLiteral(
  parser: ParserState,
  depth: number,
): ExpressionNode {
  const entries: Array<{ key: string; value: ExpressionNode }> = []
  const seen = new Set<string>()
  while (true) {
    if (isPunct(peek(parser), '}')) {
      advance(parser)
      break
    }
    if (entries.length >= EXPRESSION_LIMITS.maxArrayLength) {
      throw expressionError(
        'budget_exceeded',
        `Object literal exceeds the entry budget of ${EXPRESSION_LIMITS.maxArrayLength}`,
      )
    }
    const keyToken = peek(parser)
    let key: string
    if (keyToken.kind === 'identifier') {
      key = keyToken.value
    } else if (keyToken.kind === 'string') {
      key = keyToken.value
    } else if (keyToken.kind === 'number') {
      key = String(keyToken.value)
    } else {
      throw expressionError(
        'invalid_syntax',
        keyToken.kind === 'eof'
          ? 'Unexpected end of expression in the object literal'
          : `Expected a property name at position ${keyToken.position}`,
      )
    }
    advance(parser)
    if (BLOCKED_NAMES.has(key)) {
      throw expressionError(
        'unsupported_operation',
        `Object key "${key}" is blocked`,
      )
    }
    if (seen.has(key)) {
      throw expressionError('invalid_syntax', `Duplicate object key "${key}"`)
    }
    seen.add(key)
    expectPunct(parser, ':')
    const value = parseExpression(parser, depth + 1)
    entries.push({ key, value })
    const separator = peek(parser)
    if (isPunct(separator, ',')) {
      advance(parser)
      continue
    }
    if (isPunct(separator, '}')) {
      advance(parser)
      break
    }
    throw expressionError(
      'invalid_syntax',
      `Expected "," or "}" in the object literal at position ${separator.position}`,
    )
  }
  return { kind: 'object', entries }
}

function parsePrimary(parser: ParserState, depth: number): ExpressionNode {
  assertDepth(depth)
  const token = peek(parser)
  if (token.kind === 'number') {
    advance(parser)
    return { kind: 'literal', value: token.value }
  }
  if (token.kind === 'string') {
    advance(parser)
    return { kind: 'literal', value: token.value }
  }
  if (token.kind === 'identifier') {
    advance(parser)
    if (token.value === 'true') return { kind: 'literal', value: true }
    if (token.value === 'false') return { kind: 'literal', value: false }
    if (token.value === 'null') return { kind: 'literal', value: null }
    if (BLOCKED_NAMES.has(token.value)) {
      throw expressionError(
        'unsupported_operation',
        `Identifier "${token.value}" is blocked`,
      )
    }
    return { kind: 'identifier', name: token.value }
  }
  if (isPunct(token, '(')) {
    advance(parser)
    const node = parseExpression(parser, depth + 1)
    expectPunct(parser, ')')
    return node
  }
  if (isPunct(token, '[')) {
    advance(parser)
    return parseArrayLiteral(parser, depth)
  }
  if (isPunct(token, '{')) {
    advance(parser)
    return parseObjectLiteral(parser, depth)
  }
  throw unexpectedToken(token)
}

/* -------------------------------------------------------------------------- */
/* Interpreter                                                                */
/* -------------------------------------------------------------------------- */

type Scope = {
  values: Record<string, ExpressionValue>
  parent: Scope | null
}

export const GENUI_SHARED_WORK_BUDGET_MESSAGE =
  'The interface exceeded its shared calculation work budget.'

export type ExpressionEvaluationOptions = {
  /** Host-only lookup, called on demand after local variables and before constants. */
  resolve?: (name: string) => ExpressionEvaluationResult | undefined
  /** Counts work across all actual evaluations in one interface state snapshot. */
  takeWork?: (units: number) => boolean
}

type EvaluationState = {
  steps: number
  options: ExpressionEvaluationOptions
}

function takeExpressionWork(
  options: ExpressionEvaluationOptions,
  units: number,
): void {
  if (options.takeWork && !options.takeWork(units))
    throw expressionError('budget_exceeded', GENUI_SHARED_WORK_BUDGET_MESSAGE)
}

function bumpStep(state: EvaluationState, units = 1): void {
  takeExpressionWork(state.options, units)
  state.steps += units
  if (state.steps > EXPRESSION_LIMITS.maxSteps) {
    throw expressionError(
      'budget_exceeded',
      `Expression exceeded the evaluation step budget of ${EXPRESSION_LIMITS.maxSteps}`,
    )
  }
}

function hasOwnKey(
  target: { [key: string]: ExpressionValue },
  key: string,
): boolean {
  return Object.prototype.hasOwnProperty.call(target, key)
}

function describeValue(value: ExpressionValue | undefined): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  if (typeof value === 'number') return `the number ${value}`
  if (typeof value === 'string') return 'a string'
  if (typeof value === 'boolean')
    return `the boolean ${value ? 'true' : 'false'}`
  return 'an object'
}

function finiteResult(value: number, context: string): number {
  if (!Number.isFinite(value)) {
    throw expressionError(
      'invalid_argument',
      `${context} produced a non-finite number; expression results must be finite`,
    )
  }
  return value
}

function checkArrayLength(
  items: Array<ExpressionValue>,
  context: string,
): void {
  if (items.length > EXPRESSION_LIMITS.maxArrayLength) {
    throw expressionError(
      'budget_exceeded',
      `${context} produced ${items.length} items, exceeding the array length budget of ${EXPRESSION_LIMITS.maxArrayLength}`,
    )
  }
}

function checkString(text: string, context: string): string {
  if (text.length > EXPRESSION_LIMITS.maxStringLength) {
    throw expressionError(
      'budget_exceeded',
      `${context} produced a string longer than the ${EXPRESSION_LIMITS.maxStringLength} character budget`,
    )
  }
  return text
}

function requireNumber(value: ExpressionValue, context: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw expressionError(
      'invalid_argument',
      `${context} expects a number, received ${describeValue(value)}`,
    )
  }
  return value
}

function requireArray(
  value: ExpressionValue,
  context: string,
): Array<ExpressionValue> {
  if (!Array.isArray(value)) {
    throw expressionError(
      'invalid_argument',
      `${context} expects an array, received ${describeValue(value)}`,
    )
  }
  return value
}

function requireString(value: ExpressionValue, context: string): string {
  if (typeof value !== 'string') {
    throw expressionError(
      'invalid_argument',
      `${context} expects a string, received ${describeValue(value)}`,
    )
  }
  return checkString(value, context)
}

function requireArity(
  name: string,
  args: Array<ExpressionValue>,
  minimum: number,
  maximum: number = minimum,
): void {
  if (args.length < minimum || args.length > maximum) {
    const expected =
      minimum === maximum ? `${minimum}` : `${minimum} to ${maximum}`
    throw expressionError(
      'invalid_argument',
      `${name}() expects ${expected} argument${expected === '1' ? '' : 's'}, received ${args.length}`,
    )
  }
}

/** Convert a primitive to display text. Arrays and objects are not printable. */
function displayString(value: ExpressionValue, context: string): string {
  if (value === null) return ''
  if (typeof value === 'string') return checkString(value, context)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return String(finiteResult(value, context))
  throw expressionError(
    'invalid_argument',
    `${context} cannot print ${describeValue(value)} as text`,
  )
}

function isTruthy(value: ExpressionValue): boolean {
  if (value === null) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') return value.length > 0
  // Arrays and objects are always truthy, matching JavaScript.
  return true
}

/** Structural equality used by `==`, `!=` and `contains`. No type coercion. */
function valuesEqual(
  left: ExpressionValue,
  right: ExpressionValue,
  depth: number,
  state: EvaluationState,
): boolean {
  bumpStep(state)
  if (depth > EXPRESSION_LIMITS.maxDepth) {
    throw expressionError(
      'budget_exceeded',
      `Comparison exceeds the depth budget of ${EXPRESSION_LIMITS.maxDepth}`,
    )
  }
  if (left === null || right === null) return left === right
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false
    if (left.length !== right.length) return false
    checkArrayLength(left, 'Comparison')
    for (let index = 0; index < left.length; index += 1) {
      if (!valuesEqual(left[index], right[index], depth + 1, state))
        return false
    }
    return true
  }
  const leftIsObject = typeof left === 'object'
  const rightIsObject = typeof right === 'object'
  if (leftIsObject || rightIsObject) {
    if (!leftIsObject || !rightIsObject) return false
    const leftRecord = left as { [key: string]: ExpressionValue }
    const rightRecord = right as { [key: string]: ExpressionValue }
    const leftKeys = Object.keys(leftRecord)
    const rightKeys = Object.keys(rightRecord)
    bumpStep(state, leftKeys.length + rightKeys.length)
    if (leftKeys.length !== rightKeys.length) return false
    for (const key of leftKeys) {
      if (!hasOwnKey(rightRecord, key)) return false
      if (!valuesEqual(leftRecord[key], rightRecord[key], depth + 1, state))
        return false
    }
    return true
  }
  if (typeof left !== typeof right) return false
  if (typeof left === 'string' && typeof right === 'string')
    bumpStep(state, Math.ceil((left.length + right.length) / 64))
  return left === right
}

function resolveIdentifier(
  name: string,
  scope: Scope,
  state: EvaluationState,
): ExpressionValue {
  if (BLOCKED_NAMES.has(name)) {
    throw expressionError(
      'unsupported_operation',
      `Identifier "${name}" is blocked`,
    )
  }
  let current: Scope | null = scope
  while (current !== null) {
    if (hasOwnKey(current.values, name)) {
      const value = current.values[name]
      if (value === undefined) {
        throw expressionError('missing_state', `No state value for "${name}"`)
      }
      return value
    }
    current = current.parent
  }
  const resolved = state.options.resolve?.(name)
  if (resolved) {
    if (resolved.ok) return resolved.value
    throw expressionError(resolved.diagnostic.code, resolved.diagnostic.message)
  }
  // Constants are resolved after caller variables so a variable can shadow them.
  if (name === 'pi') return Math.PI
  if (name === 'e') return Math.E
  throw expressionError('missing_state', `Unknown identifier "${name}"`)
}

function readMember(target: ExpressionValue, key: string): ExpressionValue {
  if (BLOCKED_NAMES.has(key)) {
    throw expressionError(
      'unsupported_operation',
      `Property "${key}" is blocked`,
    )
  }
  if (Array.isArray(target)) {
    if (key === 'length') return target.length
    throw expressionError(
      'unsupported_operation',
      `Arrays have no property "${key}"`,
    )
  }
  if (typeof target === 'string') {
    if (key === 'length') return target.length
    throw expressionError(
      'unsupported_operation',
      `Strings have no property "${key}"`,
    )
  }
  if (target === null) {
    throw expressionError(
      'invalid_argument',
      `Cannot read property "${key}" of null`,
    )
  }
  if (typeof target === 'object') {
    if (hasOwnKey(target, key) && target[key] !== undefined) return target[key]
    throw expressionError('missing_state', `Property "${key}" does not exist`)
  }
  throw expressionError(
    'invalid_argument',
    `Cannot read property "${key}" of ${describeValue(target)}`,
  )
}

function readIndex(
  target: ExpressionValue,
  index: ExpressionValue,
): ExpressionValue {
  if (typeof index === 'string') return readMember(target, index)
  if (typeof index !== 'number' || !Number.isFinite(index)) {
    throw expressionError(
      'invalid_argument',
      `Index must be a number or a string, received ${describeValue(index)}`,
    )
  }
  if (!Number.isInteger(index)) {
    throw expressionError(
      'invalid_argument',
      `Index must be an integer, received ${index}`,
    )
  }
  if (Array.isArray(target)) {
    if (index < 0 || index >= target.length) {
      throw expressionError(
        'invalid_argument',
        `Index ${index} is out of range for an array of length ${target.length}`,
      )
    }
    return target[index]
  }
  if (typeof target === 'string') {
    if (index < 0 || index >= target.length) {
      throw expressionError(
        'invalid_argument',
        `Index ${index} is out of range for a string of length ${target.length}`,
      )
    }
    return target.charAt(index)
  }
  return readMember(target, String(index))
}

function evaluateNode(
  node: ExpressionNode,
  state: EvaluationState,
  scope: Scope,
  depth: number,
): ExpressionValue {
  assertDepth(depth)
  bumpStep(state)
  switch (node.kind) {
    case 'literal':
      return node.value
    case 'array': {
      if (node.items.length > EXPRESSION_LIMITS.maxArrayLength) {
        throw expressionError(
          'budget_exceeded',
          `Array literal exceeds the length budget of ${EXPRESSION_LIMITS.maxArrayLength}`,
        )
      }
      const items: Array<ExpressionValue> = []
      for (const item of node.items) {
        items.push(evaluateNode(item, state, scope, depth + 1))
      }
      return items
    }
    case 'object': {
      const record: { [key: string]: ExpressionValue } = {}
      for (const entry of node.entries) {
        if (BLOCKED_NAMES.has(entry.key)) {
          throw expressionError(
            'unsupported_operation',
            `Object key "${entry.key}" is blocked`,
          )
        }
        record[entry.key] = evaluateNode(entry.value, state, scope, depth + 1)
      }
      return record
    }
    case 'identifier':
      return resolveIdentifier(node.name, scope, state)
    case 'unary': {
      const operand = evaluateNode(node.operand, state, scope, depth + 1)
      if (node.operator === '!') return !isTruthy(operand)
      if (node.operator === '-') {
        return finiteResult(-requireNumber(operand, 'Unary "-"'), 'Unary "-"')
      }
      return requireNumber(operand, 'Unary "+"')
    }
    case 'binary':
      return evaluateBinary(node, state, scope, depth)
    case 'ternary':
      return isTruthy(evaluateNode(node.test, state, scope, depth + 1))
        ? evaluateNode(node.consequent, state, scope, depth + 1)
        : evaluateNode(node.alternate, state, scope, depth + 1)
    case 'member':
      return readMember(
        evaluateNode(node.object, state, scope, depth + 1),
        node.property,
      )
    case 'index':
      return readIndex(
        evaluateNode(node.object, state, scope, depth + 1),
        evaluateNode(node.index, state, scope, depth + 1),
      )
    case 'call':
      return evaluateCall(node, state, scope, depth)
  }
}

function evaluateBinary(
  node: { operator: string; left: ExpressionNode; right: ExpressionNode },
  state: EvaluationState,
  scope: Scope,
  depth: number,
): ExpressionValue {
  // Short-circuit operators never evaluate the right side needlessly.
  if (node.operator === '&&') {
    const left = evaluateNode(node.left, state, scope, depth + 1)
    return isTruthy(left)
      ? evaluateNode(node.right, state, scope, depth + 1)
      : left
  }
  if (node.operator === '||') {
    const left = evaluateNode(node.left, state, scope, depth + 1)
    return isTruthy(left)
      ? left
      : evaluateNode(node.right, state, scope, depth + 1)
  }
  if (node.operator === '??') {
    const left = evaluateNode(node.left, state, scope, depth + 1)
    return left !== null
      ? left
      : evaluateNode(node.right, state, scope, depth + 1)
  }
  const left = evaluateNode(node.left, state, scope, depth + 1)
  const right = evaluateNode(node.right, state, scope, depth + 1)
  return applyBinaryOperator(node.operator, left, right, state)
}

function applyBinaryOperator(
  operator: string,
  left: ExpressionValue,
  right: ExpressionValue,
  state: EvaluationState,
): ExpressionValue {
  switch (operator) {
    case '+':
      return addValues(left, right)
    case '-': {
      const a = requireNumber(left, '"-"')
      const b = requireNumber(right, '"-"')
      return finiteResult(a - b, '"-"')
    }
    case '*': {
      const a = requireNumber(left, '"*"')
      const b = requireNumber(right, '"*"')
      return finiteResult(a * b, '"*"')
    }
    case '/': {
      const a = requireNumber(left, '"/"')
      const b = requireNumber(right, '"/"')
      if (b === 0)
        throw expressionError(
          'invalid_argument',
          'Division by zero is not allowed',
        )
      return finiteResult(a / b, '"/"')
    }
    case '%': {
      const a = requireNumber(left, '"%"')
      const b = requireNumber(right, '"%"')
      if (b === 0)
        throw expressionError(
          'invalid_argument',
          'Division by zero is not allowed in "%"',
        )
      return finiteResult(a % b, '"%"')
    }
    case '**': {
      const a = requireNumber(left, '"**"')
      const b = requireNumber(right, '"**"')
      return finiteResult(Math.pow(a, b), '"**"')
    }
    case '==':
      return valuesEqual(left, right, 1, state)
    case '!=':
      return !valuesEqual(left, right, 1, state)
    case '<':
    case '<=':
    case '>':
    case '>=':
      return compareValues(operator, left, right)
    default:
      throw expressionError(
        'unsupported_operation',
        `Unsupported operator "${operator}"`,
      )
  }
}

function addValues(
  left: ExpressionValue,
  right: ExpressionValue,
): ExpressionValue {
  if (typeof left === 'number' && typeof right === 'number') {
    return finiteResult(left + right, '"+"')
  }
  if (typeof left === 'string' || typeof right === 'string') {
    return checkString(
      displayString(left, '"+"') + displayString(right, '"+"'),
      '"+"',
    )
  }
  throw expressionError(
    'invalid_argument',
    `Cannot add ${describeValue(left)} and ${describeValue(right)}`,
  )
}

function compareValues(
  operator: string,
  left: ExpressionValue,
  right: ExpressionValue,
): boolean {
  if (typeof left === 'number' && typeof right === 'number') {
    if (operator === '<') return left < right
    if (operator === '<=') return left <= right
    if (operator === '>') return left > right
    return left >= right
  }
  if (typeof left === 'string' && typeof right === 'string') {
    if (operator === '<') return left < right
    if (operator === '<=') return left <= right
    if (operator === '>') return left > right
    return left >= right
  }
  throw expressionError(
    'invalid_argument',
    `Cannot compare ${describeValue(left)} with ${describeValue(right)} using "${operator}"`,
  )
}

/* -------------------------------------------------------------------------- */
/* Built-in functions                                                         */
/* -------------------------------------------------------------------------- */

function degreesFromRadians(value: number): number {
  return (value * 180) / Math.PI
}

function radiansFromDegrees(value: number): number {
  return (value * Math.PI) / 180
}

const NUMERIC_FUNCTIONS = new Map<string, (value: number) => number>([
  ['abs', Math.abs],
  ['ceil', Math.ceil],
  ['floor', Math.floor],
  ['trunc', Math.trunc],
  ['sign', Math.sign],
  ['sqrt', Math.sqrt],
  ['exp', Math.exp],
  ['log', Math.log],
  ['log10', Math.log10],
  ['log2', Math.log2],
  ['sin', Math.sin],
  ['cos', Math.cos],
  ['tan', Math.tan],
  ['asin', Math.asin],
  ['acos', Math.acos],
  ['atan', Math.atan],
  ['deg', degreesFromRadians],
  ['rad', radiansFromDegrees],
])

/** Functions whose later arguments are evaluated lazily by the interpreter. */
const LAZY_FUNCTIONS = new Set<string>(['map', 'filter', 'if', 'coalesce'])

function evaluateCall(
  node: { callee: string; args: Array<ExpressionNode> },
  state: EvaluationState,
  scope: Scope,
  depth: number,
): ExpressionValue {
  const name = node.callee
  if (BLOCKED_NAMES.has(name)) {
    throw expressionError(
      'unsupported_operation',
      `Function "${name}" is blocked`,
    )
  }
  if (name === 'random') {
    throw expressionError(
      'unsupported_operation',
      'random() is not available: expressions must be deterministic',
    )
  }
  if (LAZY_FUNCTIONS.has(name)) {
    return evaluateLazyCall(node, state, scope, depth)
  }
  const args: Array<ExpressionValue> = []
  for (const argument of node.args) {
    args.push(evaluateNode(argument, state, scope, depth + 1))
  }
  return callBuiltin(name, args, state)
}

function evaluateLazyCall(
  node: { callee: string; args: Array<ExpressionNode> },
  state: EvaluationState,
  scope: Scope,
  depth: number,
): ExpressionValue {
  const name = node.callee

  if (name === 'if') {
    if (node.args.length !== 3) {
      throw expressionError(
        'invalid_argument',
        `if() expects 3 arguments, received ${node.args.length}`,
      )
    }
    const condition = evaluateNode(node.args[0], state, scope, depth + 1)
    return isTruthy(condition)
      ? evaluateNode(node.args[1], state, scope, depth + 1)
      : evaluateNode(node.args[2], state, scope, depth + 1)
  }

  if (name === 'coalesce') {
    if (node.args.length === 0) {
      throw expressionError(
        'invalid_argument',
        'coalesce() expects at least 1 argument',
      )
    }
    let last: ExpressionValue = null
    for (const argument of node.args) {
      last = evaluateNode(argument, state, scope, depth + 1)
      if (last !== null) return last
    }
    return last
  }

  // map(array, expression) and filter(array, expression).
  if (node.args.length !== 2) {
    throw expressionError(
      'invalid_argument',
      `${name}() expects 2 arguments, received ${node.args.length}`,
    )
  }
  const source = requireArray(
    evaluateNode(node.args[0], state, scope, depth + 1),
    `${name}()`,
  )
  // Caller-supplied arrays may be longer than the budget; fail before looping.
  checkArrayLength(source, `${name}()`)
  const body = node.args[1]
  const bindings: { [key: string]: ExpressionValue } = { item: null, index: 0 }
  const localScope: Scope = { values: bindings, parent: scope }
  const out: Array<ExpressionValue> = []
  for (let index = 0; index < source.length; index += 1) {
    bindings.item = source[index]
    bindings.index = index
    const value = evaluateNode(body, state, localScope, depth + 1)
    if (name === 'map') {
      out.push(value)
    } else if (isTruthy(value)) {
      out.push(source[index])
    }
  }
  checkArrayLength(out, `${name}()`)
  return out
}

function collectNumbers(
  name: string,
  args: Array<ExpressionValue>,
  state: EvaluationState,
): Array<number> {
  if (args.length === 1 && Array.isArray(args[0])) {
    const items = args[0]
    checkArrayLength(items, `${name}()`)
    bumpStep(state, items.length * 2)
    const numbers: Array<number> = []
    for (const item of items) numbers.push(requireNumber(item, `${name}()`))
    return numbers
  }
  if (args.length === 0) {
    throw expressionError(
      'invalid_argument',
      `${name}() expects an array or at least one number`,
    )
  }
  const numbers: Array<number> = []
  for (const argument of args)
    numbers.push(requireNumber(argument, `${name}()`))
  return numbers
}

function roundDigits(value: number, digits: number): number {
  const clamped = Math.min(10, Math.max(0, Math.trunc(digits)))
  const factor = Math.pow(10, clamped)
  const scaled = value * factor
  // Round half away from zero so display values match human expectations.
  const rounded = scaled < 0 ? -Math.round(-scaled) : Math.round(scaled)
  return finiteResult(rounded / factor, 'round()')
}

function formatNumberValue(value: number, digits: number): string {
  const clamped = Math.min(10, Math.max(0, Math.trunc(digits)))
  const fixed = finiteResult(value, 'formatNumber()').toFixed(clamped)
  const negative = fixed.startsWith('-')
  const unsigned = negative ? fixed.slice(1) : fixed
  const dotIndex = unsigned.indexOf('.')
  const integerPart = dotIndex === -1 ? unsigned : unsigned.slice(0, dotIndex)
  const fractionPart = dotIndex === -1 ? '' : unsigned.slice(dotIndex + 1)
  let grouped = ''
  for (let index = 0; index < integerPart.length; index += 1) {
    const remaining = integerPart.length - index
    grouped += integerPart.charAt(index)
    if (remaining > 1 && remaining % 3 === 1) grouped += ','
  }
  const text = fractionPart === '' ? grouped : `${grouped}.${fractionPart}`
  // Suppress "-0" and "-0.00": a signed zero is noise in a UI label.
  const signIsMeaningful = negative && /[1-9]/.test(unsigned)
  return signIsMeaningful ? `-${text}` : text
}

// Convert bounded numeric HSL channels to a canonical opaque CSS hex color.
function hslHex(hue: number, saturation: number, lightness: number): string {
  const h = ((hue % 360) + 360) % 360
  const s = Math.max(0, Math.min(100, saturation)) / 100
  const l = Math.max(0, Math.min(100, lightness)) / 100
  const chroma = s * Math.min(l, 1 - l)
  function channel(offset: number) {
    const k = (offset + h / 30) % 12
    const value = l - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, '0')
  }
  return '#' + channel(0) + channel(8) + channel(4)
}

function normalizeSliceIndex(value: number, length: number): number {
  const integer = Math.trunc(value)
  const offset = integer < 0 ? length + integer : integer
  return Math.min(Math.max(offset, 0), length)
}

function callBuiltin(
  name: string,
  args: Array<ExpressionValue>,
  state: EvaluationState,
): ExpressionValue {
  const numericFunction = NUMERIC_FUNCTIONS.get(name)
  if (numericFunction) {
    requireArity(name, args, 1, 1)
    return finiteResult(
      numericFunction(requireNumber(args[0], `${name}()`)),
      `${name}()`,
    )
  }

  switch (name) {
    case 'hsl':
      requireArity(name, args, 3, 3)
      return hslHex(
        requireNumber(args[0], 'hsl()'),
        requireNumber(args[1], 'hsl()'),
        requireNumber(args[2], 'hsl()'),
      )
    case 'pow': {
      requireArity(name, args, 2, 2)
      return finiteResult(
        Math.pow(
          requireNumber(args[0], 'pow()'),
          requireNumber(args[1], 'pow()'),
        ),
        'pow()',
      )
    }
    case 'atan2': {
      requireArity(name, args, 2, 2)
      return finiteResult(
        Math.atan2(
          requireNumber(args[0], 'atan2()'),
          requireNumber(args[1], 'atan2()'),
        ),
        'atan2()',
      )
    }
    case 'hypot': {
      if (args.length === 0)
        throw expressionError(
          'invalid_argument',
          'hypot() expects at least 1 argument',
        )
      const numbers: Array<number> = []
      for (const argument of args)
        numbers.push(requireNumber(argument, 'hypot()'))
      return finiteResult(Math.hypot(...numbers), 'hypot()')
    }
    case 'round': {
      requireArity(name, args, 1, 2)
      const value = requireNumber(args[0], 'round()')
      const digits = args.length === 2 ? requireNumber(args[1], 'round()') : 0
      return roundDigits(value, digits)
    }
    case 'clamp': {
      requireArity(name, args, 3, 3)
      const value = requireNumber(args[0], 'clamp()')
      const lower = requireNumber(args[1], 'clamp()')
      const upper = requireNumber(args[2], 'clamp()')
      if (lower > upper) {
        throw expressionError(
          'invalid_argument',
          'clamp() needs a lower bound that is not above the upper bound',
        )
      }
      return Math.min(upper, Math.max(lower, value))
    }
    case 'lerp': {
      requireArity(name, args, 3, 3)
      const from = requireNumber(args[0], 'lerp()')
      const to = requireNumber(args[1], 'lerp()')
      const ratio = requireNumber(args[2], 'lerp()')
      return finiteResult(from + (to - from) * ratio, 'lerp()')
    }
    case 'min':
    case 'max': {
      const numbers = collectNumbers(name, args, state)
      if (numbers.length === 0) {
        throw expressionError(
          'invalid_argument',
          `${name}() needs at least one value`,
        )
      }
      return name === 'min' ? Math.min(...numbers) : Math.max(...numbers)
    }
    case 'len': {
      requireArity(name, args, 1, 1)
      const value = args[0]
      if (Array.isArray(value)) return value.length
      if (typeof value === 'string') return value.length
      if (value !== null && typeof value === 'object') {
        const count = Object.keys(value).length
        bumpStep(state, count)
        return count
      }
      throw expressionError(
        'invalid_argument',
        `len() expects an array, string or object, received ${describeValue(value)}`,
      )
    }
    case 'sum': {
      const numbers = collectNumbers(name, args, state)
      let total = 0
      for (const number of numbers) total += number
      return finiteResult(total, 'sum()')
    }
    case 'average': {
      const numbers = collectNumbers(name, args, state)
      if (numbers.length === 0) {
        throw expressionError(
          'invalid_argument',
          'average() needs at least one value',
        )
      }
      let total = 0
      for (const number of numbers) total += number
      return finiteResult(total / numbers.length, 'average()')
    }
    case 'median': {
      const numbers = collectNumbers(name, args, state)
      if (numbers.length === 0) {
        throw expressionError(
          'invalid_argument',
          'median() needs at least one value',
        )
      }
      const sorted = numbers.slice().sort(function (left, right) {
        bumpStep(state)
        return left - right
      })
      const middle = Math.floor(sorted.length / 2)
      if (sorted.length % 2 === 1) return sorted[middle]
      return finiteResult((sorted[middle - 1] + sorted[middle]) / 2, 'median()')
    }
    case 'sort': {
      requireArity(name, args, 1, 1)
      const items = requireArray(args[0], 'sort()')
      checkArrayLength(items, 'sort()')
      bumpStep(state, items.length * 3)
      const allNumbers = items.every(function (item) {
        return typeof item === 'number'
      })
      const allStrings = items.every(function (item) {
        return typeof item === 'string'
      })
      if (!allNumbers && !allStrings) {
        throw expressionError(
          'invalid_argument',
          'sort() expects an array of only numbers or only strings',
        )
      }
      const copy = items.slice()
      if (allNumbers) {
        copy.sort(function (left, right) {
          bumpStep(state)
          return requireNumber(left, 'sort()') - requireNumber(right, 'sort()')
        })
      } else {
        // Code-unit order, never localeCompare: results must not depend on the
        // browser locale.
        copy.sort(function (left, right) {
          bumpStep(state)
          const a = requireString(left, 'sort()')
          const b = requireString(right, 'sort()')
          if (a === b) return 0
          return a < b ? -1 : 1
        })
      }
      return copy
    }
    case 'reverse': {
      requireArity(name, args, 1, 1)
      const items = requireArray(args[0], 'reverse()')
      checkArrayLength(items, 'reverse()')
      bumpStep(state, items.length * 2)
      return items.slice().reverse()
    }
    case 'slice': {
      requireArity(name, args, 2, 3)
      const items = requireArray(args[0], 'slice()')
      checkArrayLength(items, 'slice()')
      const start = normalizeSliceIndex(
        requireNumber(args[1], 'slice()'),
        items.length,
      )
      const end =
        args.length === 3
          ? normalizeSliceIndex(requireNumber(args[2], 'slice()'), items.length)
          : items.length
      bumpStep(state, Math.max(0, end - start))
      const out = items.slice(start, Math.max(start, end))
      checkArrayLength(out, 'slice()')
      return out
    }
    case 'join': {
      requireArity(name, args, 1, 2)
      const items = requireArray(args[0], 'join()')
      checkArrayLength(items, 'join()')
      bumpStep(state, items.length)
      const separator =
        args.length === 2 ? requireString(args[1], 'join()') : ','
      let text = ''
      for (let index = 0; index < items.length; index += 1) {
        if (index > 0) text = checkString(text + separator, 'join()')
        text = checkString(
          text + displayString(items[index], 'join()'),
          'join()',
        )
      }
      return text
    }
    case 'concat': {
      requireArity(name, args, 2, 2)
      const left = args[0]
      const right = args[1]
      if (Array.isArray(left) && Array.isArray(right)) {
        checkArrayLength(left, 'concat()')
        checkArrayLength(right, 'concat()')
        bumpStep(state, left.length + right.length)
        const out = left.concat(right)
        checkArrayLength(out, 'concat()')
        return out
      }
      return checkString(
        displayString(left, 'concat()') + displayString(right, 'concat()'),
        'concat()',
      )
    }
    case 'contains': {
      requireArity(name, args, 2, 2)
      const haystack = args[0]
      const needle = args[1]
      if (Array.isArray(haystack)) {
        checkArrayLength(haystack, 'contains()')
        for (const item of haystack) {
          if (valuesEqual(item, needle, 1, state)) return true
        }
        return false
      }
      if (typeof haystack === 'string') {
        bumpStep(state, Math.ceil(haystack.length / 32))
        return haystack.includes(displayString(needle, 'contains()'))
      }
      if (haystack !== null && typeof haystack === 'object') {
        const key = displayString(needle, 'contains()')
        if (BLOCKED_NAMES.has(key)) return false
        return hasOwnKey(haystack, key)
      }
      throw expressionError(
        'invalid_argument',
        `contains() expects an array, string or object, received ${describeValue(haystack)}`,
      )
    }
    case 'first':
    case 'last': {
      requireArity(name, args, 1, 1)
      const value = args[0]
      if (Array.isArray(value)) {
        if (value.length === 0)
          throw expressionError(
            'invalid_argument',
            `${name}() needs a non-empty array`,
          )
        return name === 'first' ? value[0] : value[value.length - 1]
      }
      if (typeof value === 'string') {
        if (value.length === 0)
          throw expressionError(
            'invalid_argument',
            `${name}() needs a non-empty string`,
          )
        return name === 'first'
          ? value.charAt(0)
          : value.charAt(value.length - 1)
      }
      throw expressionError(
        'invalid_argument',
        `${name}() expects an array or string, received ${describeValue(value)}`,
      )
    }
    case 'range': {
      requireArity(name, args, 2, 3)
      const start = requireNumber(args[0], 'range()')
      const stop = requireNumber(args[1], 'range()')
      const step =
        args.length === 3
          ? requireNumber(args[2], 'range()')
          : stop >= start
            ? 1
            : -1
      if (step === 0)
        throw expressionError(
          'invalid_argument',
          'range() needs a step that is not zero',
        )
      if (start < stop && step < 0) {
        throw expressionError(
          'invalid_argument',
          'range() needs a positive step when start is below stop',
        )
      }
      if (start > stop && step > 0) {
        throw expressionError(
          'invalid_argument',
          'range() needs a negative step when start is above stop',
        )
      }
      const out: Array<ExpressionValue> = []
      const limit = EXPRESSION_LIMITS.maxRangeLength
      if (step > 0) {
        for (let value = start; value < stop; value += step) {
          bumpStep(state)
          out.push(value)
          if (out.length > limit) {
            throw expressionError(
              'budget_exceeded',
              `range() exceeded the length budget of ${limit}`,
            )
          }
        }
      } else {
        for (let value = start; value > stop; value += step) {
          bumpStep(state)
          out.push(value)
          if (out.length > limit) {
            throw expressionError(
              'budget_exceeded',
              `range() exceeded the length budget of ${limit}`,
            )
          }
        }
      }
      return out
    }
    case 'upper': {
      requireArity(name, args, 1, 1)
      return checkString(
        requireString(args[0], 'upper()').toUpperCase(),
        'upper()',
      )
    }
    case 'lower': {
      requireArity(name, args, 1, 1)
      return checkString(
        requireString(args[0], 'lower()').toLowerCase(),
        'lower()',
      )
    }
    case 'trim': {
      requireArity(name, args, 1, 1)
      return checkString(requireString(args[0], 'trim()').trim(), 'trim()')
    }
    case 'replace': {
      requireArity(name, args, 3, 3)
      const text = requireString(args[0], 'replace()')
      const find = requireString(args[1], 'replace()')
      const replacement = requireString(args[2], 'replace()')
      if (find === '') {
        throw expressionError(
          'invalid_argument',
          'replace() needs a non-empty search string',
        )
      }
      bumpStep(state, Math.ceil(text.length / 32))
      const parts = text.split(find)
      const count = parts.length - 1
      const size = text.length + count * (replacement.length - find.length)
      if (size > EXPRESSION_LIMITS.maxStringLength)
        throw expressionError(
          'budget_exceeded',
          'replace() would exceed the string length budget',
        )
      bumpStep(state, count + Math.ceil(size / 32))
      return parts.join(replacement)
    }
    case 'padStart':
    case 'padEnd': {
      requireArity(name, args, 2, 3)
      const text = requireString(args[0], `${name}()`)
      const length = Math.trunc(requireNumber(args[1], `${name}()`))
      const fill = args.length === 3 ? requireString(args[2], `${name}()`) : ' '
      if (fill === '')
        throw expressionError(
          'invalid_argument',
          `${name}() needs a non-empty fill string`,
        )
      if (length > EXPRESSION_LIMITS.maxStringLength) {
        throw expressionError(
          'budget_exceeded',
          `${name}() target length ${length} exceeds the string budget of ${EXPRESSION_LIMITS.maxStringLength}`,
        )
      }
      if (length <= text.length) return text
      bumpStep(state, Math.ceil((length - text.length) / fill.length))
      let padding = ''
      while (padding.length + fill.length <= length - text.length) {
        padding += fill
      }
      padding = padding.slice(0, length - text.length)
      return name === 'padStart' ? padding + text : text + padding
    }
    case 'formatNumber': {
      requireArity(name, args, 1, 2)
      const value = requireNumber(args[0], 'formatNumber()')
      const digits =
        args.length === 2 ? requireNumber(args[1], 'formatNumber()') : 0
      return checkString(formatNumberValue(value, digits), 'formatNumber()')
    }
    case 'toNumber': {
      requireArity(name, args, 1, 1)
      const value = args[0]
      if (typeof value === 'number') return finiteResult(value, 'toNumber()')
      if (typeof value === 'boolean') return value ? 1 : 0
      if (value === null) return 0
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed === '') {
          throw expressionError(
            'invalid_argument',
            'toNumber() cannot convert an empty string',
          )
        }
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) {
          throw expressionError(
            'invalid_argument',
            'toNumber() cannot convert the supplied string',
          )
        }
        return parsed
      }
      throw expressionError(
        'invalid_argument',
        `toNumber() expects a number, string, boolean or null, received ${describeValue(value)}`,
      )
    }
    case 'toString': {
      requireArity(name, args, 1, 1)
      return displayString(args[0], 'toString()')
    }
    default:
      throw expressionError(
        'unsupported_operation',
        `Unknown function "${name}"`,
      )
  }
}

/* -------------------------------------------------------------------------- */
/* Result validation and public API                                            */
/* -------------------------------------------------------------------------- */

/**
 * Validate the produced tree: no non-finite numbers, bounded strings, bounded
 * arrays and a bounded total node count. Runs iteratively so a deep result can
 * never overflow the stack.
 */
function assertResultLimits(
  root: ExpressionValue,
  options: ExpressionEvaluationOptions,
): void {
  const pending: Array<ExpressionValue> = [root]
  let visited = 0
  while (pending.length > 0) {
    const value = pending.pop()
    takeExpressionWork(options, 1)
    visited += 1
    if (visited > EXPRESSION_LIMITS.maxResultNodes) {
      throw expressionError(
        'budget_exceeded',
        `Expression result has more than ${EXPRESSION_LIMITS.maxResultNodes} values`,
      )
    }
    if (typeof value === 'undefined') {
      // Caller-supplied variables can carry undefined; it is not a valid value.
      throw expressionError(
        'missing_state',
        'Expression result contains undefined',
      )
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw expressionError(
          'invalid_argument',
          'Expression result contains a non-finite number',
        )
      }
      continue
    }
    if (typeof value === 'string') {
      takeExpressionWork(
        options,
        Math.ceil(
          Math.min(value.length, EXPRESSION_LIMITS.maxStringLength) / 64,
        ),
      )
      if (value.length > EXPRESSION_LIMITS.maxStringLength) {
        throw expressionError(
          'budget_exceeded',
          `Expression result contains a string longer than ${EXPRESSION_LIMITS.maxStringLength} characters`,
        )
      }
      continue
    }
    if (Array.isArray(value)) {
      if (value.length > EXPRESSION_LIMITS.maxArrayLength) {
        throw expressionError(
          'budget_exceeded',
          `Expression result contains an array longer than ${EXPRESSION_LIMITS.maxArrayLength} items`,
        )
      }
      for (const item of value) pending.push(item)
      continue
    }
    if (value !== null && typeof value === 'object') {
      const keys = Object.keys(value)
      if (keys.length > EXPRESSION_LIMITS.maxArrayLength) {
        throw expressionError(
          'budget_exceeded',
          `Expression result contains an object with more than ${EXPRESSION_LIMITS.maxArrayLength} keys`,
        )
      }
      for (const key of keys) pending.push(value[key])
      continue
    }
    if (value !== null && typeof value !== 'boolean') {
      throw expressionError(
        'invalid_argument',
        'Expression result must be JSON data',
      )
    }
  }
}

function readExpression(
  source: string,
  onStrictEquality?: (position: number) => void,
): ExpressionNode {
  if (typeof source !== 'string') {
    throw expressionError(
      'invalid_argument',
      'Expression source must be a string',
    )
  }
  if (source.length > EXPRESSION_LIMITS.maxSourceLength) {
    throw expressionError(
      'budget_exceeded',
      `Expression source is too long: ${source.length} characters exceeds the budget of ${EXPRESSION_LIMITS.maxSourceLength}`,
    )
  }
  if (source.trim() === '') {
    throw expressionError('invalid_syntax', 'Expression is empty')
  }
  return parseTokens(tokenize(source, onStrictEquality))
}

export function expressionDependencies(
  source: string,
):
  | { ok: true; names: Array<string>; source: string }
  | { ok: false; diagnostic: ExpressionDiagnostic } {
  try {
    const removals = new Set<number>()
    const ast = readExpression(source, function (position) {
      removals.add(position)
    })
    const names = new Set<string>()
    // Iterative traversal also covers long flat left-associative ASTs.
    const queue: Array<{ node: ExpressionNode; itemScope: boolean }> = [
      { node: ast, itemScope: false },
    ]
    while (queue.length) {
      const { node, itemScope } = queue.pop()!
      function push(child: ExpressionNode, scoped = itemScope): void {
        queue.push({ node: child, itemScope: scoped })
      }
      switch (node.kind) {
        case 'identifier':
          if (!itemScope || (node.name !== 'item' && node.name !== 'index'))
            names.add(node.name)
          break
        case 'literal':
          break
        case 'array':
          for (const item of node.items) push(item)
          break
        case 'object':
          for (const entry of node.entries) push(entry.value)
          break
        case 'unary':
          push(node.operand)
          break
        case 'binary':
          push(node.right)
          push(node.left)
          break
        case 'ternary':
          push(node.alternate)
          push(node.consequent)
          push(node.test)
          break
        case 'member':
          push(node.object)
          break
        case 'index':
          push(node.index)
          push(node.object)
          break
        case 'call':
          for (let index = node.args.length - 1; index >= 0; index -= 1) {
            push(
              node.args[index],
              itemScope ||
                (index === 1 &&
                  (node.callee === 'map' || node.callee === 'filter')),
            )
          }
      }
    }
    // Normalize only lexed operator characters; quoted text remains intact.
    const normalized = removals.size
      ? source
          .split('')
          .filter(function (_, index) {
            return !removals.has(index)
          })
          .join('')
      : source
    return { ok: true, names: [...names].sort(), source: normalized }
  } catch (error) {
    return { ok: false, diagnostic: getExpressionDiagnostic(error) }
  }
}

function getExpressionDiagnostic(error: unknown): ExpressionDiagnostic {
  return {
    code:
      error instanceof ExpressionDiagnosticError
        ? error.code
        : 'invalid_argument',
    message: error instanceof Error ? error.message : String(error),
  }
}

/**
 * Evaluate an expression. Throws an Error with a descriptive message on any
 * syntax error, budget violation or runtime error.
 */
export function evaluateExpression(
  source: string,
  variables?: Record<string, ExpressionValue>,
  options: ExpressionEvaluationOptions = {},
): ExpressionValue {
  if (typeof source === 'string')
    takeExpressionWork(
      options,
      Math.ceil(
        Math.min(source.length, EXPRESSION_LIMITS.maxSourceLength) / 16,
      ),
    )
  const ast = readExpression(source)
  const state: EvaluationState = { steps: 0, options }
  const value = evaluateNode(
    ast,
    state,
    { values: variables ?? {}, parent: null },
    1,
  )
  assertResultLimits(value, options)
  return value
}

/** Evaluate without throwing; failures come back as `{ ok: false, error }`. */
export function tryEvaluateExpression(
  source: string,
  variables?: Record<string, ExpressionValue>,
  options?: ExpressionEvaluationOptions,
): ExpressionEvaluationResult {
  try {
    return { ok: true, value: evaluateExpression(source, variables, options) }
  } catch (error) {
    const diagnostic = getExpressionDiagnostic(error)
    return { ok: false, error: diagnostic.message, diagnostic }
  }
}
