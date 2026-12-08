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
	runtime := newSkillRuntime(skillFallback{}, chatSkills)
	definition := runtime.definition()
	properties := definition.Parameters.(map[string]any)["properties"].(map[string]any)
	ids := properties["id"].(map[string]any)["enum"].([]string)
	if len(ids) != len(chatSkills) || !definition.Strict {
		t.Fatalf("loader tool has an invalid schema: %#v", definition)
	}
	for _, raw := range []string{
		`{"id":"../../etc/passwd"}`, `{"id":"https://example.com/"}`, `{"id":"technical-comparison","path":"x"}`,
		`{"id":null}`, `{"id":"technical-comparison"} trailing`, `{}`, `[]`, strings.Repeat(" ", 257) + `{}`,
	} {
		if _, err := runtime.Execute(ctx, ProviderToolCall{Name: loadSkillToolName, ArgsJSON: raw}); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	valid := ProviderToolCall{Name: loadSkillToolName, ArgsJSON: `{"id":"technical-comparison"}`, Args: map[string]any{"ignored": "parsed anew from raw JSON"}}
	loaded, err := runtime.Execute(ctx, valid)
	if err != nil || loaded.Content != strings.TrimSpace(technicalComparisonSkill) {
		t.Fatalf("load failed: %v", err)
	}
	recalled, err := runtime.Execute(ctx, valid)
	if err != nil || strings.Contains(recalled.Content, "# Technical comparison") {
		t.Fatalf("repeated loads should not return the guide: %v", err)
	}
	history := skillHistoryResult(valid, loaded)
	if strings.Contains(history.Content, "# Technical comparison") || !strings.Contains(history.Content, "technical-comparison") {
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
			call := ProviderToolCall{ID: "test-skill", Name: loadSkillToolName, ArgsJSON: `{"id":"technical-comparison"}`}
			if err := onDelta(ChatGenerationDelta{ToolCalls: []ProviderToolCall{call}}); err != nil {
				return ChatGenerationResult{}, err
			}
			return ChatGenerationResult{ToolCalls: []ProviderToolCall{call}}, nil
		}
	}
	return driver.fakeProviderDriver.GenerateChatStream(ctx, provider, req, onDelta)
}

func TestChatSkillsConfig(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("CHAT_SKILLS_ENABLED", "")
	if config, err := LoadConfig(); err != nil || config.ChatSkillsEnabled {
		t.Fatalf("default skills flag: %t %v", config.ChatSkillsEnabled, err)
	}
	t.Setenv("CHAT_SKILLS_ENABLED", "true")
	if config, err := LoadConfig(); err != nil || !config.ChatSkillsEnabled {
		t.Fatalf("opt-in skills flag: %t %v", config.ChatSkillsEnabled, err)
	}
}

func TestChatSkillsProviderRound(t *testing.T) {
	for _, tt := range []struct {
		name      string
		wantSkill bool
	}{
		{"enabled", true},
		{"disabled", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			server := newTestApp(t, func(config *Config) {
				config.SystemProviderEnabled = true
				config.SystemProviderStaticModels = []string{"test-model"}
				config.ChatSkillsEnabled = tt.wantSkill
			})
			driver := &skillsTestDriver{
				fakeProviderDriver: fakeProviderDriver{
					models: []ProviderModel{{ID: "test-model", ProviderRef: "system:system-default"}},
					output: "Final answer.",
				},
				requests: make(chan ChatGenerationRequest, 4),
			}
			server.app.providers.drivers[openAIProviderKind] = driver
			cookie := signupAndRequireCookie(t, server, "chat-skills@example.com")
			create := performJSONRequest(t, server.handler, http.MethodPost, "/api/sessions", createSessionRequest{Label: "Chat skill"}, []*http.Cookie{cookie})
			assertStatusCode(t, create, http.StatusCreated)
			var session sessionMutationResponse
			decodeResponseJSON(t, create, &session)
			send := performJSONRequest(t, server.handler, http.MethodPost, "/api/sessions/"+session.FriendlyID+"/messages", sendMessageRequest{Message: "Compare two database options for this project", Model: "test-model"}, []*http.Cookie{cookie})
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
			advertised := false
			for _, tool := range requests[0].Tools {
				if tool.Name == loadSkillToolName {
					advertised = true
				}
			}
			if advertised != tt.wantSkill || strings.Contains(requests[0].SystemPrompt, "# Technical comparison") {
				t.Fatal("skill should only be advertised when enabled, without its guide")
			}
			if !tt.wantSkill {
				return
			}
			var found bool
			for _, message := range requests[1].Messages {
				if message.Role == "tool" && message.ToolCallID == "test-skill" && len(message.Parts) == 1 &&
					message.Parts[0].Text == strings.TrimSpace(technicalComparisonSkill) {
					found = true
					break
				}
			}
			if !found {
				t.Fatal("second provider round did not receive the skill guide")
			}
			history := performJSONRequest(t, server.handler, http.MethodGet, "/api/sessions/"+session.FriendlyID+"/history", nil, []*http.Cookie{cookie})
			assertStatusCode(t, history, http.StatusOK)
			if body := history.Body.String(); strings.Contains(body, "# Technical comparison") ||
				!strings.Contains(body, "Loaded built-in skill technical-comparison") {
				t.Fatalf("history did not keep only the skill receipt: %s", body)
			}
		})
	}
}
