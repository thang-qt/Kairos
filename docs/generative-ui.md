# Generative UI (GenUI)

Kairos can render interactive, AI-composed interfaces inline in chat — cards,
charts, sliders, forms and tables that appear progressively while the model is
still generating, alongside its Markdown prose. This is built on
[json-render](https://json-render.dev) (Vercel's open-source generative UI
engine): the model emits declarative UI specs, and Kairos renders them with a
trusted, allowlisted React component registry.

## How it works

````
User prompt
  → Go backend (system prompt includes the component catalog, inline mode)
  → provider streams plain text deltas (existing event stream, unchanged)
  → model interleaves prose with ```spec fenced JSONL patch lines
  → frontend splits text/spec progressively (createMixedStreamParser)
  → patches accumulate into a spec (applySpecPatch)
  → <Renderer> draws it via the catalog registry with reactive state
````

- The wire format is json-render's _inline mode_: prose plus ` ```spec `
  blocks containing one RFC 6902 JSON patch per line. No protocol changes were
  needed — specs ride inside the existing assistant text parts, so they
  persist with the conversation and reload reconstructs the interface.
- Progressive rendering comes from replaying patch lines as they arrive;
  incomplete lines are held back until they parse.
- Interactivity is local: `$state` / `$bindState` bindings update charts and
  computed values in place without another inference. Actions (`send_message`,
  `open_link`, `copy_text`, plus built-ins like `setState`) are handled by
  allowlisted handlers.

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

  ```spec fences are stripped and the answer renders as plain prose.

  ```

## Layout controls

- `Card` has a `variant: "plain"` mode that drops the border, background and
  default padding so generated UI can sit flush inside the prose; `Stack`,
  `Row`, `Grid` and `Card` all accept `padding` ("none" by default on Stack/Row).
- `width` ("full" default, "auto" shrink-to-fit, or a pixel value clamped to
  120-1200) and `maxWidth` (clamped to 120-1400) on `Stack`/`Row`/`Grid`/`Card`
  let the agent size the interface instead of always spanning the message
  column (the chat wrapper caps the root at 1200px).

## Security model

- Only components in `catalog.ts` can render; unknown types fall back to a
  text placeholder, and render errors are caught by an error boundary.
- Spec patches are restricted to `/root`, `/elements`, `/state` with prototype
  keys rejected, and capped (patch count, element count, spec depth, byte
  sizes). Malformed or oversized specs fall back to rendering the raw text.
- Props are plain JSON data — never code. URLs are sanitized to http(s),
  links open with `rel="noreferrer noopener"`, and `$computed` resolves only
  against an allowlisted set of pure math/data functions
  (`genui-functions.ts`), so there is no eval surface.
- Consequential actions can require a confirmation dialog via the element's
  `on` binding (`confirm: {...}`).

## Extending the catalog

1. Add a component (zod props schema) to `src/features/genui/catalog.ts`.
2. Implement it in `src/features/genui/registry.tsx`.
3. Run `pnpm genui:prompt` to regenerate `internal/server/genui_catalog_prompt.txt`.
4. Add tests in `src/features/genui/`, then run `pnpm check` and
   `pnpm backend:check`.
