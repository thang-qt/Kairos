// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantAnswer } from './assistant-answer'
import { recordedGenUIRegressions } from './recorded-genui-regressions'
import { useGenUIStore } from './genui-actions'
import type { MessageContent } from '../chat/types'

// Rendering a ```spec fence as a code block pulls in the code highlighter,
// which reads the theme via matchMedia (absent in jsdom).
const prefMocks = vi.hoisted(function () {
  return { genuiPrefEnabled: true }
})
vi.mock('@/app/preferences/app-preferences', function mockPreferences() {
  return {
    useResolvedTheme: function useResolvedTheme() {
      return 'light'
    },
    useChatSettingsStore: function useChatSettingsStore(
      selector: (state: { settings: { genuiEnabled: boolean } }) => unknown,
    ) {
      return selector({
        settings: { genuiEnabled: prefMocks.genuiPrefEnabled },
      })
    },
  }
})

function textPart(text: string): MessageContent {
  return { type: 'text', text }
}

const specFence = [
  '```genui',
  '<Interface><Card title="Generated card"><Text content="Interactive body"/></Card></Interface>',
  '```',
].join('\n')

const secondSpecFence = [
  '```genui',
  '<Interface><Metric label="Second block" value="42%"/></Interface>',
  '```',
].join('\n')

describe('AssistantAnswer', function () {
  afterEach(function () {
    cleanup()
    useGenUIStore.getState().setEnabled(true)
    prefMocks.genuiPrefEnabled = true
  })

  it('renders plain markdown answers unchanged when no spec is present', function () {
    const parts = [textPart('Hello **world**')]
    const view = render(
      <AssistantAnswer
        parts={parts}
        answerIndexes={new Set([0])}
        streaming={false}
      />,
    )
    expect(view.container.textContent).toContain('Hello')
    // No GenUI pipeline was triggered.
    expect(view.container.querySelector('[data-genui-root]')).toBeNull()
    view.unmount()
  })

  it('preserves ordinary Markdown syntax split across provider text parts', async function () {
    const view = render(
      <AssistantAnswer
        parts={[textPart('This is **ordi'), textPart('nary Markdown**.')]}
        answerIndexes={new Set([0, 1])}
        streaming={false}
      />,
    )
    await waitFor(
      function checkInlineMarkdown() {
        expect(view.container.querySelector('strong')?.textContent).toBe(
          'ordinary Markdown',
        )
      },
      { timeout: 10000 },
    )
    expect(view.container.querySelector('[data-genui-root]')).toBeNull()
    view.unmount()
  }, 30000)

  it('renders each fence as its own independent block', async function () {
    const parts = [
      textPart(
        `Intro.\n\n${specFence}\n\nBetween.\n\n${secondSpecFence}\n\nOutro.`,
      ),
    ]
    const view = render(
      <AssistantAnswer
        parts={parts}
        answerIndexes={new Set([0])}
        streaming={false}
      />,
    )
    expect(
      await screen.findByText('Generated card', {}, { timeout: 10000 }),
    ).toBeTruthy()
    expect(
      await screen.findByText('Second block', {}, { timeout: 10000 }),
    ).toBeTruthy()
    // Two roots, not one merged tree.
    expect(view.container.querySelectorAll('[data-genui-root]')).toHaveLength(2)
    const text = view.container.textContent ?? ''
    expect(text).toContain('Intro.')
    expect(text).toContain('Between.')
    expect(text).toContain('Outro.')
    expect(text).not.toContain('```spec')
    expect(text).not.toContain('"op":"add"')
    view.unmount()
  }, 30000)

  it('interleaves prose and a live spec, hiding the raw fence', async function () {
    const parts = [
      textPart(`Here is a card.\n\n${specFence}\n\nHope that helps!`),
    ]
    const view = render(
      <AssistantAnswer
        parts={parts}
        answerIndexes={new Set([0])}
        streaming={false}
      />,
    )
    expect(
      await screen.findByText('Generated card', {}, { timeout: 10000 }),
    ).toBeTruthy()
    expect(
      await screen.findByText('Interactive body', {}, { timeout: 10000 }),
    ).toBeTruthy()
    expect(view.container.textContent).toContain('Here is a card.')
    expect(view.container.textContent).toContain('Hope that helps!')
    expect(view.container.textContent).not.toContain('```spec')
    expect(view.container.textContent).not.toContain('"op":"add"')
    view.unmount()
    // The renderer chunk is lazy-loaded; allow time for it under full-suite load.
  }, 30000)

  it('renders a partial spec while the stream is still open', async function () {
    const partial = [
      'Working on it...',
      '```genui',
      '<Interface><Card title="Streaming card"/>',
      '',
    ].join('\n')
    const parts = [textPart(partial)]
    const view = render(
      <AssistantAnswer parts={parts} answerIndexes={new Set([0])} streaming />,
    )
    expect(
      await screen.findByText('Streaming card', {}, { timeout: 10000 }),
    ).toBeTruthy()
    expect(view.container.textContent).toContain('Working on it...')
    view.unmount()
  }, 30000)

  it('hides the spec fence and renders prose only when GenUI is disabled server-side', function () {
    useGenUIStore.getState().setEnabled(false)
    const parts = [textPart(`Answer:\n\n${specFence}\n\nDone.`)]
    const view = render(
      <AssistantAnswer
        parts={parts}
        answerIndexes={new Set([0])}
        streaming={false}
      />,
    )
    expect(screen.queryByText('Generated card')).toBeNull()
    expect(view.container.querySelector('[data-genui-root]')).toBeNull()
    expect(view.container.textContent).toContain('Answer:')
    expect(view.container.textContent).toContain('Done.')
    expect(view.container.textContent).not.toContain('"op":"add"')
    expect(view.container.textContent).not.toContain('```spec')
    view.unmount()
  })

  it('hides the spec fence when the user disables generative UI in settings', function () {
    prefMocks.genuiPrefEnabled = false
    const parts = [textPart(`Answer:\n\n${specFence}\n\nDone.`)]
    const view = render(
      <AssistantAnswer
        parts={parts}
        answerIndexes={new Set([0])}
        streaming={false}
      />,
    )
    expect(screen.queryByText('Generated card')).toBeNull()
    expect(view.container.querySelector('[data-genui-root]')).toBeNull()
    expect(view.container.textContent).toContain('Answer:')
    expect(view.container.textContent).not.toContain('"op":"add"')
    view.unmount()
  })

  it.each([
    ['mortgage', 'Monthly payment', 'Interest rate (%)'],
    ['savings', 'Monthly deposit', 'Target amount ($)'],
  ] as const)(
    'diagnoses recorded %s math and malformed patches on close',
    async function (key, label, sliderLabel) {
      const fixture = recordedGenUIRegressions[key]
      const indexes = new Set([0])
      const partial = fixture.slice(0, -1).join('\n') + '\n'
      const view = render(
        <AssistantAnswer
          legacyPatchForEvaluation
          parts={[textPart(partial)]}
          answerIndexes={indexes}
          streaming
        />,
      )
      await screen.findByText(label, {}, { timeout: 10000 })
      const slider = screen.getByRole('slider', { name: sliderLabel })
      expect(
        view.container.querySelector('[data-genui-block-diagnostic]'),
      ).toBeNull()
      view.rerender(
        <AssistantAnswer
          legacyPatchForEvaluation
          parts={[textPart(fixture.join('\n'))]}
          answerIndexes={indexes}
          streaming={false}
        />,
      )
      const notice = view.container.querySelector(
        '[data-genui-block-diagnostic]',
      )
      expect(
        notice?.getAttribute('data-genui-block-diagnostic')?.split(','),
      ).toContain('malformed_patch')
      expect(
        screen
          .getByText(label)
          .closest('[data-genui-metric]')
          ?.querySelector('[data-genui-unavailable]'),
      ).not.toBeNull()
      expect(screen.getByRole('slider', { name: sliderLabel })).toBe(slider)
      view.unmount()
    },
    30000,
  )

  it('shows explicit unavailable values for the recorded GB/GiB expression stored as raw state', async function () {
    const view = render(
      <AssistantAnswer
        legacyPatchForEvaluation
        parts={[textPart(recordedGenUIRegressions.converter.join('\n'))]}
        answerIndexes={new Set([0])}
        streaming={false}
      />,
    )
    await waitFor(
      () => {
        expect(
          view.container.querySelectorAll(
            '[data-genui-metric] [data-genui-unavailable]',
          ),
        ).toHaveLength(4)
      },
      { timeout: 10000 },
    )
    expect(screen.getAllByText('Value unavailable')).toHaveLength(4)
    view.unmount()
  }, 30000)

  it('does not inherit seeded state from the first recorded revenue block', async function () {
    const view = render(
      <AssistantAnswer
        legacyPatchForEvaluation
        parts={[textPart(recordedGenUIRegressions.revenue.join('\n'))]}
        answerIndexes={new Set([0])}
        streaming={false}
      />,
    )
    await screen.findByText('Total Q3 revenue', {}, { timeout: 10000 })
    const [first, second] = Array.from(
      view.container.querySelectorAll('[data-genui-root]'),
    )
    expect(first?.textContent).toContain('Q3 actuals')
    expect(first?.querySelector('[data-genui-block-diagnostic]')).toBeNull()
    expect(
      second?.querySelectorAll(
        '[data-genui-metric] [data-genui-unavailable="missing_state"]',
      ),
    ).toHaveLength(3)
    expect(
      second
        ?.querySelector('[data-genui-block-diagnostic]')
        ?.getAttribute('data-genui-block-diagnostic')
        ?.split(','),
    ).toContain('missing_state')
    view.unmount()
  }, 30000)

  it('drops invalid compact interactivity on completion and preserves surrounding prose', async function () {
    const partial =
      'Intro.\n\n```genui\n<Interface><Text content="Read-only context"/><Metric label="Committed metric" value={7}/>'
    const final =
      partial +
      '<Metric label="Broken metric" value="@missing"/></Interface>\n```\n\nOutro.'
    const indexes = new Set([0])
    const view = render(
      <AssistantAnswer
        parts={[textPart(partial)]}
        answerIndexes={indexes}
        streaming
      />,
    )
    await screen.findByText('Committed metric', {}, { timeout: 10000 })
    view.rerender(
      <AssistantAnswer
        parts={[textPart(final)]}
        answerIndexes={indexes}
        streaming={false}
      />,
    )
    expect(screen.queryByText('Committed metric')).toBeNull()
    expect(screen.queryByText('Broken metric')).toBeNull()
    expect(screen.getByText('Read-only context')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('read-only')
    expect(view.container.textContent).toContain('Intro.')
    expect(view.container.textContent).toContain('Outro.')
  }, 30000)

  it('renders multiple answer parts in order', function () {
    const parts = [textPart('First'), textPart('Second')]
    const view = render(
      <AssistantAnswer
        parts={parts}
        answerIndexes={new Set([0, 1])}
        streaming={false}
      />,
    )
    const text = view.container.textContent ?? ''
    expect(text.indexOf('First')).toBeLessThan(text.indexOf('Second'))
    view.unmount()
  })
})
