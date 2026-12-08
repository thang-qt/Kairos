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
func runGenUIPromptCapture(t *testing.T, genUIEnabled bool, userEnabled ...bool) string {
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
	if len(userEnabled) > 0 {
		response := performJSONRequest(t, testServer.handler, http.MethodPatch, "/api/me/preferences",
			UpdateUserPreferencesInput{GenUIEnabled: &userEnabled[0]}, []*http.Cookie{cookie})
		assertStatusCode(t, response, http.StatusOK)
		var saved preferencesResponse
		decodeResponseJSON(t, response, &saved)
		if !saved.Preferences.GenUIConfigured || saved.Preferences.GenUIEnabled != userEnabled[0] {
			t.Fatalf("GenUI preference was not persisted: %+v", saved.Preferences)
		}
	}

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

func TestGenUIPromptOmittedWhenAccountOptsOut(t *testing.T) {
	prompt := runGenUIPromptCapture(t, true, false)
	if strings.Contains(prompt, "AVAILABLE COMPONENTS") || !strings.Contains(prompt, "Interactive responses are disabled") {
		t.Fatal("account opt-out did not suppress GenUI for the provider request")
	}
}

func TestDisabledGenUIHidesProtocolFromCheckpointsAndFinalAnswers(t *testing.T) {
	const before = "Before.\n"
	const block = "```spec\n{\"op\":\"add\",\"path\":\"/root\",\"value\":\"hidden\"}\n```\n"
	const after = "After."
	full := before + block + after
	for end := len(before); end <= len(full); end++ {
		chunks := withoutGenUISegments([]ProviderTextSegment{{Text: full[:end], Phase: "final_answer"}}, false)
		if len(chunks) != 1 || chunks[0].Phase != "final_answer" || !strings.HasPrefix(before+after, chunks[0].Text) {
			t.Fatalf("leaked or changed streamed text at %d: %+v", end, chunks)
		}
	}
	final := withoutGenUISegments([]ProviderTextSegment{{Text: full}}, true)
	if len(final) != 1 || final[0].Text != before+after {
		t.Fatalf("unexpected final text: %+v", final)
	}
	code := "````md\n```spec\nexample\n```\n````"
	segments := withoutGenUISegments([]ProviderTextSegment{{Text: code}}, true)
	if len(segments) != 1 || segments[0].Text != code {
		t.Fatalf("changed ordinary Markdown: %+v", segments)
	}
}

func TestGenUILegacyMigrationCannotOverwriteExistingAccountChoice(t *testing.T) {
	testServer := newTestApp(t, nil)
	cookie := signupAndRequireCookie(t, testServer, "genui-migration@example.com")
	update := func(enabled, onlyIfUnset bool) UserPreferences {
		recorder := performJSONRequest(t, testServer.handler, http.MethodPatch, "/api/me/preferences",
			UpdateUserPreferencesInput{GenUIEnabled: &enabled, GenUIOnlyIfUnset: onlyIfUnset},
			[]*http.Cookie{cookie})
		assertStatusCode(t, recorder, http.StatusOK)
		var saved preferencesResponse
		decodeResponseJSON(t, recorder, &saved)
		return saved.Preferences
	}
	if saved := update(false, true); !saved.GenUIConfigured || saved.GenUIEnabled {
		t.Fatal("did not migrate the legacy opt-out")
	}
	if saved := update(true, false); !saved.GenUIEnabled {
		t.Fatal("explicit preference did not enable GenUI")
	}
	if saved := update(false, true); !saved.GenUIEnabled {
		t.Fatal("legacy migration overwrote a newer account choice")
	}
}
