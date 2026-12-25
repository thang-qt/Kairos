package server

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
)

type forbiddenMathTransport struct{ t *testing.T }

func (p forbiddenMathTransport) RoundTrip(*http.Request) (*http.Response, error) {
	p.t.Fatal("local math_eval attempted network I/O")
	return nil, nil
}

func TestNativeMathRuntime(t *testing.T) {
	runtime := NewWebToolRuntime(WebToolRuntimeConfig{HTTPClient: &http.Client{Transport: forbiddenMathTransport{t}}})
	r, err := runtime.Execute(context.Background(), ProviderToolCall{Name: mathEvalToolName, ArgsJSON: `{"expr":"0.1 + 0.2"}`})
	if err != nil || r.Details["result"] != "0.3" || r.Details["approximate"] != false {
		t.Fatalf("math result = %#v, %v", r, err)
	}
	var result map[string]any
	if err := json.Unmarshal([]byte(r.Content), &result); err != nil || result["result"] != "0.3" || result["expr"] != "0.1 + 0.2" {
		t.Fatalf("content=%#v, %v", result, err)
	}
	for _, args := range []string{`{}`, `{"expr":"1/0"}`, `{"expr":"2+2","precision":2.5}`, `{"expr":"2+2","precision":65}`, `{"expr":"2+2","other":1}`} {
		if _, err := runtime.Execute(context.Background(), ProviderToolCall{Name: mathEvalToolName, ArgsJSON: args}); err == nil {
			t.Fatalf("expected error for %s", args)
		}
	}
	if tools := buildRuntimeTools(false, false); len(tools) != 0 {
		t.Fatalf("disabled math tools=%#v", tools)
	}
	if tools := buildRuntimeTools(false, true); len(tools) != 1 || tools[0].Name != mathEvalToolName {
		t.Fatalf("tools=%#v", tools)
	}
}

type nativeMathDriver struct {
	requests []ChatGenerationRequest
}

func (d *nativeMathDriver) Kind() string { return openAIProviderKind }

func (d *nativeMathDriver) ListModels(context.Context, resolvedProvider) ([]ProviderModel, error) {
	return []ProviderModel{{ID: "test-model", Object: "model", OwnedBy: "test"}}, nil
}

func (d *nativeMathDriver) GenerateChatStream(_ context.Context, _ resolvedProvider, req ChatGenerationRequest, onDelta func(ChatGenerationDelta) error) (ChatGenerationResult, error) {
	d.requests = append(d.requests, req)
	if len(d.requests) == 1 {
		call := ProviderToolCall{ID: "math-call", Name: mathEvalToolName, ArgsJSON: `{"expr":"2^100"}`}
		if err := onDelta(ChatGenerationDelta{ToolCalls: []ProviderToolCall{call}}); err != nil {
			return ChatGenerationResult{}, err
		}
		return ChatGenerationResult{Model: "test-model", ToolCalls: []ProviderToolCall{call}}, nil
	}
	if err := onDelta(ChatGenerationDelta{Text: "Done."}); err != nil {
		return ChatGenerationResult{}, err
	}
	return ChatGenerationResult{Model: "test-model", OutputText: "Done.", TotalTokens: 12}, nil
}

func TestNativeMathAgentRoundTrip(t *testing.T) {
	for _, enabled := range []bool{true, false} {
		name := "disabled"
		if enabled {
			name = "enabled"
		}
		t.Run(name, func(t *testing.T) {
			app := newTestApp(t, func(c *Config) {
				c.SystemProviderEnabled = true
				c.SystemProviderLabel = "Test provider"
				c.SystemProviderStaticModels = []string{"test-model"}
			})
			driver := &nativeMathDriver{}
			app.app.providers.drivers[openAIProviderKind] = driver
			cookie := signupAndRequireCookie(t, app, "native-math-"+name+"@example.com")
			create := performJSONRequest(t, app.handler, http.MethodPost, "/api/sessions", createSessionRequest{}, []*http.Cookie{cookie})
			assertStatusCode(t, create, http.StatusCreated)
			var created sessionMutationResponse
			decodeResponseJSON(t, create, &created)
			send := performJSONRequest(t, app.handler, http.MethodPost, "/api/sessions/"+created.FriendlyID+"/messages", sendMessageRequest{Message: "Calculate 2^100", Model: "test-model", MathTools: enabled}, []*http.Cookie{cookie})
			assertStatusCode(t, send, http.StatusOK)
			var sent SubmitTurnResult
			decodeResponseJSON(t, send, &sent)
			waitForRunStatus(t, app, sent.RunID, "completed")
			if len(driver.requests) != 2 {
				t.Fatalf("requests=%d", len(driver.requests))
			}
			first := driver.requests[0]
			advertised := false
			for _, tool := range first.Tools {
				if tool.Name == mathEvalToolName {
					advertised = true
				}
			}
			if advertised != enabled {
				t.Fatalf("advertised=%v, enabled=%v", advertised, enabled)
			}
			second := driver.requests[1]
			msg := second.Messages[len(second.Messages)-1]
			if msg.Role != "tool" || msg.ToolCallID != "math-call" {
				t.Fatalf("tool result=%#v", msg)
			}
			if enabled {
				var result map[string]any
				if err := json.Unmarshal([]byte(msg.Parts[0].Text), &result); err != nil || result["result"] != "1267650600228229401496703205376" {
					t.Fatalf("result=%#v error=%v", result, err)
				}
			} else if msg.Parts[0].Text != "math_eval is disabled for this run" {
				t.Fatalf("disabled tool response=%#v", msg)
			}
		})
	}
}
