package mathtools

import (
	"context"
	"math"
	"strconv"
	"strings"
	"testing"
)

func TestExactExpressions(t *testing.T) {
	for _, tc := range []struct{ expr, want string }{
		{"2*(7-3)", "8"}, {"2^3^2", "512"}, {"-2^2", "-4"}, {"(-2)^2", "4"},
		{"2^-3", "0.125"}, {"0.1+0.2", "0.3"}, {"1.25e-2*80", "1"},
		{"9007199254740993+1", "9007199254740994"}, {"2^100", "1267650600228229401496703205376"},
		{"sqrt(81)", "9"}, {"sqrt(9/16)", "0.75"}, {"factorial(0)", "1"},
		{"factorial(25)", "15511210043330985984000000"}, {"combinations(10,3)", "120"},
		{"permutations(10,3)", "720"}, {"permutations(0,0)", "1"},
		{"floor(-3/2)", "-2"}, {"ceil(-3/2)", "-1"}, {"round(-3/2)", "-2"},
		{"trunc(-3/2)", "-1"}, {"abs(-5/2)", "2.5"}, {"-5%3", "-2"}, {"mod(5,3)", "2"},
		{"min(1,2,3)", "1"}, {"max(1,2,3)", "3"}, {"pow(2,3)", "8"},
		{"15/100*240", "36"},
	} {
		t.Run(tc.expr, func(t *testing.T) {
			got, err := Evaluate(context.Background(), tc.expr, 0)
			if err != nil || got.Value != tc.want || got.Approximate {
				t.Fatalf("got %#v, %v, want exact %s", got, err, tc.want)
			}
		})
	}
}

func TestPrecisionAndApproximation(t *testing.T) {
	r, err := Evaluate(context.Background(), "1/3", 64)
	if err != nil || r.Exact != "1/3" || r.Precision != 64 || !r.Approximate || r.Value != "0."+strings.Repeat("3", 64) {
		t.Fatalf("rational result = %#v, %v", r, err)
	}
	r, err = Evaluate(context.Background(), "123456789", 3)
	if err != nil || r.Exact != "123456789" || !r.Approximate || r.Value != "1.23e+08" {
		t.Fatalf("rounded result = %#v, %v", r, err)
	}
	for _, tc := range []struct {
		expr string
		want float64
	}{
		{"sin(rad(45))^2", 0.5}, {"cos(pi)", -1}, {"log(100,10)", 2}, {"ln(e)", 1}, {"sqrt(2)", math.Sqrt2},
	} {
		r, err = Evaluate(context.Background(), tc.expr, 64)
		f, parseErr := strconv.ParseFloat(r.Value, 64)
		if err != nil || parseErr != nil || !r.Approximate || r.Precision != 17 || math.Abs(f-tc.want) > 1e-14 {
			t.Fatalf("%s: got %#v, %v, want %g", tc.expr, r, err, tc.want)
		}
	}
}

func TestRejectInvalidOrExpensiveExpressions(t *testing.T) {
	for _, expr := range []string{
		"", "1/0", "0^-1", "sqrt(-1)", "ln(0)", "log(10,1)", "exp(9999)", "(-1)^0.5",
		"unknown(1)", "foo", "sin()", "sin(1,2)", "factorial(501)", "combinations(5,6)",
		"2^100000", "2^4096", "1e-999999999", "1e999999999", "1;2", "1|sin()", "1==1",
		"let a = 1; a", "a.b", "[1,2]", "now()", "1 // comment", "map(1,2)", "2(3)",
		strings.Repeat("(", 65) + "1" + strings.Repeat(")", 65), strings.Repeat("1+", 300) + "1", strings.Repeat("1", 2049),
	} {
		t.Run(expr[:min(len(expr), 48)], func(t *testing.T) {
			if r, err := Evaluate(context.Background(), expr, 0); err == nil {
				t.Fatalf("unexpected successful result %#v", r)
			}
		})
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Evaluate(ctx, "2+2", 0); err != context.Canceled {
		t.Fatalf("cancellation=%v", err)
	}
}

func BenchmarkEvaluate(b *testing.B) {
	for _, expr := range []string{"2*(7-3)", "sin(rad(45))^2 + sqrt(81)", "factorial(200)/factorial(199)"} {
		b.Run(expr, func(b *testing.B) {
			for b.Loop() {
				if _, err := Evaluate(context.Background(), expr, 0); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

func FuzzEvaluate(f *testing.F) {
	for _, v := range []string{"2+2", "sin(rad(45))", "1e-9999999", "1..2", "(((((", "factorial(3)", "min(1, 2)"} {
		f.Add(v)
	}
	f.Fuzz(func(t *testing.T, expr string) {
		r, err := Evaluate(context.Background(), expr, 0)
		if err == nil && r.Value == "" {
			t.Fatal("empty success")
		}
	})
}
