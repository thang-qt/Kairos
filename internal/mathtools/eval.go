// Package mathtools evaluates a deliberately small mathematical expression language.
// Expr supplies the parser; the only executed operations are explicitly handled here.
package mathtools

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"

	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/conf"
	"github.com/expr-lang/expr/parser"
)

const (
	MaxExpressionBytes = 2048
	MaxPrecision       = 64
	maxNodes           = 256
	maxDepth           = 64
	maxBits            = 4096
	defaultDigits      = 15
)

type Result struct {
	Value       string
	Exact       string
	Approximate bool
	Precision   int
}

type number struct {
	rat   *big.Rat
	float float64
}

func integer(n int64) number { return number{rat: new(big.Rat).SetInt64(n)} }

func approximate(n float64) (number, error) {
	if math.IsNaN(n) || math.IsInf(n, 0) {
		return number{}, errors.New("result is undefined or outside the finite numeric range")
	}
	return number{float: n}, nil
}

func checked(r *big.Rat) (number, error) {
	if r.Num().BitLen() > maxBits || r.Denom().BitLen() > maxBits {
		return number{}, errors.New("exact result exceeds the 4096-bit limit")
	}
	return number{rat: r}, nil
}

func (n number) asFloat() (float64, error) {
	if n.rat == nil {
		return n.float, nil
	}
	f, _ := n.rat.Float64()
	if math.IsInf(f, 0) || (f == 0 && n.rat.Sign() != 0) {
		return 0, errors.New("argument outside the floating-point range")
	}
	return f, nil
}

func (n number) sign() int {
	if n.rat != nil {
		return n.rat.Sign()
	}
	if n.float < 0 {
		return -1
	}
	if n.float > 0 {
		return 1
	}
	return 0
}

func (n number) boundedInt(limit int64) (int64, error) {
	if n.rat != nil && n.rat.IsInt() && n.rat.Num().IsInt64() {
		v := n.rat.Num().Int64()
		if v >= -limit && v <= limit {
			return v, nil
		}
	} else if n.rat == nil && n.float == math.Trunc(n.float) && math.Abs(n.float) <= float64(limit) {
		return int64(n.float), nil
	}
	return 0, fmt.Errorf("expected an integer between %d and %d", -limit, limit)
}

// Evaluate parses only bounded real-valued expressions. All elementary rational
// arithmetic uses math/big. Transcendental functions use the Go math library.
func Evaluate(ctx context.Context, source string, precision int) (result Result, err error) {
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	source = strings.TrimSpace(source)
	if source == "" {
		return Result{}, errors.New("expression is required")
	}
	if len(source) > MaxExpressionBytes {
		return Result{}, errors.New("expression exceeds 2048 bytes")
	}
	if precision < 0 || precision > MaxPrecision {
		return Result{}, errors.New("precision must be between 1 and 64")
	}
	// Restrict the lexical surface as well as the parsed AST, so operators
	// rewritten by Expr (such as pipes) cannot enter the allowlist.
	nesting := 0
	for _, ch := range source {
		switch {
		case ch == '(':
			nesting++
			if nesting > maxDepth {
				return Result{}, errors.New("expression is nested too deeply")
			}
		case ch == ')':
			nesting--
			if nesting < 0 {
				return Result{}, errors.New("unbalanced parentheses")
			}
		case ch >= '0' && ch <= '9', ch >= 'a' && ch <= 'z', ch >= 'A' && ch <= 'Z',
			strings.ContainsRune("+-*/%^.,_ \t\r\n", ch):
		default:
			return Result{}, fmt.Errorf("unsupported character %q", ch)
		}
	}
	if nesting != 0 {
		return Result{}, errors.New("unbalanced parentheses")
	}
	if strings.Contains(source, "//") || strings.Contains(source, "/*") {
		return Result{}, errors.New("comments are not supported")
	}

	// The parser is a third-party dependency. Never let a malformed expression
	// panic the chat process; do not expose any panic payload to callers.
	defer func() {
		if recover() != nil {
			result, err = Result{}, errors.New("invalid mathematical expression")
		}
	}()
	cfg := conf.CreateNew()
	cfg.MaxNodes = maxNodes
	// The parser normally recognizes Expr builtins. Treat them as ordinary
	// named calls and only dispatch the mathematical allowlist below.
	for name := range cfg.Builtins {
		cfg.Disabled[name] = true
	}
	tree, err := parser.ParseWithConfig(source, cfg)
	if err != nil {
		return Result{}, fmt.Errorf("invalid expression: %w", err)
	}
	state := evaluator{ctx: ctx, source: source}
	n, err := state.eval(tree.Node, 0)
	if err != nil {
		return Result{}, err
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	return format(n, precision), nil
}

type evaluator struct {
	ctx    context.Context
	source string
	nodes  int
}

func (e *evaluator) eval(node ast.Node, depth int) (number, error) {
	if err := e.ctx.Err(); err != nil {
		return number{}, err
	}
	e.nodes++
	if depth > maxDepth || e.nodes > maxNodes {
		return number{}, errors.New("expression is too complex")
	}
	switch n := node.(type) {
	case *ast.IntegerNode:
		return integer(int64(n.Value)), nil
	case *ast.FloatNode:
		// Keep the source decimal exactly, instead of retaining the parser's
		// already-rounded float64. ASCII was checked before parsing.
		loc := n.Location()
		literal := strings.ReplaceAll(e.source[loc.From:loc.To], "_", "")
		if i := strings.IndexAny(literal, "eE"); i >= 0 {
			exp, err := strconv.Atoi(literal[i+1:])
			if err != nil || exp < -1024 || exp > 1024 {
				return number{}, errors.New("decimal exponent is out of range")
			}
		}
		r, ok := new(big.Rat).SetString(literal)
		if !ok {
			return number{}, errors.New("invalid decimal literal")
		}
		return checked(r)
	case *ast.IdentifierNode:
		switch n.Value {
		case "pi", "PI":
			return approximate(math.Pi)
		case "e", "E":
			return approximate(math.E)
		case "tau":
			return approximate(2 * math.Pi)
		default:
			return number{}, fmt.Errorf("unknown constant %q", n.Value)
		}
	case *ast.UnaryNode:
		v, err := e.eval(n.Node, depth+1)
		if err != nil {
			return number{}, err
		}
		switch n.Operator {
		case "+":
			return v, nil
		case "-":
			if v.rat != nil {
				return checked(new(big.Rat).Neg(v.rat))
			}
			return approximate(-v.float)
		}
		return number{}, fmt.Errorf("unsupported unary operator %q", n.Operator)
	case *ast.BinaryNode:
		switch n.Operator {
		case "+", "-", "*", "/", "%", "^", "**":
		default:
			return number{}, fmt.Errorf("unsupported operator %q", n.Operator)
		}
		a, err := e.eval(n.Left, depth+1)
		if err != nil {
			return number{}, err
		}
		b, err := e.eval(n.Right, depth+1)
		if err != nil {
			return number{}, err
		}
		return binary(n.Operator, a, b)
	case *ast.CallNode:
		id, ok := n.Callee.(*ast.IdentifierNode)
		if !ok {
			return number{}, errors.New("only named mathematical functions are allowed")
		}
		return e.call(id.Value, n.Arguments, depth)
	default:
		return number{}, errors.New("only numeric expressions and mathematical functions are supported")
	}
}

func binary(op string, a, b number) (number, error) {
	if (op == "/" || op == "%") && b.sign() == 0 {
		return number{}, errors.New("division by zero")
	}
	if op == "^" || op == "**" {
		if a.sign() == 0 && b.sign() < 0 {
			return number{}, errors.New("zero cannot be raised to a negative power")
		}
		if a.rat != nil && b.rat != nil && b.rat.IsInt() {
			exponent, err := b.boundedInt(maxBits)
			if err != nil {
				return number{}, err
			}
			absExp := exponent
			if absExp < 0 {
				absExp = -absExp
			}
			if int64(max(a.rat.Num().BitLen(), a.rat.Denom().BitLen()))*absExp > maxBits {
				return number{}, errors.New("power exceeds the exact result size limit")
			}
			exp := big.NewInt(absExp)
			r := new(big.Rat).SetFrac(new(big.Int).Exp(a.rat.Num(), exp, nil), new(big.Int).Exp(a.rat.Denom(), exp, nil))
			if exponent < 0 {
				r.Inv(r)
			}
			return checked(r)
		}
	}
	if a.rat != nil && b.rat != nil {
		r := new(big.Rat)
		switch op {
		case "+":
			return checked(r.Add(a.rat, b.rat))
		case "-":
			return checked(r.Sub(a.rat, b.rat))
		case "*":
			return checked(r.Mul(a.rat, b.rat))
		case "/":
			return checked(r.Quo(a.rat, b.rat))
		case "%":
			q := new(big.Rat).Quo(a.rat, b.rat)
			truncated := new(big.Int).Quo(q.Num(), q.Denom())
			return checked(r.Sub(a.rat, new(big.Rat).Mul(b.rat, new(big.Rat).SetInt(truncated))))
		}
	}
	x, err := a.asFloat()
	if err != nil {
		return number{}, err
	}
	y, err := b.asFloat()
	if err != nil {
		return number{}, err
	}
	switch op {
	case "+":
		return approximate(x + y)
	case "-":
		return approximate(x - y)
	case "*":
		return approximate(x * y)
	case "/":
		return approximate(x / y)
	case "%":
		return approximate(math.Mod(x, y))
	case "^", "**":
		return approximate(math.Pow(x, y))
	default:
		return number{}, fmt.Errorf("unsupported operator %q", op)
	}
}

var unaryFunctions = map[string]func(float64) float64{
	"sqrt": math.Sqrt, "cbrt": math.Cbrt,
	"sin": math.Sin, "cos": math.Cos, "tan": math.Tan,
	"asin": math.Asin, "acos": math.Acos, "atan": math.Atan,
	"sinh": math.Sinh, "cosh": math.Cosh, "tanh": math.Tanh,
	"exp": math.Exp, "ln": math.Log, "log10": math.Log10, "log2": math.Log2,
	"abs": math.Abs, "floor": math.Floor, "ceil": math.Ceil, "round": math.Round, "trunc": math.Trunc,
	"rad": func(x float64) float64 { return x * math.Pi / 180 },
	"deg": func(x float64) float64 { return x * 180 / math.Pi },
}

func (e *evaluator) call(name string, args []ast.Node, depth int) (number, error) {
	if len(args) > 32 {
		return number{}, errors.New("function accepts at most 32 arguments")
	}
	values := make([]number, len(args))
	for i, arg := range args {
		v, err := e.eval(arg, depth+1)
		if err != nil {
			return number{}, err
		}
		values[i] = v
	}
	if fn, ok := unaryFunctions[name]; ok {
		if len(values) != 1 {
			return number{}, fmt.Errorf("%s expects one argument", name)
		}
		v := values[0]
		if v.rat != nil {
			switch name {
			case "abs":
				return checked(new(big.Rat).Abs(v.rat))
			case "sqrt":
				n, d := v.rat.Num(), v.rat.Denom()
				if n.Sign() >= 0 {
					p, q := new(big.Int).Sqrt(n), new(big.Int).Sqrt(d)
					if new(big.Int).Mul(p, p).Cmp(n) == 0 && new(big.Int).Mul(q, q).Cmp(d) == 0 {
						return checked(new(big.Rat).SetFrac(p, q))
					}
				}
			case "floor", "ceil", "trunc", "round":
				q, r := new(big.Int), new(big.Int)
				q.QuoRem(v.rat.Num(), v.rat.Denom(), r)
				if r.Sign() != 0 {
					if name == "floor" && v.sign() < 0 {
						q.Sub(q, big.NewInt(1))
					}
					if name == "ceil" && v.sign() > 0 {
						q.Add(q, big.NewInt(1))
					}
					if name == "round" && new(big.Int).Lsh(new(big.Int).Abs(r), 1).Cmp(v.rat.Denom()) >= 0 {
						q.Add(q, big.NewInt(int64(v.sign())))
					}
				}
				return checked(new(big.Rat).SetInt(q))
			}
		}
		f, err := v.asFloat()
		if err != nil {
			return number{}, err
		}
		return approximate(fn(f))
	}
	switch name {
	case "pow", "mod", "atan2", "hypot":
		if len(values) != 2 {
			return number{}, fmt.Errorf("%s expects two arguments", name)
		}
		if name == "pow" {
			return binary("^", values[0], values[1])
		}
		if name == "mod" {
			return binary("%", values[0], values[1])
		}
		a, err := values[0].asFloat()
		if err != nil {
			return number{}, err
		}
		b, err := values[1].asFloat()
		if err != nil {
			return number{}, err
		}
		if name == "atan2" {
			return approximate(math.Atan2(a, b))
		}
		return approximate(math.Hypot(a, b))
	case "log":
		if len(values) < 1 || len(values) > 2 {
			return number{}, errors.New("log expects one or two arguments")
		}
		x, err := values[0].asFloat()
		if err != nil {
			return number{}, err
		}
		if len(values) == 1 {
			return approximate(math.Log(x))
		}
		b, err := values[1].asFloat()
		if err != nil {
			return number{}, err
		}
		if b <= 0 || b == 1 {
			return number{}, errors.New("logarithm base must be positive and not 1")
		}
		return approximate(math.Log(x) / math.Log(b))
	case "factorial":
		if len(values) != 1 {
			return number{}, errors.New("factorial expects one argument")
		}
		n, err := values[0].boundedInt(500)
		if err != nil || n < 0 {
			return number{}, errors.New("factorial expects an integer from 0 to 500")
		}
		return checked(new(big.Rat).SetInt(new(big.Int).MulRange(1, n)))
	case "combinations", "binomial", "permutations":
		if len(values) != 2 {
			return number{}, fmt.Errorf("%s expects two arguments", name)
		}
		n, err := values[0].boundedInt(500)
		if err != nil || n < 0 {
			return number{}, errors.New("n must be an integer from 0 to 500")
		}
		k, err := values[1].boundedInt(n)
		if err != nil || k < 0 {
			return number{}, errors.New("k must be an integer between 0 and n")
		}
		z := new(big.Int)
		if name == "permutations" {
			z.MulRange(n-k+1, n)
		} else {
			z.Binomial(n, k)
		}
		return checked(new(big.Rat).SetInt(z))
	case "min", "max":
		if len(values) == 0 {
			return number{}, fmt.Errorf("%s expects at least one argument", name)
		}
		v := values[0]
		for _, n := range values[1:] {
			cmp := 0
			if v.rat != nil && n.rat != nil {
				cmp = n.rat.Cmp(v.rat)
			} else {
				x, err := n.asFloat()
				if err != nil {
					return number{}, err
				}
				y, err := v.asFloat()
				if err != nil {
					return number{}, err
				}
				if x < y {
					cmp = -1
				} else if x > y {
					cmp = 1
				}
			}
			if name == "min" && cmp < 0 || name == "max" && cmp > 0 {
				v = n
			}
		}
		return v, nil
	default:
		return number{}, fmt.Errorf("unknown mathematical function %q", name)
	}
}

func format(n number, requested int) Result {
	digits := requested
	if digits == 0 {
		digits = defaultDigits
	}
	if n.rat == nil {
		digits = min(digits, 17)
		return Result{Value: strconv.FormatFloat(n.float, 'g', digits, 64), Approximate: true, Precision: digits}
	}
	exact := n.rat.RatString()
	if requested == 0 && n.rat.IsInt() {
		return Result{Value: exact}
	}
	// Sufficient binary precision for the requested decimal display digits.
	// Retain the exact fraction whenever the display has been rounded.
	value := new(big.Float).SetPrec(256).SetRat(n.rat).Text('g', digits)
	parsed, ok := new(big.Rat).SetString(value)
	if ok && parsed.Cmp(n.rat) == 0 {
		return Result{Value: value, Precision: digits}
	}
	return Result{Value: value, Exact: exact, Approximate: true, Precision: digits}
}
