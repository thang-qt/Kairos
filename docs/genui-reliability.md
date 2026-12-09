# GenUI reliability: validation and fallback

## Root causes

- `split-spec-text.ts` used the same renderer-facing field for the mutable authoring candidate and the validated answer. Closing a fence added diagnostics but did not stop the rejected candidate from mounting as interactive UI.
- Streaming text can contain syntactically complete elements whose state, expressions, or siblings are not yet available. Mounting those immediately lets transient authoring state look like an incorrect answer.
- Structural validity is not a math, interaction, grounding, or visual-quality guarantee. The mortgage and savings expressions, GB/GiB state literal, and second revenue block must be tested against independent expected behavior. A fixture or locator failure is not automatically a model failure.
- `agent-loop.go` sends partial text checkpoints and then publishes the final transcript. Its Go fence recognizer is not a semantic validator. The TypeScript validator is the current source of truth.

## Lifecycle

Before: provider text → mutable draft → renderer → diagnostics shown next to the final draft.

Now on the compact path: provider text → bounded compiler → bounded preview validation → last validated preview → fence-close validation → committed interface or read-only fallback. A valid revision retains component identities and the existing state store. An invalid final revision never remains interactive: using the historical preview as the final answer would hide missing functionality and produce different results after reload. Preview checks are deliberately capped and throttled; the final check always runs for a non-refused candidate. Legacy JSON Patch remains an unchanged evaluation baseline.

A fallback exposes only bounded scalar rows and unconditional literal text recoverable from the generated answer. It never executes formulas, resolves data bindings, or guesses missing results. “Read-only” is not a claim that the values were verified against the user’s data. Budget-refused documents get no recovery. Parser diagnostics remain available to tests and tools; prose outside the rejected interface is preserved.

## Automatic repair and providers

The server now has an **opt-in, layout-only** repair experiment. Leave it off for normal builds. To try it in a source deployment with Node.js 24 and installed frontend dependencies, set `GENUI_REPAIR_VALIDATOR` to the absolute path of `scripts/genui-repair-validator.mjs` and restart. No Node dependency is needed without that setting. Native app and packaged server distributions do not bundle this source validator.

After a successful terminal response, and only when GenUI is enabled for the account, Go asks the same TypeScript parser used by the browser to locate the first repairable closed block. Initially only invalid `flexGrow` or `flexShrink` values qualify. The server allows one tool-free attempt with the same resolved model and provider. It uses the interface body, an excerpt of the current user request, and diagnostic codes; it does not send prior chats, hidden reasoning, tool outputs, or raw diagnostic messages. Limits: 64 KiB transcript, 12 KiB block, 4 KiB user excerpt, 2,048 model output tokens, 15 seconds overall, two simultaneous repairs per server, and two seconds per validator invocation. Failed, interrupted, over-budget, or untrusted responses keep the original fallback. No retry is made.

The shared validator must accept the repaired block and its fingerprint must match the original once the two allowed layout properties are excluded. This protects element order, state, calculation descriptors, component data, actions, and prose. It cannot prove a visual layout is faithful to the data; ratio-preserving layout is tested separately. Byte offsets are computed by the shared parser and checked before replacement, including Unicode and split provider segments. An accepted repair is published only in the normal final transcript, so reconnect/reload sees the same body. Attempt outcome, duration, and provider-reported usage are observable; raw repair payloads are not logged by this path.

Use `GENUI_REPAIR_TEST_VALIDATOR="$PWD/scripts/genui-repair-validator.mjs" go test ./internal/server -run TestGenUIRepair` for the optional Go-to-Node bridge test with a fake model. Keep compact authoring portable. Verify provider capabilities before trying stricter generation formats. No live repair rate, provider latency, or provider compatibility claim is made here.

## Captured baseline

Replayed the exact 92 saved compact responses (46 Mistral Large 4, 46 GLM 5.3 Flash). All were successful provider captures, not fresh generations. Compared production splitter outputs at the pre-change merge `5262158` and the validation-boundary working tree. Assistant prose was unchanged and final block results matched one-shot parsing across 13-character streaming increments. A narrow compiler normalization converts a literal heading level such as `level={2}` to its exact catalog enum `level="2"`. It does not evaluate or coerce dynamic values or correct arbitrary math.

| Capture set     | Interface blocks | Previously mounted | Now committed | Read-only fallback |
| --------------- | ---------------: | -----------------: | ------------: | -----------------: |
| Mistral Large 4 |               34 |                 34 |            21 |                 13 |
| GLM 5.3 Flash   |               22 |                 22 |            17 |                  5 |

Both models produced blocks with invalid syntax. Mistral also produced invalid values, exceeded validation budgets, and left two fences unclosed; GLM produced one block with missing state. Seven Mistral blocks validated after the literal heading correction, including the savings and revenue captures. The remaining 18 rejected blocks no longer mount as completed interfaces. The mortgage capture still exceeds the Box.flexGrow type bounds, which is not normalized. The GLM GB/GiB capture did not request an interface. These are validation outcomes, not quantitative proof of functional or visual quality. Browser replay and functional scores are tracked separately.

Both capture sets were streamed at temperature 0, top-p 1, and an 8,192-token maximum, with guide SHA-256 `5d9407551d8b85175f33dab0d3c33c3b602cf0979b92a5dd26775342b28894f0`.

## Browser verification

On the final implementation, the four named regression prompts were replayed for both models in desktop and mobile Chromium (16 viewport audits). Twelve passed. No browser exceptions or chunk-vs-one-shot differences occurred. Both savings and revenue captures, the Mistral GB/GiB capture, and the GLM mortgage capture passed. GLM’s converter response had no amount or unit controls. The Mistral mortgage’s numeric and interaction oracles passed on the old renderer but its principal/interest visualization used raw amounts as bounded flex factors. That chart could misrepresent the split even when the numeric oracles passed. The new boundary substitutes a fallback rather than claiming the whole answer is reliable; a targeted visual repair is needed to recover that calculator without misrepresenting its chart. This is a loss of interaction, not a math defect introduced by the compiler.

The final frontend suite passed all 502 tests. The production frontend build and Go format, vet, and tests passed during the reliability work. The full set of 92 was checked against the final parser, not claimed as a final Chromium run. No blind aesthetics rating was performed. A focused live rerun is reported below.

### Layout repair verification

Across the same 92 captures, the server validator selected exactly one eligible block: the Mistral mortgage layout. All 92 still matched across chunked and one-shot parsing. An offline layout edit divided both flex weights by the same positive maximum. The resulting mortgage preserved the existing calculation expressions, passed the layout gate, and passed the independent arithmetic and control checks on desktop and mobile Chromium. The original correctly reported read-only text recovery on both viewports. The Go-to-Node test separately exercised a full successful repair through a fake provider; rejection, tool calls, cancellation, UTF-8 range preservation, and subprocess output limits are covered.

The browser harness now reports committed interactive blocks, read-only recovered tables or text, and empty fallbacks separately; a static fallback no longer counts as live UI paint. Existing numerical oracles and chunk-vs-one-shot comparisons are preserved. Compact chart fallbacks do not yet recover computed chart arrays; the fallback records what it actually rendered rather than inferring recovery.

### Focused live rerun

Using the same guide and generation settings, a fresh Mistral Large 4 mortgage response passed both desktop and mobile Chromium checks without repair (5,706 completion tokens). The fresh GLM 5.3 Flash GB/GiB response exhausted the 8,192-token budget with finish reason `length` and no visible text or interface; this was a generation failure, not a renderer failure.

One live repair attempt on the captured Mistral mortgage was rejected after 14.742 seconds. The original fallback remained in place. The recorded status does not distinguish why it was rejected. The offline and fake-provider successes do not establish live repair effectiveness.
