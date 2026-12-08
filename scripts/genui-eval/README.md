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
the same fence opener in legacy evaluation mode (a complete line equal to ` `spec ``), closer (`trimmed === '``'`),
`/root|/elements|/state` path restriction, forbidden prototype segments, allowed
ops (`add remove replace move copy test`), 64 KiB patch cap, 4000 patches,
400 elements, depth 24, 5000 expanded work units including nested repeats and named slots, 1000 items per repeat, and 12 blocks —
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

## Browser quality and blinded review

Install the normal project dependencies. Install Playwright locally (or set
`GENUI_PLAYWRIGHT_MODULE` to an existing installation) and a Chromium browser
(`playwright install chromium`, or set `GENUI_CHROMIUM_PATH`). This runs the real
Kairos answer renderer in an isolated, localhost-only Vite fixture; it does
not start or sign in to Kairos, and browser requests to external hosts are blocked.

```bash
node scripts/genui-eval/browser.mjs --out /tmp/genui-browser-fixtures
node scripts/genui-eval/browser.mjs /path/to/model-A/run /path/to/model-B/run \
  --out /tmp/genui-browser-comparison
```

The harness checks single-character delivery, seeded random boundaries versus
a one-chunk replay, and screenshots at 1280px and 390px. Its staged calculator
changes bound inputs using the actual slider and checks the numerical result at
four points. A subsequent model patch must not overwrite the edited input, but
must still update a different, untouched input. Prose after the fence has to
show up before newline/end-of-stream. The smoke case also checks no horizontal
overflow and that substantive UI paints before the stream finishes (two
animation frames after a visible, non-skeleton widget is observed).

The same browser runner can drive actual generated recordings, not only the
synthetic smoke case. For example:

```bash
node scripts/genui-eval/browser.mjs /path/to/baseline /path/to/candidate \
  --only calc-mortgage-payment,calc-savings-goal,conv-data-sizes,dash-revenue-region \
  --out /tmp/genui-behavior
```

The mortgage and savings oracles change the real sliders and compare displayed
outputs before and after the edits with independent amortization and future-value
formulas. The storage oracle edits the amount, switches GB/GiB through the actual
select, and checks both directions against byte counts. The revenue oracle checks the
displayed €5.50M total and uses the visible numeric axis to check the labeled SVG bar values against the four
supplied figures; it does not expect input controls on a static dashboard.
Missing controls/results and malformed or incorrect output are failures, not
passes inferred from JSON. These are intentionally prompt-specific checks, not
a general judge. `behaviorAudit` records expected and observed values and is
separate from parser equivalence; use `--require-behavior` to fail the run if an
applicable generated-answer oracle fails.

`browser-report.json` records DOM equivalence, viewport overflow, runtime
errors and three distinct paint milestones:

- **First rendered component**: a non-skeleton, non-diagnostic GenUI component
  (a heading counts here).
- **First meaningful visualization/result**: a populated metric, nonempty table
  row, meter, meaningful diagram, or actual painted chart mark; headings,
  diagnostics and loading/empty placeholders do not count.
- **First usable interaction**: a visible, enabled control coexists with a
  meaningful result in the same block. This is an affordance timing proxy;
  the prompt-specific browser actions separately verify whether it changes
  the answer correctly. An input by itself does not count.

The staged smoke case confirms that a refused widget and a heading with a
disabled control cannot trigger later milestones. Default latency is **local
replay**, not provider inference latency. An opt-in `--recorded-timing` replay
uses text delta offsets/timestamps from live recordings to preserve recorded
delivery pace. That adds runtime roughly equal to the recorded generations and
is still not a browser measurement of the original network session.

Review only the `blind/` directory (random labels, user prompt, desktop and
mobile screenshots). Keep `blind-key.json` with the experiment operator until
the ratings are locked. For each answer record:

| Score | Visual quality                                                  | Usefulness                                                                  |
| ----- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1     | Broken, unreadable, or distracting                              | Wrong, misleading, or misses the task                                       |
| 2     | Legible parts, poor hierarchy or mobile clipping                | Partial, static where interaction matters, or missing evidence              |
| 3     | Clear at both widths; generic or uneven                         | Gets the main answer right, some work left for the reader                   |
| 4     | Clear hierarchy, proportion, labels, and responsive composition | Answer is grounded and actionable; controls clarify the question            |
| 5     | Deliberate composition with strong readability at both widths   | Enables an insight or decision prose alone would not, with correct behavior |

Record numerical/grounding errors as a separate pass/fail, alongside one brief
reason. A prose-only answer should not be penalized for having no widget.
If reviewing two models, compare matched prompts and summarize median scores,
ties and per-category failure counts after revealing the key. A screenshot
cannot establish interaction correctness; that evidence comes from the browser
assertions or a recorded hands-on human review.

For a reproducible comparison, first capture the same baseline prompt revision
for **both** models and use matching generation settings. Include equivalent
input budgets by using the exact same prompt file and corpus; recorded usage
reports actual input and completion tokens reported by each provider.

```bash
git show 9c8d5f7:internal/server/genui_catalog_prompt.txt > /tmp/genui-baseline.txt
# Set GENUI_EVAL_BASE_URL and credentials through the authorized local environment.
# Run once per exact model ID by setting GENUI_EVAL_MODEL for each run.
node scripts/genui-eval/run.mjs --system-prompt /tmp/genui-baseline.txt \
  --max-tokens 8192 --temperature 0 --top-p 1 --out /tmp/genui-live
```

The run metadata records requested and returned model IDs, the SHA-256 of the
prompt bytes sent, corpus hash, output token budget, generation settings and
stream mode. Use `--token-field max_completion_tokens` when appropriate for
the chosen compatible provider; do not compare runs with different effective
budgets without noting it. Use `--dry-run` to validate configuration without
sending a request, or `--replay` to use fixtures without a live model.

## Compact authoring experiment

Use the same 46-prompt corpus, exact model and stream settings for each arm.
The JSON Patch system prompt stays the default; pass the generated compact
system prompt through `--system-prompt` for the opt-in comparison arm.
The recorder recognizes both `spec and `genui fences. A fence is not a
meaningful result; use browser paint instrumentation for that metric.

For each model, provide the final per-model directories containing the 46
individual JSON recordings. Browser replay is offline and accepts either
authoring format. Keep the arms in separate output directories:

```bash
node scripts/genui-eval/browser.mjs "$PATCH_RECORDINGS" --out "$PATCH_BROWSER"
node scripts/genui-eval/browser.mjs "$COMPACT_RECORDINGS" --out "$COMPACT_BROWSER"
node scripts/genui-eval/compare-authoring.mjs --patch "$PATCH_RECORDINGS" \
  --compact "$COMPACT_RECORDINGS" --patch-browser "$PATCH_BROWSER/browser-report.json" \
  --compact-browser "$COMPACT_BROWSER/browser-report.json" --blind --out "$COMPARISON"
```

Use Node 24 or later for direct TypeScript loading by the comparison tool.
It checks corpus, model, settings, and prompt hashes. Different ephemeral
localhost bridge ports are allowed; the operator must keep their upstream
provider unchanged. Both arms go through the same production splitter and
completed-interface validator. The report counts empty, truncated, wrong-format,
and malformed responses separately from actual transport errors. "Repair needed"
is a first-pass failure proxy, not an observed retry: this one-pass experiment
does not invoke a repair model. Completion tokens include whatever the provider
reports, potentially including reasoning. Browser replay checks exact one-shot
vs streamed DOM outcomes; for mathematical oracles it runs interactions on the
four supported prompts only. Run browsers with `--recorded-timing` if acceptable
to replay captured provider delays; ordinary replay latency is local-only.

For blind visual review give the reviewer only the comparison's `blind-review/`
folder and the rubric above. Keep `blind-review-key.json` private until ratings
are locked. No visual rating is inferred from structural scores or screenshots.

Replay the four known calculator, converter, and dashboard failures without
contacting a model by pointing the browser runner at any of the saved original
or revised recording directories:

```bash
node scripts/genui-eval/browser.mjs "$LEGACY_RECORDINGS" \
  --only calc-mortgage-payment,calc-savings-goal,conv-data-sizes,dash-revenue-region \
  --out "$REGRESSION_REPLAY"
```

Omit `--require-behavior` for historically failed generations so the run writes
and reports their known oracle failures rather than treating them as runner
failures. Browser and parity errors still fail the command.

Fresh browser reports also include a **provider-prefix availability estimate**
when a complete capture timeline exists. At the first meaningful paint during
fast replay, the browser records how many characters it has received. The
runner maps that prefix to the provider delta that delivered it. Paint may
lag ingestion or follow the end of the fast stream, so this can overestimate
the earliest sufficient prefix. It is not actual provider-to-browser paint
latency. Browser reports produced before this field report a missing value.

Run `browser.mjs --smoke-only --oracle-regressions` for the focused alternate
design fixtures: savings numeric inputs and storage range slider with radio
units, plus corresponding intentionally incorrect calculations. All expected
outputs are checked by independent browser oracles at desktop and mobile widths.
