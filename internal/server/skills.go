package server

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"strings"
)

const (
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
//go:embed skills/technical-comparison.md
var technicalComparisonSkill string

var chatSkills = []builtinSkill{
	{"technical-comparison", "Compare technical options with material tradeoffs when the user needs a decision.", technicalComparisonSkill},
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
		Description: "Read a built-in guide only when its description matches the current task. Do not call for simple requests. " + strings.Join(titles, " "),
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
