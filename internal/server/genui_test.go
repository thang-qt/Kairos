package server

import (
	"net/http"
	"strings"
	"testing"
)

func TestGenUICatalogPromptIsEmbedded(t *testing.T) {
	prompt := strings.TrimSpace(genUICatalogPrompt)
	if len(prompt) < 1000 {
		t.Fatalf("embedded GenUI catalog prompt is too short (%d bytes); run `pnpm genui:prompt`", len(prompt))
	}
	for _, want := range []string{"AVAILABLE COMPONENTS", "```spec", "LineChart", "send_message"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("embedded GenUI catalog prompt missing %q", want)
		}
	}
}

func TestAppendGenUIPrompt(t *testing.T) {
	base := "You are an AI assistant in Kairos, a lightweight AI chat client."
	merged := appendGenUIPrompt(base)
	if !strings.HasPrefix(merged, base) {
		t.Fatal("appendGenUIPrompt did not keep the base prompt first")
	}
	if !strings.Contains(merged, strings.TrimSpace(genUICatalogPrompt)) {
		t.Fatal("appendGenUIPrompt did not append the catalog prompt")
	}
	if got := appendGenUIPrompt(""); got != strings.TrimSpace(genUICatalogPrompt) {
		t.Fatal("appendGenUIPrompt with an empty base should return the catalog prompt alone")
	}
}

func TestLoadConfigGenUIEnabled(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("PROVIDER_SECRET_KEY", "")

	config, err := LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig() error = %v", err)
	}
	if !config.GenUIEnabled {
		t.Fatal("GenUIEnabled should default to true")
	}

	t.Setenv("GENUI_ENABLED", "false")
	config, err = LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig() error = %v", err)
	}
	if config.GenUIEnabled {
		t.Fatal("GenUIEnabled should honor GENUI_ENABLED=false")
	}
}

// runGenUIPromptCapture drives one full chat turn through a fake provider and
// returns the system prompt the provider actually received.
func runGenUIPromptCapture(t *testing.T, genUIEnabled bool) string {
	t.Helper()

	var capturedRequest ChatGenerationRequest
	testServer := newTestApp(t, func(config *Config) {
		config.SystemProviderEnabled = true
		config.SystemProviderLabel = "Server Default"
		config.SystemProviderStaticModels = []string{"test-model"}
		config.GenUIEnabled = genUIEnabled
	})
	testServer.app.providers.drivers[openAIProviderKind] = fakeProviderDriver{
		models: []ProviderModel{{
			ID:            "test-model",
			Object:        "model",
			OwnedBy:       "test",
			ProviderRef:   "system:system-default",
			ProviderLabel: "Server Default",
		}},
		output:      "Plain answer.",
		requestSink: &capturedRequest,
	}
	cookie := signupAndRequireCookie(t, testServer, "genui@example.com")

	createResponse := performJSONRequest(t, testServer.handler, http.MethodPost, "/api/sessions", createSessionRequest{
		Label: "GenUI prompt",
	}, []*http.Cookie{cookie})
	assertStatusCode(t, createResponse, http.StatusCreated)
	var created sessionMutationResponse
	decodeResponseJSON(t, createResponse, &created)

	sendResponse := performJSONRequest(t, testServer.handler, http.MethodPost, "/api/sessions/"+created.FriendlyID+"/messages", sendMessageRequest{
		Message: "Hello",
		Model:   "test-model",
	}, []*http.Cookie{cookie})
	assertStatusCode(t, sendResponse, http.StatusOK)
	waitForAssistantMessage(t, testServer, cookie, created.FriendlyID)

	if capturedRequest.SystemPrompt == "" {
		t.Fatal("provider did not receive a system prompt")
	}
	return capturedRequest.SystemPrompt
}

func TestGenUIPromptAppendedToProviderRequestWhenEnabled(t *testing.T) {
	prompt := runGenUIPromptCapture(t, true)
	if !strings.Contains(prompt, "AVAILABLE COMPONENTS") {
		t.Fatal("system prompt is missing the GenUI catalog component list")
	}
	if !strings.Contains(prompt, "```spec") {
		t.Fatal("system prompt is missing the ```spec output instructions")
	}
	if !strings.Contains(prompt, "send_message") {
		t.Fatal("system prompt is missing the GenUI action list")
	}
}

func TestGenUIPromptOmittedWhenDisabled(t *testing.T) {
	prompt := runGenUIPromptCapture(t, false)
	if strings.Contains(prompt, "AVAILABLE COMPONENTS") {
		t.Fatal("system prompt must not contain GenUI instructions when GENUI is disabled")
	}
}
