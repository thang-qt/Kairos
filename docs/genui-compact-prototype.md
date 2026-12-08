# Compact GenUI authoring experiment

A compact `genui fence is an authoring format, not a second runtime. Raw
Markdown is still ordinary prose. A fence owns one scope. Its streaming
compiler appends nested tags to a bounded json-render tree, and the existing
renderer owns state and interaction. The original `spec JSON Patch fence is
the default authoring format and the experimental control.

## Boundaries

1. The message splitter recognizes complete line-delimited fence markers
   without buffering neighboring prose. It streams confirmed fence body
   characters into a per-block compiler and never renders them as Markdown.
2. The compiler consumes lexical input once, retaining only unfinished token
   context and open parents. It emits on complete tags, assigns stable IDs,
   resolves declarations, and lowers only catalog components, bounded
   expressions, and local actions. It never compiles JavaScript.
3. The shared close-time semantic validator and tree limits check the resulting
   json-render spec. Incomplete streams can render safely without remounting
   widgets or resetting dirty local values. Recorded JSON Patch answers
   still take their original parsing path.
4. The same runtime evaluates expressions, applies local actions, validates
   expanded trees on state changes, and sanitizes component data such as SVG.
   The backend honors the user's existing GenUI preference for both fences.

The prototype uses a small expression subset, not JSX semantics: no imports,
event code, method calls or implicit globals. Named State declarations carry
pure data. Derived declarations describe a dependency graph; they do not add
mutable aliases. Each derived node is evaluated at most once per immutable
widget-state snapshot, even when many props share a dependency. A small
node/edge/depth budget bounds the dependency graph independently of the
inline expression and rendered-tree budgets. Use a stable ID only when it is naturally meaningful. Text
lives in catalog components such as Text or Heading. Composition is borderless
unless the author explicitly chooses a container with decoration.

## Try it locally

Set `GENUI_PROMPT_MODE=compact` on the Go server and restart the dev server
when convenient. The account's GenUI preference still controls whether
interfaces are generated. Unset the variable (or use `full`) to return to
JSON Patch. `skills` remains a separate explicit mode. Both representations
remain readable for already stored answers. Regenerate the two prompt
artifacts with `pnpm genui:prompt`; the compact guide is checked against
the real compiler and runtime before output is written.

The prototype supports native state truthiness and simple comparisons for
visibility, state-backed iteration, and a local set-state action. It does
not implement arbitrary JavaScript/JSX. The compact expression compiler
normalizes `===` and `!==` to strict, non-coercing JSON-value equality,
including structural equality for arrays and objects. It does not change
how the legacy Patch dialect parses expressions.

## Decision gate

Keep both formats available. Replay old failures unchanged, and compare
paired prompts with the same provider aliases, token ceiling, sampling, and
no repair attempts on the first pass. Separate transport success, semantic
success, exact stream parity, and behavior. A blank response can pass parity.
Compare input/output usage after confirming what the provider reported.
First real UI means rendered content, not bytes, matching fences, or error
labels. Treat fast Chromium replay as UI timing, not production latency.
Blind review should judge useful visual hierarchy, clarity, and mobile fit,
not the number of widgets. A measured prototype is not a migration decision.
