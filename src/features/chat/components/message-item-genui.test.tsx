// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MessageItem } from './message-item'
import { useGenUIStore } from '@/features/genui/genui-actions'
import type { ConversationTurn } from '../types'

// MessageItem reads display preferences whose effect touches matchMedia (jsdom lacks it).
vi.mock('@/app/preferences/app-preferences', function mockPreferences() {
  return {
    useChatSettingsStore: function useChatSettingsStore(
      selector?: (state: { settings: Record<string, boolean> }) => unknown,
    ) {
      const state = {
        settings: {
          showReasoningBlocks: true,
          showToolMessages: true,
          showLiveActivity: false,
          genuiEnabled: true,
        },
      }
      return selector ? selector(state) : state
    },
    useResolvedTheme: function useResolvedTheme() {
      return 'light'
    },
  }
})

const specFence = [
  '```spec',
  '{"op":"add","path":"/root","value":"root"}',
  '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"title":"Interest calculator"},"children":["body"]}}',
  '{"op":"add","path":"/elements/body","value":{"type":"Text","props":{"content":"Adjust the slider to explore."},"children":[]}}',
  '```',
].join('\n')

function assistantTurn(text: string): ConversationTurn {
  return {
    id: 'turn-1',
    role: 'assistant',
    status: 'completed',
    timestamp: 1_700_000_000_000,
    content: [{ type: 'text', text }],
  }
}

describe('MessageItem GenUI integration', function () {
  afterEach(function () {
    useGenUIStore.getState().setEnabled(true)
  })

  it('renders a streamed spec fence inside an assistant message as live UI', async function () {
    const message = assistantTurn(
      `Here is the calculator.\n\n${specFence}\n\nTry it out.`,
    )
    const view = render(
      <MessageItem
        message={message}
        modelLabelById={new Map()}
        toolResultsByCallId={new Map()}
      />,
    )
    expect(
      await screen.findByText('Interest calculator', {}, { timeout: 10000 }),
    ).toBeTruthy()
    expect(
      await screen.findByText(
        'Adjust the slider to explore.',
        {},
        { timeout: 10000 },
      ),
    ).toBeTruthy()
    expect(view.container.textContent).toContain('Here is the calculator.')
    expect(view.container.textContent).toContain('Try it out.')
    expect(view.container.textContent).not.toContain('"op":"add"')
    view.unmount()
    // The renderer chunk is lazy-loaded; allow time for it under full-suite load.
  }, 30000)

  it('keeps plain assistant messages free of GenUI rendering', function () {
    const message = assistantTurn('Just a plain answer, no UI needed.')
    const view = render(
      <MessageItem
        message={message}
        modelLabelById={new Map()}
        toolResultsByCallId={new Map()}
      />,
    )
    expect(view.container.textContent).toContain(
      'Just a plain answer, no UI needed.',
    )
    expect(
      view.container.querySelector('.recharts-responsive-container'),
    ).toBeNull()
    view.unmount()
  })
})
