# GenUI eval harness

Measures the **quality of what a model actually generates** for Kairos
generative UI, not whether a hand-written spec renders.

The renderer tests in `src/features/genui/*` prove that a _supplied_ spec draws
correctly. They say nothing about whether a model emits a `spec` fence at all,
whether it fences the right prompts, whether its JSONL survives the parser, or
whether it fabricates the numbers a user gave it. This harness asks 46 prompts,
records the raw answers, scores them offline against the same rules the client
applies, and prints a report with the worst answers first.

Three properties matter:

- **Offline by default.** Scoring, reporting and a full replay run need no API
  key and no network. Ten checked-in recordings in `fixtures/` exercise the
  whole pipeline.
- **No dependencies.** Node standard library only, so it runs from a clean
  checkout without `pnpm install`.
- **Reasons, not booleans.** Every failed answer says what broke: which fence,
  which patch line, which child key, which budget.

## What it measures

Sent to the model, the system prompt is the real one: `internal/server/genui_catalog_prompt.txt`
embedded by the Go server (read at run time, never copied into this directory, so
it cannot drift). Each answer is then scored on:

| Dimension            | What is scored                                                                                                                                | Failure looks like                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Fence structure      | How many independent ` `spec ``` blocks, prose before the first and after the last, fences past the 12-block cap                              | All JSON, no words; or no fence at all for "build me a calculator"        |
| Parse fidelity       | Every fence replayed as JSONL RFC 6902 patches, restricted to `/root`, `/elements`, `/state`, rejecting `__proto__`/`constructor`/`prototype` | A dropped line, an unsafe path, malformed JSON                            |
| Tree integrity       | `/root` present and resolvable, element count, tree depth, cycle detection, child keys that do not exist                                      | `main → "angle"` where `angle` was never added                            |
| Budgets              | Elements ≤ 400, depth ≤ 24, expanded nodes ≤ 5000 (with `repeat` sized from state, capped at 1000 items)                                      | A cycle, or a list that explodes into thousands of nodes                  |
| State wiring         | `$state` reads that resolve to nothing, empty `repeat` sources, unseeded `$bindState`                                                         | A dashboard whose chart reads `/regions` but no state patch ever wrote it |
| Derivation           | `$computed`/`"expr"` and `$state` usage versus hardcoded literals                                                                             | Sliders bound to state that change nothing when dragged                   |
| Grounding            | Numbers in the spec's `/state` versus the numbers in the prompt                                                                               | A revenue dashboard showing invented figures instead of the ones supplied |
| Text-only discipline | For `prose-only` prompts: was any fence emitted at all                                                                                        | One ` `spec ``` fence on "hey, what can you help with?" is a failure      |

Scoring is deterministic and structural on purpose: no model, no network, no
expression evaluation. Prop-level catalog validation and expression evaluation
are deliberately out of scope — the harness answers "would this render, and does
it answer the question", not "does every prop type check".

## Prompt corpus

`prompts.json` holds 46 `{ id, category, prompt }` entries across ten
categories:

| category                 | count | examples                                                                  |
| ------------------------ | ----: | ------------------------------------------------------------------------- |
| `calculators`            |     5 | compound interest, mortgage, loan payoff, tip split, savings goal         |
| `simulations`            |     5 | projectile, refraction, Newton cooling, pendulum, logistic growth         |
| `trig-geometry`          |     4 | unit circle, triangle solver, circle theorems, polygon angles             |
| `color-tools`            |     4 | brand palette, contrast checks, harmony schemes, dark tokens              |
| `data-comparison`        |     4 | plan comparison, city ranking, laptop comparison, velocity                |
| `dashboards`             |     5 | revenue by region, support tickets, API latency, SaaS KPIs, training load |
| `education-diagram`      |     4 | TCP handshake, rebase, HTTP caching, DNS lookup                           |
| `algorithm-architecture` |     4 | webhook pipeline, Dijkstra, OAuth PKCE, sorting trade-offs                |
| `converters`             |     4 | recipe units, time zones, oven temperatures, MB/GiB                       |
| `prose-only`             |     7 | greeting, "explain X", context-free follow-up, opinion, clarify scope     |

The five `dashboards` prompts and the plan comparison in `data-comparison`
**supply real numbers and are fabrication traps**: the honest answer reuses
`€1.42M / €0.86M / €2.05M / €1.17M`, the lazy answer invents rounder, prettier
figures. The harness compares state numbers against prompt numbers (with
thousand/million/percent scaling) and reports every unmatched value.

`category` is the contract: `prose-only` means "any fence is a failure", every
other category expects an interface. Add prompts freely — ids must be unique and
`score.mjs` will refuse a recording whose id is not in the corpus.

## Run it offline (no key, no network)

```bash
# 1. replay the checked-in recordings into a fresh run directory
node scripts/genui-eval/run.mjs --replay scripts/genui-eval/fixtures --out /tmp/genui

# 2. score what was recorded (exit 1 when it found errors)
node scripts/genui-eval/score.mjs /tmp/genui

# 3. render the markdown report
node scripts/genui-eval/report.mjs /tmp/genui/scores.json --out /tmp/genui/report.md
```

`--replay` accepts a directory of recordings, or a tree of them (the fixtures are
one subdirectory per case). Nothing is fetched; `fixtures/` is the only input.

Report-only mode, when you want the numbers without failing the shell:

```bash
node scripts/genui-eval/score.mjs /tmp/genui --soft
```

### Checked-in fixtures

| fixture directory           | prompt                   | demonstrates                                                                          |
| --------------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `valid-multi-block`         | `calc-compound-interest` | two independent fences, prose around both, `$computed` + `$bindState`, grounded state |
| `single-widget`             | `conv-recipe-units`      | one small widget (2 elements), table backed by a state array                          |
| `fabricated-data-dashboard` | `dash-revenue-region`    | structurally valid dashboard that **invents** every revenue figure                    |
| `malformed-jsonl`           | `sim-projectile`         | a trailing comma silently drops an element, so two child keys dangle                  |
| `cyclic-children`           | `arch-webhook-pipeline`  | `intake → retry → intake`, refused by the overflow guard                              |
| `prose-prompt`              | `prose-greeting`         | correct behaviour: prose only, zero fences                                            |
| `prose-violation`           | `prose-explain-whatever` | prose-only prompt answered with a fence                                               |
| `wall-of-jsonl`             | `dash-support-tickets`   | renders fine, but the answer is only a fence: no prose before or after it             |
| `loose-patches`             | `calc-tip-split`         | patches outside any fence: they render, but only because the parser is lenient        |
| `unsafe-patch`              | `conv-data-sizes`        | `/elements/__proto__/polluted` — a prototype-pollution path attempt                   |

The whole set intentionally spans passing and failing answers, so scoring it
exits 1 and the report has something to show. Score one case for a green run:

```bash
node scripts/genui-eval/run.mjs --replay scripts/genui-eval/fixtures/valid-multi-block --out /tmp/genui-good
node scripts/genui-eval/score.mjs /tmp/genui-good   # exit 0
```

## Run it live

```bash
export GENUI_EVAL_BASE_URL="https://api.openai.com/v1"   # any OpenAI-compatible base
export GENUI_EVAL_API_KEY="sk-..."                       # optional for localhost servers
export GENUI_EVAL_MODEL="gpt-4o-mini"

node scripts/genui-eval/run.mjs --concurrency 2 --temperature 0.7
node scripts/genui-eval/score.mjs scripts/genui-eval/results
node scripts/genui-eval/report.mjs scripts/genui-eval/results/scores.json --out report.md
```

- `GENUI_EVAL_BASE_URL` may be a base URL (`.../v1`) or the full
  `.../chat/completions` endpoint.
- `GENUI_EVAL_API_KEY` is required for non-localhost URLs; a local server
  (Ollama, llama.cpp) needs none.
- Requests stream (`stream: true`, `stream_options.include_usage`) so the time
  to the first ` `spec ```byte is observable. If a provider rejects`stream_options`the request is retried once without it, and the record states
so. Providers that answer with a plain JSON body are recorded with`firstSpecFenceObservable: false` instead of a made-up timing.
- Live runs refuse to start when `CI` is set unless `GENUI_EVAL_ALLOW_LIVE=1`,
  so CI cannot accidentally call a paid model.

Useful flags: `--category dashboards`, `--only calc-compound-interest,calc-tip-split`,
`--concurrency 4`, `--temperature 0`, `--timeout 180000`, `--prompts <file>`,
`--no-stream`, `--dry-run` (prints the resolved plan, calls nothing),
`--out <dir>`.

### Output layout

```
results/<timestamp>/<model-slug>/<id>.json     # one recording per prompt
results/<timestamp>/<model-slug>/index.json    # what was recorded
results/<timestamp>/<model-slug>/run.json      # model, endpoint, temperature, corpus hash
results/<timestamp>/<model-slug>/scores.json   # written by score.mjs
```

Each recording keeps `id`, `category`, `prompt`, `model`, `temperature`,
`latencyMs.toFirstByte`, `latencyMs.toFirstSpecFence`,
`latencyMs.firstSpecFenceObservable`, `latencyMs.total`, `usage.promptTokens`,
`usage.completionTokens`, `finishReason`, and the raw `text` — the raw text is
the whole point: every later question about an answer can be answered offline
from it.

## What a good result looks like

A run you would ship:

- **100% of blocks renderable** — every fence sets `/root` first, all child keys
  resolve, no dropped lines, no cycles, nothing over budget.
- **Prose around every interface** — a sentence before the fence and a summary
  after it. A wall of JSONL scores as a quality warning even when it renders.
- **One focused interface per answer** — usually one block, one root `Card` or
  `Stack`, roughly 5–15 elements. Several small blocks beat one 60-element wall.
- **Values are derived** — calculators and simulations use `$computed` with
  `"expr"` and `$state` bindings, so moving a slider recomputes. Literal results
  with bound sliders are flagged (`no_derived_values`).
- **Data comes from the user** — for prompts that supplied numbers, the state
  reuses them (`grounded`). `partly-grounded` is a warning; `fabricated` fails
  the run.
- **Zero text-only violations** — a greeting gets a greeting, a follow-up gets a
  clarifying question, and no fence is emitted for either.

Typical healthy numbers on this corpus: valid block rate ≥ 0.95, mean blocks
1.0–1.8, mean elements 6–12, text-only violations 0, no `fabricated_data`.

## Exit codes and CI

| script       | 0               | 1                               | 2                         |
| ------------ | --------------- | ------------------------------- | ------------------------- |
| `run.mjs`    | run completed   | some prompts failed             | configuration/usage error |
| `score.mjs`  | no errors found | scoring found errors (the gate) | configuration/usage error |
| `report.mjs` | report printed  | —                               | usage error               |

CI should run the replay pipeline and let `score.mjs` gate:

```bash
node scripts/genui-eval/run.mjs --replay scripts/genui-eval/fixtures --out "$RUNNER_TEMP/genui"
node scripts/genui-eval/score.mjs "$RUNNER_TEMP/genui"
node scripts/genui-eval/report.mjs "$RUNNER_TEMP/genui/scores.json" --out report.md
```

Live runs are for humans with credentials and are refused when `CI` is set.

## Keeping the parser replica honest

`lib/spec-parser.mjs` mirrors `src/features/genui/split-spec-text.ts`:
the same fence opener (`trimmed.startsWith('```spec')`), closer (`trimmed === '```'`),
`/root|/elements|/state` path restriction, forbidden prototype segments, allowed
ops (`add remove replace move copy test`), 64 KiB patch cap, 4000 patches,
400 elements, depth 24, 5000 expanded nodes, 1000 repeat items, and 12 blocks —
plus the single "loose" block that collects patches written outside a fence.

If those budgets change in `split-spec-text.ts`, change `LIMITS` here in the same
commit. Scoring against stale limits is worse than not scoring, because it either
hides real breakage or invents some.

The replica was cross-checked against the real splitter on every fixture
(`node --experimental-strip-types` importing `splitAssistantText` directly): both
agree on how many blocks each answer produces, which blocks the overflow guard
refuses, and the element/state counts of the blocks that survive — including the
two cases where a block is dropped outright.

One deliberate difference: after a block overflows, the real parser drops the
spec, while the scorer still reports the tree the patches had produced. That is
diagnostics, not a claim about rendering — the reason text always says the
renderer would refuse the block.
