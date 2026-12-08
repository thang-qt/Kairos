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
// answers when the account opted out. Provider segments carry metadata, not
// line boundaries. Classify a complete logical line before selecting exactly
// which original bytes (and metadata) are safe to retain.
func withoutGenUISegments(segments []ProviderTextSegment, final bool) []ProviderTextSegment {
	inSpec := false
	markdownFence := ""
	keepLine := func(line string, confirmed bool) bool {
		// Same whitespace as JavaScript String.trim in the frontend parser.
		trimmed := strings.TrimFunc(line, func(r rune) bool {
			return r == ' ' || (r >= '\t' && r <= '\r') ||
				r == '\uFEFF' || r == '\u2028' || r == '\u2029' || unicode.Is(unicode.Zs, r)
		})
		if inSpec {
			if confirmed && trimmed == "```" {
				inSpec = false
			}
			return false
		}
		if markdownFence != "" {
			if confirmed && strings.HasPrefix(trimmed, markdownFence) &&
				strings.Trim(trimmed, markdownFence[:1]) == "" {
				markdownFence = ""
			}
			return true
		}
		if confirmed && (trimmed == baselineGenUIFence || trimmed == compactGenUIFence) {
			inSpec = true
			return false
		}
		if !confirmed &&
			(strings.HasPrefix(baselineGenUIFence, trimmed) || strings.HasPrefix(compactGenUIFence, trimmed)) {
			return false
		}
		if confirmed && (strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~")) {
			count := len(trimmed) - len(strings.TrimLeft(trimmed, trimmed[:1]))
			markdownFence = trimmed[:count]
		}
		return true
	}

	var line strings.Builder
	lineSegment, lineOffset := 0, 0
	visible := make([]strings.Builder, len(segments))
	keepThrough := func(endSegment, endOffset int) {
		for index := lineSegment; index <= endSegment; index++ {
			start, end := 0, len(segments[index].Text)
			if index == lineSegment {
				start = lineOffset
			}
			if index == endSegment {
				end = endOffset
			}
			visible[index].WriteString(segments[index].Text[start:end])
		}
	}
	for index, segment := range segments {
		for start := 0; start < len(segment.Text); {
			newline := strings.IndexByte(segment.Text[start:], '\n')
			if newline < 0 {
				line.WriteString(segment.Text[start:])
				break
			}
			end := start + newline
			line.WriteString(segment.Text[start:end])
			if keepLine(line.String(), true) {
				keepThrough(index, end+1)
			}
			line.Reset()
			lineSegment, lineOffset = index, end+1
			start = end + 1
		}
	}
	if line.Len() > 0 && keepLine(line.String(), final) {
		last := len(segments) - 1
		keepThrough(last, len(segments[last].Text))
	}
	clean := make([]ProviderTextSegment, 0, len(segments))
	for index, segment := range segments {
		if visible[index].Len() > 0 {
			segment.Text = visible[index].String()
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
