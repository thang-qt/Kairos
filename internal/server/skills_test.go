package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
)

type skillFallback struct{}

func (skillFallback) Execute(_ context.Context, call ProviderToolCall) (WebToolResult, error) {
	return WebToolResult{Content: "delegated " + call.Name}, nil
}

func TestBuiltInSkillLoader(t *testing.T) {
	ctx := context.Background()
	runtime := newSkillRuntime(skillFallback{}, genUISkills)
	definition := runtime.definition()
	properties := definition.Parameters.(map[string]any)["properties"].(map[string]any)
	ids := properties["id"].(map[string]any)["enum"].([]string)
	if len(ids) != len(genUISkills) || !definition.Strict {
		t.Fatalf("loader tool has an invalid schema: %#v", definition)
	}
	for _, raw := range []string{
		`{"id":"../../etc/passwd"}`, `{"id":"https://example.com/"}`, `{"id":"genui-composition","path":"x"}`,
		`{"id":null}`, `{"id":"genui-composition"} trailing`, `{}`, `[]`, strings.Repeat(" ", 257) + `{}`,
	} {
		if _, err := runtime.Execute(ctx, ProviderToolCall{Name: loadSkillToolName, ArgsJSON: raw}); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	valid := ProviderToolCall{Name: loadSkillToolName, ArgsJSON: `{"id":"genui-interaction"}`, Args: map[string]any{"ignored": "parsed anew from raw JSON"}}
	loaded, err := runtime.Execute(ctx, valid)
	if err != nil || loaded.Content != strings.TrimSpace(genUIInteractionSkill) {
		t.Fatalf("load failed: %v", err)
	}
	recalled, err := runtime.Execute(ctx, valid)
	if err != nil || strings.Contains(recalled.Content, "# GenUI interaction") {
		t.Fatalf("repeated loads should not return the guide: %v", err)
	}
	history := skillHistoryResult(valid, loaded)
	if strings.Contains(history.Content, "# GenUI interaction") || !strings.Contains(history.Content, "genui-interaction") {
		t.Fatalf("bad persisted skill result: %s", history.Content)
	}
	other := ProviderToolCall{Name: "some_other_tool"}
	if result, err := runtime.Execute(ctx, other); err != nil || result.Content != "delegated some_other_tool" {
		t.Fatalf("unrelated tool did not reach the fallback: %v", err)
	}
	ctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := runtime.Execute(ctx, valid); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled load returned %v", err)
	}
}

func TestGenUISkillsPrompt(t *testing.T) {
	prompt, enabled := appendGenUISkillsPrompt("Base instructions")
	if !enabled || !strings.HasPrefix(prompt, "Base instructions") ||
		!strings.Contains(prompt, "AVAILABLE COMPONENTS") || !strings.Contains(prompt, "AVAILABLE ACTIONS") ||
		!strings.Contains(prompt, "load_skill") || !strings.Contains(prompt, "- send_message:") {
		t.Fatalf("unexpected hybrid prompt (%d bytes, enabled=%t)", len(prompt), enabled)
	}
	for _, guide := range genUISkills {
		if len(guide.body) == 0 || len(guide.body) > maxSkillBytes || strings.Contains(prompt, strings.TrimSpace(guide.body)) {
			t.Fatalf("guide %q is missing, oversized, or already in eager prompt", guide.id)
		}
	}
	if len(prompt) >= len(appendGenUIPrompt("Base instructions")) {
		t.Fatal("hybrid eager prompt is not shorter")
	}
	if _, ok := skillCatalogReference("catalog format changed"); ok {
		t.Fatal("incomplete catalog must not enable skills mode")
	}
}

func TestGenUISkillsModeConfig(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("GENUI_PROMPT_MODE", "")
	if config, err := LoadConfig(); err != nil || config.GenUIPromptMode != genUIPromptFull {
		t.Fatalf("default mode: %q %v", config.GenUIPromptMode, err)
	}
	t.Setenv("GENUI_PROMPT_MODE", genUIPromptSkills)
	if config, err := LoadConfig(); err != nil || config.GenUIPromptMode != genUIPromptSkills {
		t.Fatalf("skills mode: %q %v", config.GenUIPromptMode, err)
	}
	t.Setenv("GENUI_PROMPT_MODE", "unknown")
	if _, err := LoadConfig(); err == nil {
		t.Fatal("unknown mode should be rejected")
	}
}

type skillsTestDriver struct {
	fakeProviderDriver
	requests chan ChatGenerationRequest
}

func (driver *skillsTestDriver) GenerateChatStream(ctx context.Context, provider resolvedProvider, req ChatGenerationRequest, onDelta func(ChatGenerationDelta) error) (ChatGenerationResult, error) {
	if isFakeTitleGenerationRequest(req) {
		return driver.fakeProviderDriver.GenerateChatStream(ctx, provider, req, onDelta)
	}
	driver.requests <- req
	for _, message := range req.Messages {
		if message.Role == "tool" {
			return driver.fakeProviderDriver.GenerateChatStream(ctx, provider, req, onDelta)
		}
	}
	for _, tool := range req.Tools {
		if tool.Name == loadSkillToolName {
			call := ProviderToolCall{ID: "test-skill", Name: loadSkillToolName, ArgsJSON: `{"id":"genui-interaction"}`}
			if err := onDelta(ChatGenerationDelta{ToolCalls: []ProviderToolCall{call}}); err != nil {
				return ChatGenerationResult{}, err
			}
			return ChatGenerationResult{ToolCalls: []ProviderToolCall{call}}, nil
		}
	}
	return driver.fakeProviderDriver.GenerateChatStream(ctx, provider, req, onDelta)
}

func TestGenUISkillsProviderRound(t *testing.T) {
	for _, tt := range []struct {
		name          string
		mode          string
		serverEnabled bool
		userEnabled   bool
		wantSkill     bool
	}{
		{"explicit hybrid", genUIPromptSkills, true, true, true},
		{"full default", genUIPromptFull, true, true, false},
		{"account disabled", genUIPromptSkills, true, false, false},
		{"server disabled", genUIPromptSkills, false, true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			server := newTestApp(t, func(config *Config) {
				config.SystemProviderEnabled = true
				config.SystemProviderStaticModels = []string{"test-model"}
				config.GenUIEnabled = tt.serverEnabled
				config.GenUIPromptMode = tt.mode
			})
			driver := &skillsTestDriver{
				fakeProviderDriver: fakeProviderDriver{
					models: []ProviderModel{{ID: "test-model", ProviderRef: "system:system-default"}},
					output: "Final answer.",
				},
				requests: make(chan ChatGenerationRequest, 4),
			}
			server.app.providers.drivers[openAIProviderKind] = driver
			cookie := signupAndRequireCookie(t, server, "genui-skills@example.com")
			setting := performJSONRequest(t, server.handler, http.MethodPatch, "/api/me/preferences", UpdateUserPreferencesInput{GenUIEnabled: &tt.userEnabled}, []*http.Cookie{cookie})
			assertStatusCode(t, setting, http.StatusOK)
			create := performJSONRequest(t, server.handler, http.MethodPost, "/api/sessions", createSessionRequest{Label: "GenUI skill"}, []*http.Cookie{cookie})
			assertStatusCode(t, create, http.StatusCreated)
			var session sessionMutationResponse
			decodeResponseJSON(t, create, &session)
			send := performJSONRequest(t, server.handler, http.MethodPost, "/api/sessions/"+session.FriendlyID+"/messages", sendMessageRequest{Message: "Design a live calculator", Model: "test-model"}, []*http.Cookie{cookie})
			assertStatusCode(t, send, http.StatusOK)
			waitForAssistantMessage(t, server, cookie, session.FriendlyID)

			requests := make([]ChatGenerationRequest, 0, len(driver.requests))
			for len(driver.requests) > 0 {
				requests = append(requests, <-driver.requests)
			}
			wantRounds := 1
			if tt.wantSkill {
				wantRounds = 2
			}
			if len(requests) != wantRounds {
				t.Fatalf("got %d provider rounds; want %d", len(requests), wantRounds)
			}
			if strings.Contains(requests[0].SystemPrompt, "load_skill") != tt.wantSkill {
				t.Fatalf("skill advertisement does not match expected mode")
			}
			if !tt.wantSkill {
				return
			}
			var found bool
			for _, message := range requests[1].Messages {
				if message.Role == "tool" && message.ToolCallID == "test-skill" && len(message.Parts) == 1 &&
					message.Parts[0].Text == strings.TrimSpace(genUIInteractionSkill) {
					found = true
					break
				}
			}
			if !found {
				t.Fatal("second provider round did not receive the skill guide")
			}
			history := performJSONRequest(t, server.handler, http.MethodGet, "/api/sessions/"+session.FriendlyID+"/history", nil, []*http.Cookie{cookie})
			assertStatusCode(t, history, http.StatusOK)
			if body := history.Body.String(); strings.Contains(body, "# GenUI interaction") ||
				!strings.Contains(body, "Loaded built-in skill genui-interaction") {
				t.Fatalf("history did not keep only the skill receipt: %s", body)
			}
		})
	}
}
