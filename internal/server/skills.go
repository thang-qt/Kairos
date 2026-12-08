package server

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"strings"
)

const (
	genUIPromptFull        = "full"
	genUIPromptSkills      = "skills"
	loadSkillToolName      = "load_skill"
	maxSkillBytes          = 8 * 1024
	maxSkillArgumentsBytes = 256
)

type builtinSkill struct {
	id          string
	description string
	body        string
}

// IDs and model-visible descriptions are owned by the application. Never
// interpret model input as a filename, URL, or command.
//
//go:embed skills/genui-composition.md
var genUICompositionSkill string

//go:embed skills/genui-interaction.md
var genUIInteractionSkill string

var genUISkills = []builtinSkill{
	{"genui-composition", "Plan a sophisticated dashboard, comparison, or custom diagram.", genUICompositionSkill},
	{"genui-interaction", "Wire calculators, simulations, charts driven by inputs, and dependent local controls.", genUIInteractionSkill},
}

type skillRuntime struct {
	fallback toolExecutor
	skills   []builtinSkill
	loaded   map[string]bool
}

func newSkillRuntime(fallback toolExecutor, skills []builtinSkill) *skillRuntime {
	return &skillRuntime{fallback: fallback, skills: skills, loaded: make(map[string]bool)}
}

func (runtime *skillRuntime) definition() ProviderTool {
	ids := make([]string, 0, len(runtime.skills))
	titles := make([]string, 0, len(runtime.skills))
	for _, skill := range runtime.skills {
		ids = append(ids, skill.id)
		titles = append(titles, skill.id+": "+skill.description)
	}
	return ProviderTool{
		Type:        "function",
		Name:        loadSkillToolName,
		Description: "Read a built-in guide for the current answer before starting its UI. Do not call for plain prose or simple widgets. " + strings.Join(titles, " "),
		Strict:      true,
		Parameters: map[string]any{
			"type":                 "object",
			"properties":           map[string]any{"id": map[string]any{"type": "string", "enum": ids}},
			"required":             []string{"id"},
			"additionalProperties": false,
		},
	}
}

func (runtime *skillRuntime) Execute(ctx context.Context, call ProviderToolCall) (WebToolResult, error) {
	if strings.TrimSpace(call.Name) != loadSkillToolName {
		return runtime.fallback.Execute(ctx, call)
	}
	if err := ctx.Err(); err != nil {
		return WebToolResult{}, err
	}
	args := call.Args
	if call.ArgsJSON != "" {
		args = nil
		if len(call.ArgsJSON) > maxSkillArgumentsBytes || json.Unmarshal([]byte(call.ArgsJSON), &args) != nil {
			return WebToolResult{}, errors.New("load_skill requires a single valid id")
		}
	}
	id, ok := args["id"].(string)
	if !ok || id == "" || len(args) != 1 {
		return WebToolResult{}, errors.New("load_skill requires a single valid id")
	}
	for _, skill := range runtime.skills {
		if skill.id != id {
			continue
		}
		body := strings.TrimSpace(skill.body)
		if len(body) == 0 || len(body) > maxSkillBytes {
			return WebToolResult{}, errors.New("skill unavailable")
		}
		details := map[string]any{"skillId": id}
		if runtime.loaded[id] {
			return WebToolResult{Content: "This skill was already loaded in this run.", Details: details}, nil
		}
		runtime.loaded[id] = true
		return WebToolResult{Content: body, Details: details}, nil
	}
	return WebToolResult{}, errors.New("skill unavailable")
}

// Keep the tool result shape in history without charging later turns for a
// guide they may not need. The current provider turn receives the full guide.
func skillHistoryResult(call ProviderToolCall, result WebToolResult) WebToolResult {
	if strings.TrimSpace(call.Name) == loadSkillToolName {
		if id, ok := result.Details["skillId"].(string); ok {
			result.Content = "Loaded built-in skill " + id + " for that run. Reload if needed in this run."
		}
	}
	return result
}

// Extract the generated component and action references without inheriting the
// verbose library tutorial. Fall back to full mode if the generator changes
// its output format rather than advertising an incomplete catalog.
func skillCatalogReference(prompt string) (string, bool) {
	var sections []string
	for _, title := range []string{"AVAILABLE COMPONENTS", "AVAILABLE ACTIONS"} {
		var lines []string
		for _, line := range strings.Split(prompt, "\n") {
			if len(lines) == 0 {
				if strings.HasPrefix(line, title) && strings.HasSuffix(line, ":") {
					lines = append(lines, line)
				}
				continue
			}
			if strings.HasPrefix(line, "- ") {
				lines = append(lines, line)
			} else if strings.TrimSpace(line) != "" || len(lines) > 1 {
				break
			}
		}
		if len(lines) <= 1 {
			return "", false
		}
		sections = append(sections, strings.Join(lines, "\n"))
	}
	return strings.Join(sections, "\n\n"), true
}

func appendGenUISkillsPrompt(prompt string) (string, bool) {
	reference, ok := skillCatalogReference(genUICatalogPrompt)
	if !ok {
		return appendGenUIPrompt(prompt), false
	}
	const contract = "Answer in prose by default. Use a visual only if it teaches a relationship, supports a comparison, or lets the reader explore a result. Ground data in the conversation and label illustrative values.\n" +
		"Start with a short lead-in. Use independent ```spec fences, one JSON Patch object per line. Add /root first, then /elements/<id> and /state values as needed. Each element has type, props and children (an array of existing element IDs, or [] for leaves). Use only the components below. Close the fence and resume prose.\n" +
		"References are JSON Pointers. Use $state to read, $bindState for inputs, and $computed with \"expr\" to derive dependent values: {\"$computed\":\"expr\",\"args\":{\"source\":\"x * 2\",\"x\":{\"$state\":\"/x\"}}}. Seed bound state before first use. Put events in the element's on field; never trigger external actions without a user interaction. Avoid large or deeply nested trees.\n" +
		"The catalog below is the complete vocabulary. For a sophisticated visual or nontrivial interaction, call load_skill with the appropriate ID before emitting the fence. A normal prose reply or simple static widget needs no skill."
	return strings.TrimSpace(prompt + "\n\n" + contract + "\n\n" + reference), true
}
