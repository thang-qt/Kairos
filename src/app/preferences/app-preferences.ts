import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type ThemeMode = 'system' | 'light' | 'dark'
export type ThemePalette =
  | 'default'
  | 'harvest'
  | 'mist'
  | 'canopy'
  | 'ember'
  | 'tide'

export const THEME_PALETTE_OPTIONS = [
  {
    value: 'default',
    label: 'Default',
    description: 'Quiet neutrals with restrained contrast.',
  },
  {
    value: 'harvest',
    label: 'Harvest',
    description: 'Warm parchment, brass accents, and dusk-brown depth.',
  },
  {
    value: 'mist',
    label: 'Mist',
    description: 'Soft blue-grays with cool highlights and calm contrast.',
  },
  {
    value: 'canopy',
    label: 'Canopy',
    description: 'Muted moss, sage, and bark tones with grounded contrast.',
  },
  {
    value: 'ember',
    label: 'Ember',
    description: 'Clay reds and smoke-charcoal tones with warmer contrast.',
  },
  {
    value: 'tide',
    label: 'Tide',
    description: 'Slate blues and sea-glass accents with crisp structure.',
  },
] satisfies Array<{
  value: ThemePalette
  label: string
  description: string
}>

export type ReasoningCollapseMode =
  | 'collapsed'
  | 'expanded-while-thinking'
  | 'expanded'

export type ChatSettings = {
  showToolMessages: boolean
  showReasoningBlocks: boolean
  reasoningCollapseMode: ReasoningCollapseMode
  // Show a working turn's steps in the chat until its answer starts.
  showLiveActivity: boolean
  showConversationNavigator: boolean
  showSidebarSectionCounts: boolean
  themeMode: ThemeMode
  themePalette: ThemePalette
  wideMode: boolean
  offlineCacheEnabled: boolean
  // Render ```spec generative-UI blocks in assistant answers. Combined with
  // the server-side capability flag (GENUI_ENABLED) in the chat screen.
  genuiEnabled: boolean
}

type ChatSettingsState = {
  settings: ChatSettings
  updateSettings: (updates: Partial<ChatSettings>) => void
}

const THEME_MODE_CLASS_NAMES = ['light', 'dark', 'system'] as const
const THEME_PALETTE_CLASS_NAMES = [
  'theme-default',
  'theme-harvest',
  'theme-mist',
  'theme-canopy',
  'theme-ember',
  'theme-tide',
] as const

const DEFAULT_CHAT_SETTINGS: ChatSettings = {
  showToolMessages: true,
  showReasoningBlocks: true,
  reasoningCollapseMode: 'expanded-while-thinking',
  showLiveActivity: false,
  showConversationNavigator: true,
  showSidebarSectionCounts: false,
  themeMode: 'system',
  themePalette: 'default',
  wideMode: true,
  offlineCacheEnabled: true,
  genuiEnabled: true,
}

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark'
}

function isThemePalette(value: unknown): value is ThemePalette {
  return (
    value === 'default' ||
    value === 'harvest' ||
    value === 'mist' ||
    value === 'canopy' ||
    value === 'ember' ||
    value === 'tide'
  )
}

function isReasoningCollapseMode(
  value: unknown,
): value is ReasoningCollapseMode {
  return (
    value === 'collapsed' ||
    value === 'expanded-while-thinking' ||
    value === 'expanded'
  )
}

function normalizeThemePalette(value: unknown): ThemePalette | null {
  if (value === 'gruvbox') return 'harvest'
  if (value === 'catppuccin') return 'mist'
  if (value === 'everforest') return 'canopy'
  return isThemePalette(value) ? value : null
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function normalizeChatSettings(value: unknown): ChatSettings {
  const record = objectRecord(value)
  const legacyTheme = record?.theme
  const normalizedThemePalette = normalizeThemePalette(record?.themePalette)
  const themeMode = isThemeMode(record?.themeMode)
    ? record.themeMode
    : isThemeMode(legacyTheme)
      ? legacyTheme
      : DEFAULT_CHAT_SETTINGS.themeMode
  const themePalette =
    normalizedThemePalette ?? DEFAULT_CHAT_SETTINGS.themePalette

  let reasoningCollapseModeValue = record?.reasoningCollapseMode
  if (reasoningCollapseModeValue === 'expand-streaming') {
    reasoningCollapseModeValue = 'expanded-while-thinking'
  }

  const reasoningCollapseMode = isReasoningCollapseMode(
    reasoningCollapseModeValue,
  )
    ? reasoningCollapseModeValue
    : DEFAULT_CHAT_SETTINGS.reasoningCollapseMode

  return {
    showToolMessages: booleanOrDefault(
      record?.showToolMessages,
      DEFAULT_CHAT_SETTINGS.showToolMessages,
    ),
    showReasoningBlocks: booleanOrDefault(
      record?.showReasoningBlocks,
      DEFAULT_CHAT_SETTINGS.showReasoningBlocks,
    ),
    reasoningCollapseMode,
    showLiveActivity: booleanOrDefault(
      record?.showLiveActivity,
      DEFAULT_CHAT_SETTINGS.showLiveActivity,
    ),
    showConversationNavigator: booleanOrDefault(
      record?.showConversationNavigator,
      DEFAULT_CHAT_SETTINGS.showConversationNavigator,
    ),
    showSidebarSectionCounts: booleanOrDefault(
      record?.showSidebarSectionCounts,
      DEFAULT_CHAT_SETTINGS.showSidebarSectionCounts,
    ),
    themeMode,
    themePalette,
    wideMode: booleanOrDefault(
      record?.wideMode,
      DEFAULT_CHAT_SETTINGS.wideMode,
    ),
    offlineCacheEnabled: booleanOrDefault(
      record?.offlineCacheEnabled,
      DEFAULT_CHAT_SETTINGS.offlineCacheEnabled,
    ),
    genuiEnabled: booleanOrDefault(
      record?.genuiEnabled,
      DEFAULT_CHAT_SETTINGS.genuiEnabled,
    ),
  }
}

export function themePaletteClassName(themePalette: ThemePalette): string {
  if (themePalette === 'harvest') return 'theme-harvest'
  if (themePalette === 'mist') return 'theme-mist'
  if (themePalette === 'canopy') return 'theme-canopy'
  if (themePalette === 'ember') return 'theme-ember'
  if (themePalette === 'tide') return 'theme-tide'
  return 'theme-default'
}

export function applyThemeSettingsToDocument(settings: {
  themeMode: ThemeMode
  themePalette: ThemePalette
}) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.remove(...THEME_MODE_CLASS_NAMES, ...THEME_PALETTE_CLASS_NAMES)
  root.classList.add(
    settings.themeMode,
    themePaletteClassName(settings.themePalette),
  )
  if (
    settings.themeMode === 'system' &&
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    root.classList.add('dark')
  }
  updateThemeColorMeta(root)
}

function updateThemeColorMeta(root: HTMLElement) {
  const styles = getComputedStyle(root)
  const lightSurface = styles.getPropertyValue('--theme-light-surface').trim()
  const darkSurface = styles.getPropertyValue('--theme-dark-surface').trim()
  const currentSurface = styles.getPropertyValue('--theme-surface').trim()

  document
    .querySelector('[data-theme-color-mode="light"]')
    ?.setAttribute('content', lightSurface)
  document
    .querySelector('[data-theme-color-mode="dark"]')
    ?.setAttribute('content', darkSurface)
  document
    .querySelector('[data-theme-color-mode="current"]')
    ?.setAttribute('content', currentSurface)
}

export const useChatSettingsStore = create<ChatSettingsState>()(
  persist(
    (set) => ({
      settings: DEFAULT_CHAT_SETTINGS,
      updateSettings: (updates) =>
        set((state) => {
          const nextSettings = { ...state.settings, ...updates }
          if (
            updates.themeMode !== undefined ||
            updates.themePalette !== undefined
          ) {
            applyThemeSettingsToDocument(nextSettings)
          }
          return {
            settings: nextSettings,
          }
        }),
    }),
    {
      name: 'chat-settings',
      version: 6,
      migrate: (persistedState) => {
        const state = objectRecord(persistedState)
        return {
          ...state,
          settings: normalizeChatSettings(state?.settings),
        }
      },
      onRehydrateStorage: () => (state) => {
        applyThemeSettingsToDocument(state?.settings ?? DEFAULT_CHAT_SETTINGS)
      },
    },
  ),
)

export function useChatSettings() {
  const settings = useChatSettingsStore((state) => state.settings)
  const updateSettings = useChatSettingsStore((state) => state.updateSettings)

  return {
    settings,
    updateSettings,
  }
}

export function useResolvedTheme() {
  const themeMode = useChatSettingsStore((state) => state.settings.themeMode)
  const [systemIsDark, setSystemIsDark] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    setSystemIsDark(media.matches)
    function handleChange(event: MediaQueryListEvent) {
      setSystemIsDark(event.matches)
    }
    media.addEventListener('change', handleChange)
    return () => media.removeEventListener('change', handleChange)
  }, [])

  return useMemo(() => {
    if (themeMode === 'dark') return 'dark'
    if (themeMode === 'light') return 'light'
    return systemIsDark ? 'dark' : 'light'
  }, [themeMode, systemIsDark])
}
