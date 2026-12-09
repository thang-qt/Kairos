package server

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
)

type genUIRepairTestDriver struct {
	run func(context.Context, ChatGenerationRequest, func(ChatGenerationDelta) error) (ChatGenerationResult, error)
}

func (driver genUIRepairTestDriver) Kind() string { return "test" }
func (driver genUIRepairTestDriver) ListModels(context.Context, resolvedProvider) ([]ProviderModel, error) {
	return nil, nil
}
func (driver genUIRepairTestDriver) GenerateChatStream(ctx context.Context, _ resolvedProvider, req ChatGenerationRequest, send func(ChatGenerationDelta) error) (ChatGenerationResult, error) {
	return driver.run(ctx, req, send)
}

func TestGenUIRepairLifecycle(t *testing.T) {
	const prefix = "Résumé before.\r\n```genui\r\n"
	const body = "<Interface><Box flexGrow={90}/></Interface>\r\n"
	const fixed = "<Interface><Box flexGrow={1}/></Interface>"
	const tail = "```\r\nUnchanged footer."
	const stable = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	for _, tc := range []string{"accepted", "wrong_fingerprint", "tool_call", "cancelled", "invalid_output", "invalid_original"} {
		t.Run(tc, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			inspectCalls, providerCalls := 0, 0
			r := &genUIRepairer{
				slots: make(chan struct{}, 1),
				inspect: func(_ context.Context, text string) (genUIRepairInspection, error) {
					inspectCalls++
					span := genUIRepairRange{Start: len(prefix), End: len(text) - len(tail)}
					b := genUIRepairBlock{ID: "block-1", Fingerprint: stable, Range: &span}
					if inspectCalls == 1 {
						if text != prefix+body+tail {
							t.Fatalf("unexpected original transcript %q", text)
						}
						b.Repairable = tc != "invalid_original"
						b.Diagnostics = []genUIRepairDiagnostic{{Code: "invalid_value", Prop: "flexGrow", ElementKey: "auto-1"}}
					} else {
						if text != prefix+fixed+"\r\n"+tail {
							t.Fatalf("unexpected replacement transcript %q", text)
						}
						b.Committed = true
						if tc == "wrong_fingerprint" {
							b.Fingerprint = strings.Repeat("b", 64)
						}
					}
					return genUIRepairInspection{Blocks: []genUIRepairBlock{b}}, nil
				},
			}
			driver := genUIRepairTestDriver{run: func(ctx context.Context, req ChatGenerationRequest, send func(ChatGenerationDelta) error) (ChatGenerationResult, error) {
				providerCalls++
				if req.Model != "same-model" || len(req.Tools) != 0 || req.ToolChoice != nil ||
					req.Advanced == nil || req.Advanced.MaxTokens == nil || *req.Advanced.MaxTokens != 2048 ||
					len(req.Messages) != 1 || !strings.Contains(req.Messages[0].Parts[0].Text, "flexGrow") {
					t.Fatalf("unbounded or incorrect request: %#v", req)
				}
				repaired := ChatGenerationResult{OutputText: fixed, PromptTokens: 20, CompletionTokens: 10, TotalTokens: 30}
				switch tc {
				case "tool_call":
					repaired.ToolCalls = []ProviderToolCall{{ID: "cannot-execute"}}
					if send(ChatGenerationDelta{ToolCalls: repaired.ToolCalls}) == nil {
						t.Fatal("tool call accepted")
					}
					return repaired, errors.New("tool call")
				case "cancelled":
					cancel()
					return repaired, ctx.Err()
				case "invalid_output":
					repaired.OutputText = "```genui\n" + fixed + "\n```"
				}
				return repaired, nil
			}}
			result := ChatGenerationResult{TotalTokens: 10, TextSegments: []ProviderTextSegment{
				{Text: prefix + body[:5], Phase: "final_answer", ItemID: "one"},
				{Text: body[5:] + tail, Phase: "final_answer", ItemID: "two"},
			}}
			r.attempt(ctx, driver, resolvedProvider{}, "same-model", "render a layout", &result)
			want := prefix + body + tail
			wantCalls, wantInspect := 1, 1
			switch tc {
			case "accepted":
				want = prefix + fixed + "\r\n" + tail
				wantInspect = 2
				if result.TextSegments[1].ItemID != "two" || result.TextSegments[1].Text != tail {
					t.Fatalf("lost suffix segment metadata: %#v", result.TextSegments)
				}
			case "wrong_fingerprint":
				wantInspect = 2
			case "invalid_original":
				wantCalls = 0
			}
			got, _ := genUIRepairText(&result)
			if got != want || providerCalls != wantCalls || inspectCalls != wantInspect {
				t.Fatalf("got %q, provider calls %d, inspections %d", got, providerCalls, inspectCalls)
			}
			if result.TotalTokens != 10+int64(wantCalls*30) {
				t.Fatalf("did not track repair usage, got %d", result.TotalTokens)
			}
		})
	}
}

func TestGenUIRepairSkipsDisabledAndNonFinal(t *testing.T) {
	r, err := newGenUIRepairer("")
	if err != nil || r != nil {
		t.Fatalf("repair must default off: %#v %v", r, err)
	}
	result := ChatGenerationResult{TextSegments: []ProviderTextSegment{{Text: "hidden ```genui", Phase: "commentary"}}}
	r.attempt(context.Background(), nil, resolvedProvider{}, "", "", &result)
	if _, ok := genUIRepairText(&result); ok {
		t.Fatal("commentary should not be offered to repair")
	}
}

// The normal Go suite does not require Node. Run this bridge test explicitly
// in an environment containing the frontend dependencies and Node.js 24.
func TestGenUIRepairNodeBridge(t *testing.T) {
	entry := os.Getenv("GENUI_REPAIR_TEST_VALIDATOR")
	if entry == "" {
		t.Skip("GENUI_REPAIR_TEST_VALIDATOR not configured")
	}
	r, err := newGenUIRepairer(entry)
	if err != nil {
		t.Fatal(err)
	}
	const invalid = "<Interface><Box flexGrow={90}/><Metric label=\"Value\" value={7}/></Interface>"
	const valid = "<Interface><Box flexGrow={1}/><Metric label=\"Value\" value={7}/></Interface>"
	const prefix = "Résumé 🧪\r\n```genui\r\n"
	const suffix = "\r\n```\r\nProse."
	result := ChatGenerationResult{TextSegments: []ProviderTextSegment{
		{Text: prefix + invalid[:5], Phase: "final_answer"},
		{Text: invalid[5:] + suffix, Phase: "final_answer"},
	}}
	driver := genUIRepairTestDriver{run: func(context.Context, ChatGenerationRequest, func(ChatGenerationDelta) error) (ChatGenerationResult, error) {
		return ChatGenerationResult{OutputText: valid}, nil
	}}
	r.attempt(context.Background(), driver, resolvedProvider{}, "fake", "preserve the metric", &result)
	if result.OutputText != prefix+valid+suffix {
		t.Fatalf("real validator did not accept the repaired block: %v", result.Details)
	}
}

func TestGenUIRepairOutputLimitAppliesToCopy(t *testing.T) {
	output := &boundedRepairOutput{}
	// Hide Reader.WriteTo, which otherwise shortcuts io.Copy.
	source := struct{ io.Reader }{strings.NewReader(strings.Repeat("x", genUIRepairInputLimit+1))}
	if _, err := io.Copy(output, source); err == nil || output.buffer.Len() > genUIRepairInputLimit {
		t.Fatal("validator should reject oversized stdout")
	}
}
