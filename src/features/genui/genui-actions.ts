import { create } from 'zustand'

/**
 * Bridge between generated UI actions and the host chat screen.
 *
 * The chat screen registers a follow-up sender; GenUI specs can then trigger
 * `send_message` actions from buttons inside generated interfaces. Kept in a
 * store (not React context) so the Android transcript view, which renders
 * MessageItem without a QueryClientProvider, works unchanged.
 */
type GenUIActionBridge = {
  sendFollowUp: ((text: string) => void) | null
  setSendFollowUp: (fn: ((text: string) => void) | null) => void
}

export const useGenUIActionBridge = create<GenUIActionBridge>((set) => ({
  sendFollowUp: null,
  setSendFollowUp: (fn) => set({ sendFollowUp: fn }),
}))

type GenUIStore = {
  /** Whether the server has generative UI enabled (from /api/app/capabilities). */
  enabled: boolean
  userEnabled: boolean | undefined
  setUserEnabled: (enabled: boolean | undefined) => void
  setEnabled: (enabled: boolean) => void
}

export const useGenUIStore = create<GenUIStore>((set) => ({
  // Default to enabled: when the server has GenUI off it never emits ```spec
  // fences, so splitting is a no-op. The web app syncs the real flag from the
  // capabilities endpoint; the transcript shell has no query client.
  enabled: true,
  userEnabled: undefined,
  setUserEnabled: (userEnabled) => set({ userEnabled }),
  setEnabled: (enabled) => set({ enabled }),
}))

/** Sanitize a model-provided URL. Returns null for anything not http(s). */
export function sanitizeExternalUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const trimmed = url.trim()
  if (
    !/^https:\/\/[^\s]+$/i.test(trimmed) &&
    !/^http:\/\/[^\s]+$/i.test(trimmed)
  ) {
    return null
  }
  return trimmed
}
