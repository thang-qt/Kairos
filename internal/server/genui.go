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
