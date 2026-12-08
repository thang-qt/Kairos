package server

import (
	_ "embed"
	"strings"
)

// genUICatalogPrompt is generated from the frontend catalog
// (src/features/genui/catalog.ts) by `pnpm genui:prompt`
// (scripts/gen-genui-catalog.mjs). It instructs the model how to emit
// ```spec fenced JSONL UI patches inline with its prose (json-render
// "inline" mode), which the frontend renders progressively.
//
//go:embed genui_catalog_prompt.txt
var genUICatalogPrompt string

// appendGenUIPrompt adds the generative-UI instructions to the effective
// system prompt. The renderer only ever draws components from the same
// catalog, so this is the allowlist the model is constrained to.
func appendGenUIPrompt(systemPrompt string) string {
	section := strings.TrimSpace(genUICatalogPrompt)
	if section == "" {
		return systemPrompt
	}
	if normalized := strings.TrimSpace(systemPrompt); normalized != "" {
		return normalized + "\n\n" + section
	}
	return section
}

// Strip GenUI protocol text in both transient checkpoints and persisted final
// answers when the account opted out. A partial opener is withheld until it can
// be distinguished from ordinary Markdown (e.g. a fenced code sample).
func withoutGenUISegments(segments []ProviderTextSegment, final bool) []ProviderTextSegment {
	const marker = "```spec"
	inSpec := false
	markdownFence := ""
	clean := make([]ProviderTextSegment, 0, len(segments))
	for index, segment := range segments {
		var visible strings.Builder
		remaining := segment.Text
		for remaining != "" {
			line, rest, newline := strings.Cut(remaining, "\n")
			remaining = rest
			trimmed := strings.TrimSpace(line)
			confirmed := final || newline || index < len(segments)-1
			if inSpec {
				if confirmed && trimmed == "```" {
					inSpec = false
				}
				continue
			}
			if markdownFence != "" {
				if confirmed && strings.HasPrefix(trimmed, markdownFence) &&
					strings.Trim(trimmed, markdownFence[:1]) == "" {
					markdownFence = ""
				}
			} else {
				if confirmed && trimmed == marker {
					inSpec = true
					continue
				}
				if !confirmed && trimmed != "" && strings.HasPrefix(marker, trimmed) {
					// No marker bytes should flash in an in-flight checkpoint.
					continue
				}
				if confirmed && len(trimmed) >= 3 && (strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~")) {
					count := len(trimmed) - len(strings.TrimLeft(trimmed, trimmed[:1]))
					markdownFence = trimmed[:count]
				}
			}
			visible.WriteString(line)
			if newline {
				visible.WriteByte('\n')
			}
		}
		segment.Text = visible.String()
		if segment.Text != "" {
			clean = append(clean, segment)
		}
	}
	return clean
}

func buildGenUIAwareContent(enabled, final bool, thinking, text string, calls []ProviderToolCall, segments ...ProviderTextSegment) []chatMessageContentPart {
	if !enabled {
		if len(segments) == 0 && text != "" {
			segments = []ProviderTextSegment{{Text: text}}
		}
		segments = withoutGenUISegments(segments, final)
		text = ""
	}
	return buildAssistantContent(thinking, text, calls, segments...)
}
