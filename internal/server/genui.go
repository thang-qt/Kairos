package server

import (
	_ "embed"
	"strings"
	"unicode"
)

// genUICatalogPrompt is generated from the frontend catalog
// (src/features/genui/catalog.ts) by `pnpm genui:prompt`
// (scripts/gen-genui-catalog.mjs). It instructs the model how to emit
// ```spec fenced JSONL UI patches inline with its prose (json-render
// "inline" mode), which the frontend renders progressively.
//
//go:embed genui_catalog_prompt.txt
var genUICatalogPrompt string

const (
	genUIPromptCompact = "compact"
	baselineGenUIFence = "```spec"
	compactGenUIFence  = "```genui"
)

// genUICompactPrompt is an explicit experimental alternative; the default
// prompt and skills mode continue to use the JSON Patch contract.
//
//go:embed genui_compact_prompt.txt
var genUICompactPrompt string

// appendGenUIPrompt adds the generative-UI instructions to the effective
// system prompt. The renderer only ever draws components from the same
// catalog, so this is the allowlist the model is constrained to.
func appendGenUIPrompt(systemPrompt string) string {
	return appendGenUISection(systemPrompt, genUICatalogPrompt)
}

func appendGenUISection(systemPrompt, section string) string {
	section = strings.TrimSpace(section)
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
	skipUntil, skipBytes := -1, 0
	inSpec := false
	markdownFence := ""
	clean := make([]ProviderTextSegment, 0, len(segments))
	for index, segment := range segments {
		if index < skipUntil {
			continue
		}
		var visible strings.Builder
		remaining := segment.Text
		if index == skipUntil {
			remaining = remaining[skipBytes:]
		}
		for remaining != "" {
			line, rest, newline := strings.Cut(remaining, "\n")
			remaining = rest
			trimmed := strings.TrimSpace(line)
			confirmed := final || newline || index < len(segments)-1
			if !newline && index < len(segments)-1 && markdownFence == "" {
				markers := []string{baselineGenUIFence, compactGenUIFence}
				if inSpec {
					markers = []string{"```"}
				}
				if end, offset, match, suppress := splitReservedFence(segments, index, line, markers, final); suppress {
					skipUntil, skipBytes = end, offset
					if match {
						inSpec = !inSpec
					}
					continue
				}
			}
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
				if confirmed && (trimmed == baselineGenUIFence || trimmed == compactGenUIFence) {
					inSpec = true
					continue
				}
				if !confirmed && trimmed != "" && (strings.HasPrefix(baselineGenUIFence, trimmed) || strings.HasPrefix(compactGenUIFence, trimmed)) {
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

// Token deltas normally coalesce into one logical text segment, but providers
// can change phase or item metadata mid-marker. Look only ahead far enough to
// recognize the reserved marker; leave unrelated text and metadata untouched.
func splitReservedFence(segments []ProviderTextSegment, index int, fragment string, markers []string, final bool) (end, offset int, matched, suppress bool) {
	isPrefix := func(value string) bool {
		for _, marker := range markers {
			if value != marker && strings.HasPrefix(marker, value) {
				return true
			}
		}
		return false
	}
	fragment = strings.TrimLeftFunc(fragment, unicode.IsSpace)
	if fragment == "" || !isPrefix(fragment) {
		return 0, 0, false, false
	}
	for next := index + 1; next < len(segments); next++ {
		line, _, newline := strings.Cut(segments[next].Text, "\n")
		if line == "" && !newline {
			continue
		}
		// Ignore trailing space only when testing a complete marker. Any
		// continuation must match the literal prefix, including boundaries.
		endOfMarker := strings.TrimRightFunc(line, unicode.IsSpace)
		if len(endOfMarker) <= len(compactGenUIFence) {
			for _, marker := range markers {
				if fragment+endOfMarker == marker {
					consumed := len(line)
					if newline {
						consumed++
					}
					return next, consumed, true, true
				}
			}
		}
		if newline || line == "" || len(fragment)+len(line) >= len(compactGenUIFence) {
			break
		}
		fragment += line
		if !isPrefix(fragment) {
			break
		}
		if next == len(segments)-1 && !final {
			return next, len(line), false, true
		}
	}
	return 0, 0, false, false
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
