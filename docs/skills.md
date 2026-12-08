# Built-in chat skills

A Kairos skill is an optional, bounded block of application-owned instructions. It is not a tool that executes code. The first two skills cover GenUI composition and interaction.

```sh
# Opt-in experiment; leave unset for the default single-prompt compact guide.
GENUI_PROMPT_MODE=skills
```

Set this in the backend environment and restart. The default mode is `compact`. Skills mode applies only when GenUI is enabled both server-side and for the signed-in user. Use a model/provider connection that accepts function tools.

## How disclosure works

1. The first generation request carries a short compact GenUI grammar, the generated component reference, and the `load_skill` function definition. The contract and catalog are enough for prose and simple visuals.
2. The model can request an advertised ID before building more involved UI. Kairos supplies the guide in the next provider round, using the same ordinary tool loop as existing functions. This extra round can increase first-UI latency; compare it against any token savings before changing the default.
3. Each guide body can load once per run. The persisted tool result stores only a short receipt, so subsequent turns do not inherit the full playbook. The provider can reload it in a later run.

The loader accepts only known IDs and rejects extra arguments. Its guides are embedded from `internal/server/skills/` at build time, each capped at 8 KiB. To author one, edit the guide, register its ID and description explicitly in `internal/server/skills.go`, and rebuild. There is no filesystem lookup from model input, user-uploaded skill store, shell, script execution, network, or provider-specific skill creation. Guides should never contain secrets: a requested guide becomes model input.

## Does our SDK already do this?

Kairos uses `openai-go/v3` for its OpenAI client, not the Vercel AI SDK. The pinned SDK already has types and a service for [OpenAI's API-native Skills](https://developers.openai.com/api/docs/guides/tools-skills), which attach to Responses API shell environments. Kairos does not use a shell environment for chat and supports multiple provider transports. The built-in `load_skill` is provider-neutral and does not enable command execution; it is not an implementation of OpenAI's uploaded Skill bundles. MCP connectors are likewise separate and retain their existing approval policies.
