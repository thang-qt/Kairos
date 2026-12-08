package server

import (
	_ "embed"
	"strings"
)

const genUIPromptSkills = "skills"

//go:embed skills/genui-composition.md
var genUICompositionSkill string

//go:embed skills/genui-interaction.md
var genUIInteractionSkill string

var genUISkills = []builtinSkill{
	{"genui-composition", "Plan a sophisticated dashboard, comparison, or custom diagram.", genUICompositionSkill},
	{"genui-interaction", "Wire calculators, simulations, charts driven by inputs, and dependent local controls.", genUIInteractionSkill},
}

// Keep the compact grammar and catalog, but defer advanced guidance. If
// the generated headings drift, retain the full compact prompt.
func appendGenUISkillsPrompt(prompt string) (string, bool) {
	grammar, rest, ok := strings.Cut(genUICompactPrompt, "\n## Examples:")
	if !ok {
		return appendGenUIPrompt(prompt), false
	}
	_, vocabulary, ok := strings.Cut(rest, "\nAVAILABLE COMPONENTS")
	if !ok {
		return appendGenUIPrompt(prompt), false
	}
	const guidance = "For a sophisticated visual or nontrivial interaction, call load_skill with the appropriate GenUI guide before emitting the genui fence. Do not load a guide for ordinary prose or simple visuals."
	return appendGenUISection(prompt, grammar+"\n\n"+guidance+"\n\nAVAILABLE COMPONENTS"+vocabulary), true
}
