// Keep both worker inputs and the resulting image small enough for chat.
export const MERMAID_LIMITS = {
  limit: 12_000,
  maxEdges: 250,
  outputLimit: 200_000,
}
