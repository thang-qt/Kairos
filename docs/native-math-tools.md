# Native math evaluator

Kairos evaluates `math_eval` locally in its Go backend. No network request,
MathJS service, API key, subprocess, or code execution is involved. The
existing Math tools setting and tool history remain compatible.

## Tool contract

```json
{ "expr": "sin(rad(45))^2 + sqrt(81)", "precision": 12 }
```

Use explicit multiplication, parentheses, and `^` (or `**`) for powers.
Trigonometry uses radians; `rad(45)` converts degrees to radians.

Supported operations:

- Arithmetic: `+`, `-`, `*`, `/`, `%`, `^`, unary signs.
- Constants: `pi`, `e`, `tau`.
- Roots, exponential, logarithms, trigonometric and hyperbolic functions:
  `sqrt`, `cbrt`, `exp`, `ln`, `log` (optional base), `log2`,
  `log10`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`,
  `sinh`, `cosh`, `tanh`, `hypot`.
- Utilities: `abs`, `floor`, `ceil`, `round`, `trunc`, `rad`,
  `deg`, `min`, `max`, `pow`, `mod`, `factorial`,
  `combinations` (alias `binomial`), `permutations`.

Integer and decimal/rational operations use `math/big`. For example,
`0.1+0.2` returns `0.3` exactly, and `2^100` is not limited to
floating-point integer precision. Decimal literals and scientific notation
are preserved where the parser accepts them; exceptionally large integer
literals may be expressed as powers. Non-rational scientific functions use
Go's `math` library. Formatting uses up to 64 significant digits for
exact arithmetic and 17 for floating-point operations (15 default). An
exact integer result is printed in full when no precision is requested.
When the display rounds an exact value, the exact reduced rational is also
available in the result. For example:

```json
{
  "expr": "1/3",
  "result": "0.333333333333333",
  "exact": "1/3",
  "approximate": true,
  "precision": 15
}
```

The expression parser is Expr, but Kairos does not run its general expression
VM or allow arbitrary code. Only a narrow AST and explicit pure mathematical
functions are evaluated. The evaluator is in `internal/mathtools`.

Limits: 2048-byte input, 256 AST nodes, 64 levels of nesting, 4096-bit
rational numerator/denominator, and bounded power/factorial/combinatorics.
Cancellation is checked before, during and after evaluation. No variables,
assignment, I/O, collections, code execution, or host access. Unsupported
operations, invalid domains and non-finite results return tool errors.

This first implementation replaces the remote calculator with a real-scalar
calculator, not a complete MathJS clone. Unit conversions, matrix algebra,
complex arithmetic, symbolic algebra and a general computation sandbox are
deferred. They would require explicitly scoped numerical or execution tools;
the model-facing description does not advertise them.
