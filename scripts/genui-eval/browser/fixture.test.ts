// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

vi.mock('@/features/genui/genui-actions', function () {
  return {
    useGenUIStore: {
      getState: () => ({ setEnabled() {}, setUserEnabled() {} }),
    },
  }
})
vi.mock('@/features/genui/assistant-answer', function () {
  return { AssistantAnswer: () => null }
})

it('reports recovered table and text separately from the notice and live renderer', async function () {
  document.body.innerHTML = '<main id="root"></main>'
  const { blockOutcomes } = await import('./fixture')
  const sample = document.createElement('div')
  sample.innerHTML = `
    <div data-genui-root data-genui-block-status="fallback">
      <div data-genui-fallback>
        <p role="status">The interactive view is unavailable.</p>
        <table><tbody><tr><td>42</td></tr></tbody></table>
      </div>
    </div>
    <div data-genui-root data-genui-block-status="fallback">
      <div data-genui-fallback>
        <p role="status">The interactive view is unavailable.</p>
        <p>Recovered explanation.</p>
      </div>
    </div>
    <div data-genui-root data-genui-block-status="committed">
      <table><tbody><tr><td>42</td></tr></tbody></table>
    </div>`
  expect(blockOutcomes(sample)).toEqual([
    {
      status: 'fallback',
      interactive: false,
      recoveredTable: true,
      recoveredText: false,
    },
    {
      status: 'fallback',
      interactive: false,
      recoveredTable: false,
      recoveredText: true,
    },
    {
      status: 'committed',
      interactive: false,
      recoveredTable: false,
      recoveredText: false,
    },
  ])
})
