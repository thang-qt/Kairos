package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/thang/kairos/internal/mathtools"
)

const mathEvalToolName = "math_eval"

func buildMathTools() []ProviderTool {
	return []ProviderTool{{
		Name:        mathEvalToolName,
		Description: "Evaluate a self-contained real-number mathematical expression locally. Supports exact integer and decimal/rational arithmetic, powers, common scientific functions, factorial and combinations. Trig uses radians; use rad(45) for degrees. No variables, units, matrices, complex numbers, or code execution.",
		Parameters: map[string]any{
			"type":                 "object",
			"additionalProperties": false,
			"properties": map[string]any{
				"expr":      map[string]any{"type": "string", "maxLength": mathtools.MaxExpressionBytes, "description": "Mathematical expression, e.g. 2*(7-3), 15/100*240, sin(rad(45))^2, sqrt(81), log(100,10), combinations(10,3). Use explicit multiplication and ^ for power."},
				"precision": map[string]any{"type": "integer", "description": "Optional significant digits for display. Exact arithmetic supports up to 64; floating-point functions up to 17.", "minimum": 1, "maximum": mathtools.MaxPrecision},
			},
			"required": []string{"expr"},
		},
	}}
}

func evalMath(ctx context.Context, args map[string]any) (WebToolResult, error) {
	for key := range args {
		if key != "expr" && key != "precision" {
			return WebToolResult{}, fmt.Errorf("unknown math_eval argument %q", key)
		}
	}
	expr, ok := args["expr"].(string)
	if !ok || strings.TrimSpace(expr) == "" {
		return WebToolResult{}, errors.New("math_eval expr is required")
	}
	expr = strings.TrimSpace(expr)
	precision := 0
	if raw, supplied := args["precision"]; supplied {
		if f, ok := raw.(float64); ok && (math.IsNaN(f) || math.IsInf(f, 0) || f != math.Trunc(f) || f < 1 || f > mathtools.MaxPrecision) {
			return WebToolResult{}, errors.New("math_eval precision must be an integer between 1 and 64")
		}
		precision = intFromAny(raw, 0)
		if precision < 1 || precision > mathtools.MaxPrecision {
			return WebToolResult{}, errors.New("math_eval precision must be an integer between 1 and 64")
		}
	}
	result, err := mathtools.Evaluate(ctx, expr, precision)
	if err != nil {
		return WebToolResult{}, err
	}
	output := map[string]any{"expr": expr, "result": result.Value, "approximate": result.Approximate}
	if result.Exact != "" {
		output["exact"] = result.Exact
	}
	if result.Precision > 0 {
		output["precision"] = result.Precision
	}
	content, err := json.Marshal(output)
	if err != nil {
		return WebToolResult{}, err
	}
	return WebToolResult{Content: string(content), Details: output}, nil
}
