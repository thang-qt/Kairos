// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
  afterEach(cleanup)
  const open = '```mermaid\nflowchart LR\n  A --> B\n'

  it('renders after the fence closes without waiting for the reply, then preserves the diagram', async function () {
    const view = render(<Markdown streaming>{open}</Markdown>)
    expect(screen.getByText(/flowchart LR/)).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()

    view.rerender(<Markdown streaming>{open + '```'}</Markdown>)
    expect(screen.queryByRole('img')).toBeNull()
    const closed = open + '```\n'
    view.rerender(<Markdown streaming>{closed}</Markdown>)
    const diagram = await screen.findByRole('img', {
      name: 'Mermaid flowchart diagram',
    })

    const continued = closed + '\nThe reply continues.'
    view.rerender(<Markdown streaming>{continued}</Markdown>)
    expect(screen.getByText('The reply continues.')).toBeTruthy()
    expect(screen.getByRole('img')).toBe(diagram)
    view.rerender(<Markdown>{continued}</Markdown>)
    expect(screen.getByRole('img')).toBe(diagram)
  })

  it('accepts a closing fence at EOF when the stream ends with unchanged text', async function () {
    const source = open + '```'
    const view = render(<Markdown streaming>{source}</Markdown>)
    expect(screen.queryByRole('img')).toBeNull()
    view.rerender(<Markdown>{source}</Markdown>)
    expect(
      await screen.findByRole('img', { name: 'Mermaid flowchart diagram' }),
    ).toBeTruthy()
  })

  it('keeps an unfinished fence as source, even after the stream ends', function () {
    render(<Markdown>{open + '    ```\n'}</Markdown>)
    expect(screen.getByText(/flowchart LR/)).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it.each(['kairosmermaidready', 'kairosmermaidready-example'])(
    'cannot spoof the internal fence label: %s',
    function (label) {
      render(
        <Markdown streaming>
          {open.replace('```mermaid', '```' + label)}
        </Markdown>,
      )
      expect(screen.getByText(/flowchart LR/)).toBeTruthy()
      expect(screen.queryByRole('img')).toBeNull()
    },
  )

  it('recognizes nested tilde fences and does not render a second unfinished fence', async function () {
    const quoted =
      '> ~~~mermaid\r\n> flowchart LR\r\n>   A --> B\r\n> ~~~~\r\n\r\n'
    render(<Markdown streaming>{quoted + open}</Markdown>)
    expect(
      await screen.findByRole('img', { name: 'Mermaid flowchart diagram' }),
    ).toBeTruthy()
    expect(screen.getAllByRole('img')).toHaveLength(1)
    expect(screen.getByText(/flowchart LR/)).toBeTruthy()
  })
})
