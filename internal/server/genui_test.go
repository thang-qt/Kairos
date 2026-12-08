package server

import (
	"net/http"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestGenUICatalogPromptIsEmbedded(t *testing.T) {
	prompt := strings.TrimSpace(genUICompactPrompt)
	if len(prompt) < 1000 {
		t.Fatalf("embedded GenUI catalog prompt is too short (%d bytes); run `pnpm genui:prompt`", len(prompt))
	}
	for _, want := range []string{"AVAILABLE COMPONENTS", "<Interface>", "LineChart", "bind="} {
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
	if !strings.Contains(merged, strings.TrimSpace(genUICompactPrompt)) {
		t.Fatal("appendGenUIPrompt did not append the catalog prompt")
	}
	if got := appendGenUIPrompt(""); got != strings.TrimSpace(genUICompactPrompt) {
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
	return runGenUIPromptCaptureWithMode(t, genUIEnabled, genUIPromptCompact, userEnabled...)
}

func runGenUIPromptCaptureWithMode(t *testing.T, genUIEnabled bool, mode string, userEnabled ...bool) string {
	t.Helper()

	var capturedRequest ChatGenerationRequest
	testServer := newTestApp(t, func(config *Config) {
		config.SystemProviderEnabled = true
		config.SystemProviderLabel = "Server Default"
		config.SystemProviderStaticModels = []string{"test-model"}
		config.GenUIEnabled = genUIEnabled
		config.GenUIPromptMode = mode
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
	prompt := runGenUIPromptCapture(t, true, true)
	if !strings.Contains(prompt, "AVAILABLE COMPONENTS") {
		t.Fatal("system prompt is missing the GenUI catalog component list")
	}
	if !strings.Contains(prompt, "<Interface>") || strings.Contains(prompt, "JSON Patch") {
		t.Fatal("system prompt should teach compact authoring only")
	}
}

func TestGenUIPromptOmittedWhenDisabled(t *testing.T) {
	prompt := runGenUIPromptCapture(t, false, true)
	if strings.Contains(prompt, "AVAILABLE COMPONENTS") {
		t.Fatal("system prompt must not contain GenUI instructions when GENUI is disabled")
	}
}

func TestNewAccountsDefaultToPlainResponses(t *testing.T) {
	prompt := runGenUIPromptCapture(t, true)
	if strings.Contains(prompt, "AVAILABLE COMPONENTS") || !strings.Contains(prompt, "Interactive responses are disabled") {
		t.Fatal("unset account preference must suppress GenUI instructions")
	}
	testServer := newTestApp(t, nil)
	cookie := signupAndRequireCookie(t, testServer, "genui-default@example.com")
	recorder := performJSONRequest(t, testServer.handler, http.MethodGet, "/api/me/preferences", nil, []*http.Cookie{cookie})
	assertStatusCode(t, recorder, http.StatusOK)
	var result preferencesResponse
	decodeResponseJSON(t, recorder, &result)
	if result.Preferences.GenUIEnabled || result.Preferences.GenUIConfigured {
		t.Fatal("new accounts should default to disabled without storing an explicit choice")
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

func TestCompactGenUIPromptRespectsPreferences(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("GENUI_PROMPT_MODE", genUIPromptCompact)
	if config, err := LoadConfig(); err != nil || config.GenUIPromptMode != genUIPromptCompact {
		t.Fatalf("compact mode: %q %v", config.GenUIPromptMode, err)
	}
	for _, tc := range []struct {
		name                                string
		serverEnabled, userEnabled, compact bool
	}{
		{"enabled", true, true, true},
		{"account disabled", true, false, false},
		{"server disabled", false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			prompt := runGenUIPromptCaptureWithMode(t, tc.serverEnabled, genUIPromptCompact, tc.userEnabled)
			if strings.Contains(prompt, "<Interface>") != tc.compact ||
				strings.Contains(prompt, "JSON Patch") ||
				strings.Contains(prompt, "load_skill") {
				t.Fatalf("unexpected compact prompt for server=%t, account=%t", tc.serverEnabled, tc.userEnabled)
			}
			if tc.compact && !strings.Contains(prompt, strings.TrimSpace(genUICompactPrompt)) {
				t.Fatal("compact mode did not append the generated catalog guide")
			}
		})
	}
}

func TestDisabledGenUIHidesCompactProtocolFromCheckpointsAndFinalAnswers(t *testing.T) {
	const before = "First.\n"
	const compact = "```genui\n<Interface>\n<Metric label=\"Secret\" value={12}/>\n</Interface>\n```\n"
	const baseline = "```spec\nprivate\n```\n"
	const after = "Last."
	full := before + compact + baseline + after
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
	markdown := "````md\n```genui\nexample\n```\n````"
	final = withoutGenUISegments([]ProviderTextSegment{{Text: markdown}}, true)
	if len(final) != 1 || final[0].Text != markdown {
		t.Fatalf("changed ordinary Markdown: %+v", final)
	}
}

func TestDisabledGenUIStripsMarkersSplitAcrossProviderItems(t *testing.T) {
	for _, fence := range []string{compactGenUIFence, baselineGenUIFence} {
		for open := 1; open < len(fence); open++ {
			for close := 1; close < 3; close++ {
				input := []ProviderTextSegment{
					{Text: "First.\n" + fence[:open], Phase: "commentary", ItemID: "part-a"},
					{Text: fence[open:] + "\nhidden\n" + strings.Repeat("`", close), Phase: "final_answer", ItemID: "part-b"},
					{Text: strings.Repeat("`", 3-close) + "\nLast.", Phase: "final_answer", ItemID: "part-c"},
				}
				got := withoutGenUISegments(input, true)
				if len(got) != 2 || got[0].Text != "First.\n" || got[1].Text != "Last." ||
					got[0].Phase != "commentary" || got[0].ItemID != "part-a" ||
					got[1].Phase != "final_answer" || got[1].ItemID != "part-c" {
					t.Fatalf("split fence %q at %d/%d leaked or changed metadata: %+v", fence, open, close, got)
				}
			}
		}
	}
	input := []ProviderTextSegment{{Text: "First.\n``"}, {Text: "`g"}, {Text: "en"}}
	got := withoutGenUISegments(input, false)
	if len(got) != 1 || got[0].Text != "First.\n" {
		t.Fatalf("partially streamed marker was visible: %+v", got)
	}
	markdown := []ProviderTextSegment{{Text: "````md\n```g"}, {Text: "enui\nplain sample\n````"}}
	got = withoutGenUISegments(markdown, true)
	if len(got) != 2 || got[0] != markdown[0] || got[1] != markdown[1] {
		t.Fatalf("changed nested Markdown sample: %+v", got)
	}
}

func TestDisabledGenUIProviderPartMetadataAndLogicalLineParity(t *testing.T) {
	const markdown = "First.\n````markdown\n```genui\nordinary Markdown\n```\n````\n"
	const fakeFence = "```genui-example\n```spec\nordinary fenced sample\n```\n"
	const hiddenCompact = "\uFEFF```genui \r\n<Interface/>\n```suffix\nnot visible\n```\r\n"
	const middle = "Middle.\n"
	const hiddenBaseline = "```spec\nnot visible\n```\n"
	const after = "Last."
	full := markdown + fakeFence + hiddenCompact + middle + hiddenBaseline + after
	want := markdown + fakeFence + middle + after

	join := func(segments []ProviderTextSegment) string {
		var text strings.Builder
		for _, segment := range segments {
			text.WriteString(segment.Text)
		}
		return text.String()
	}
	for cut := 0; cut <= len(full); cut++ {
		input := []ProviderTextSegment{
			{Text: full[:cut], Phase: "commentary", ItemID: "left"},
			{Phase: "final_answer", ItemID: "empty"},
			{Text: full[cut:], Phase: "final_answer", ItemID: "right"},
		}
		got := withoutGenUISegments(input, true)
		if join(got) != want {
			t.Fatalf("partition at %d changed visible text: %+v", cut, got)
		}
	}
	input := make([]ProviderTextSegment, 0, len(full)*2)
	compactStart := len(markdown + fakeFence)
	baselineStart := compactStart + len(hiddenCompact+middle)
	for pos := 0; pos < len(full); pos++ {
		input = append(input, ProviderTextSegment{},
			ProviderTextSegment{Text: full[pos : pos+1], Phase: "final_answer", ItemID: strconv.Itoa(pos)})
		visible := join(withoutGenUISegments(input, false))
		if utf8.ValidString(full[:pos+1]) && !strings.HasPrefix(want, visible) {
			t.Fatalf("checkpoint at %d exposed marker bytes or changed prose: %q", pos, visible)
		}
	}
	expected := make([]ProviderTextSegment, 0, len(want))
	for pos := 0; pos < len(full); pos++ {
		if (pos < compactStart || pos >= compactStart+len(hiddenCompact)) &&
			(pos < baselineStart || pos >= baselineStart+len(hiddenBaseline)) {
			expected = append(expected, input[2*pos+1])
		}
	}
	got := withoutGenUISegments(input, true)
	if len(got) != len(expected) {
		t.Fatalf("per-byte partition retained %d segments; expected %d", len(got), len(expected))
	}
	for i := range got {
		if got[i] != expected[i] {
			t.Fatalf("source metadata changed at survivor %d: got %+v, want %+v", i, got[i], expected[i])
		}
	}
}
