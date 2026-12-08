package server

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestGenUISkillsPrompt(t *testing.T) {
	prompt, enabled := appendGenUISkillsPrompt("Base instructions")
	if !enabled || !strings.HasPrefix(prompt, "Base instructions") ||
		!strings.Contains(prompt, "AVAILABLE COMPONENTS") ||
		!strings.Contains(prompt, "load_skill") {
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
	if !strings.Contains(prompt, "<Interface>") || strings.Contains(prompt, "JSON Patch") {
		t.Fatal("skills mode must teach compact authoring only")
	}
}

func TestGenUISkillsModeConfig(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("GENUI_PROMPT_MODE", "")
	if config, err := LoadConfig(); err != nil || config.GenUIPromptMode != genUIPromptCompact {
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

type genUISkillsTestDriver struct {
	fakeProviderDriver
	requests chan ChatGenerationRequest
}

func (driver *genUISkillsTestDriver) GenerateChatStream(ctx context.Context, provider resolvedProvider, req ChatGenerationRequest, onDelta func(ChatGenerationDelta) error) (ChatGenerationResult, error) {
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
		{"compact default", genUIPromptCompact, true, true, false},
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
			driver := &genUISkillsTestDriver{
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
