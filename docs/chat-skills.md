# Built-in chat skills

Set `CHAT_SKILLS_ENABLED=true` in the backend environment and restart to opt in.
It is off by default. Use a model that supports function tools. This flag is
independent of GenUI and does not enable any diagram rendering or UI generation.

Kairos advertises `load_skill` with an allowlisted set of guide IDs and short
descriptions. The full guide is only sent if the model requests it, in the next
provider round. That round counts toward the existing per-run tool-call limit.
Each guide is disclosed once per run and stored in chat history as a short receipt
rather than the full instruction text.

No generic guides are bundled. Enabling the flag with an empty registry does
not advertise a tool. To add a guide, embed a Markdown file from
`internal/server/skills/`, register a fixed ID and description in
`internal/server/skills.go`, and rebuild. Guides are capped at 8 KiB and
should not contain secrets. The tool cannot read arbitrary files, fetch URLs,
run commands, or grant capabilities to other tools.
