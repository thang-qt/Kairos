// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Markdown } from './markdown'

vi.mock('./mermaid-block', function mockMermaidBlock() {
  return {
    MermaidBlock: function MermaidBlock() {
      return <img alt="Mermaid flowchart diagram" />
    },
  }
})

vi.mock('@/app/preferences/app-preferences', function mockPreferences() {
  return {
    useResolvedTheme: function useResolvedTheme() {
      return 'light'
    },
  }
})

describe('Markdown Mermaid fences', function () {
  it('switches from source to the diagram without a final text change', async function () {
    const source = '```mermaid\nflowchart LR\n  A --> B\n```'
    const view = render(<Markdown streaming>{source}</Markdown>)

    expect(screen.getByText(/flowchart LR/)).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()

    view.rerender(<Markdown>{source}</Markdown>)
    expect(
      await screen.findByRole('img', { name: 'Mermaid flowchart diagram' }),
    ).toBeTruthy()
  })
})
