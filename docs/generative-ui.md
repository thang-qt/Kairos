# Generative UI (GenUI)

Kairos can render interactive, AI-composed interfaces inline in chat — cards,
charts, sliders, forms and tables that appear progressively while the model is
still generating, alongside its Markdown prose. This is built on
[json-render](https://json-render.dev) (Vercel's open-source generative UI
engine): the model emits declarative UI specs, and Kairos renders them with a
trusted, allowlisted React component registry.

## How it works

User prompt
→ Go backend (system prompt includes the component catalog, inline mode)
→ provider streams plain text deltas (existing event stream, unchanged)
→ model interleaves prose with ```spec fenced JSONL patch lines
→ frontend splits text/spec incrementally (createSpecSplitter)
→ each fence becomes its own block, applying its own patches (applySpecPatch)
→ one <Renderer> per block, each with isolated reactive state

````

- The wire format is json-render's _inline mode_: prose plus ` ```spec `
  blocks containing one RFC 6902 JSON patch per line. No protocol changes were
  needed — specs ride inside the existing assistant text parts, so they
  persist with the conversation and reload reconstructs the interface.
- **An answer can contain several independent interfaces.** Every fence is a
  self-contained tree with its own `root`, `elements` and `state`, rendered at
  its own position; patches never carry from one fence into another. Each block
  keeps a stable identity, so controls the reader already moved keep their state
  while later blocks stream in.
- Parsing is incremental: the splitter remembers the text it already consumed
  and finished blocks are reused by reference, so a long answer costs nothing
  extra per render. Within a fence, a patch line is applied as soon as it parses
  — a half-written line is never shown, so raw JSON never flashes.
- Interactivity is local: `$state` / `$bindState` bindings update charts and
  computed values in place without another inference. Actions (`send_message`,
  `open_link`, `copy_text`, plus built-ins like `setState`) are handled by
  allowlisted handlers, and only `setState`/`pushState`/`removeState` may fire
  from a state watcher — side effects need a real user gesture.
- Derived values come from `$computed`. `expr` runs a sandboxed expression
  interpreter (`genui-expressions.ts`), so a new kind of calculator needs no new
  frontend function: arithmetic, comparisons, logic, trig, formatting, ternary
  and bounded `map`/`filter`/`range` are all available, with argument and step
  budgets and no access to JS, globals or the network.

## Where the code lives

| Piece                                                                | File                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------- |
| Component catalog (single source of truth for model + renderer)      | `src/features/genui/catalog.ts`                             |
| React registry (catalog → Kairos-styled components, recharts charts) | `src/features/genui/registry.tsx`                           |
| Spec renderer (providers, error boundary, confirm dialog)            | `src/features/genui/genui-renderer.tsx`                     |
| Text/spec splitter with safety caps                                  | `src/features/genui/split-spec-text.ts`                     |
| Answer renderer interleaving prose + UI                              | `src/features/genui/assistant-answer.tsx`                   |
| Chat-row integration                                                 | `src/features/chat/components/message-item.tsx`             |
| Server: catalog prompt appended to system prompt                     | `internal/server/genui.go`, `internal/server/agent-loop.go` |
| Prompt generator (run after editing the catalog)                     | `scripts/gen-genui-catalog.mjs` (`pnpm genui:prompt`)       |

## Configuration

- `GENUI_ENABLED` (default `true`) — server-side kill switch: appends the
  catalog prompt to the system prompt and exposes `capabilities.genui.enabled`
  to the frontend.
- Settings → Chat defaults → "Interactive responses" (`genuiEnabled` local
  preference, default on) — per-user toggle. When either flag is off, any
  ` ```spec ` fences are stripped and the answer renders as plain prose.

## Layout controls

- `Card` has a `variant: "plain"` mode that drops the border, background and
  default padding so generated UI can sit flush inside the prose; `Stack`,
  `Row`, `Grid` and `Card` all accept `padding` ("none" by default on Stack/Row).
- `Box` adds one explicit styling knob — padding, radius, border, a `surface`
  variant, aspect ratio, or cropping — without pretending to be a layout system;
  `Icon` draws one glyph from a fixed allowlist; `Image` renders http(s) images
  only and falls back to a muted placeholder for anything else.
- `width` ("full" default, "auto" shrink-to-fit, or a pixel value clamped to
  120-1200) and `maxWidth` (clamped to 120-1400) on `Stack`/`Row`/`Grid`/`Card`
  let the agent size the interface instead of always spanning the message
  column (the chat wrapper caps the root at 1200px).

## Security model

- Only components in `catalog.ts` can render; unknown types fall back to a
  text placeholder, and render errors are caught by an error boundary.
- Spec patches are restricted to `/root`, `/elements`, `/state` with prototype
  keys rejected, and budgeted per block: patch count and size, unique elements,
  tree depth, **expanded** nodes after `repeat` (a 4-element tree cannot become
  a million rows), and cycle rejection. A refused block is replaced by a short
  notice and does not affect the other blocks in the answer; a fence that never
  yields a tree falls back to its own text, so nothing is silently lost.
- Props are plain JSON data — never code. URLs are sanitized to http(s),
  links open with `rel="noreferrer noopener"`. `$computed` resolves against
  pure functions only, and `expr` interprets expressions in a sandbox with
  fixed token/step/depth/length budgets; no eval, no globals, no network.
- State watchers may only fire `setState`/`pushState`/`removeState`; bindings to
  side-effect actions are stripped, so `send_message`, `open_link` and
  `copy_text` require an actual user gesture.
- Consequential actions can require a confirmation dialog via the element's
  `on` binding (`confirm: {...}`).

## Extending the catalog

1. Add a component (zod props schema) to `src/features/genui/catalog.ts`.
2. Implement it in `src/features/genui/registry.tsx`.
3. Run `pnpm genui:prompt` to regenerate `internal/server/genui_catalog_prompt.txt`.
   The generator also parses every example in the prompt guide and evaluates its
   expressions, so a broken example fails the command instead of shipping.
4. Add tests in `src/features/genui/`, then run `pnpm check` and
   `pnpm backend:check`.

## The prompt

`internal/server/genui_catalog_prompt.txt` is generated, never hand-edited, and has
two halves:

| Half | Source | Purpose |
| --- | --- | --- |
| Visual communication | `scripts/genui-prompt-guide.md` | When an interface earns its place, how to compose it, several worked examples, and the case for answering in prose |
| Catalog and syntax | `json-render`'s `catalog.prompt()`, plus `genuiCustomRules` in `catalog.ts` | Component reference, patch format, expressions, state bindings |

`scripts/gen-genui-catalog.mjs` prepends the guide, rewrites the handful of library
instructions written for application generation (it warns rather than failing if a
future `json-render` release moves them), and validates the examples first.

## Evaluating generated UI

Renderer tests prove a supplied spec draws correctly; they say nothing about what a
model writes. `scripts/genui-eval/` measures that:

```bash
node scripts/genui-eval/run.mjs --replay scripts/genui-eval/fixtures --out /tmp/eval
node scripts/genui-eval/score.mjs /tmp/eval
node scripts/genui-eval/report.mjs /tmp/eval/scores.json
```

Live runs read the same embedded system prompt from
`internal/server/genui_catalog_prompt.txt`, so an evaluation always reflects the prompt
that ships: `GENUI_EVAL_BASE_URL=… GENUI_EVAL_API_KEY=… GENUI_EVAL_MODEL=… node
scripts/genui-eval/run.mjs`. Scoring flags invalid or refused blocks, fabricated data,
text-only prompts that still drew an interface, unfenced patches and dropped lines, and
exits non-zero so it can gate.
````
