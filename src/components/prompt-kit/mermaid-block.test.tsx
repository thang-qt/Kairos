// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MermaidBlock } from './mermaid-block'

vi.mock('@/app/preferences/app-preferences', function mockPreferences() {
  return {
    useResolvedTheme: function useResolvedTheme() {
      return 'light'
    },
  }
})

class PreviewWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  postMessage() {
    queueMicrotask(() =>
      this.onmessage?.({
        data: {
          alt: 'Mermaid flowchart diagram',
          width: 120,
          height: 80,
          url: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
        },
      }),
    )
  }
  terminate() {}
}

describe('Mermaid toolbar', function () {
  afterEach(function () {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('copies the source without opening it, then switches between code and diagram', async function () {
    vi.stubGlobal('Worker', PreviewWorker)
    const writeText = vi.fn().mockResolvedValue(undefined)
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    try {
      const source = 'flowchart LR\n  A --> B'
      render(<MermaidBlock source={source} />)
      const diagram = await screen.findByRole('img', {
        name: 'Mermaid flowchart diagram',
      })
      expect(screen.queryByText(/flowchart LR/)).toBeNull()

      fireEvent.click(
        screen.getByRole('button', { name: 'Copy Mermaid source' }),
      )
      expect(writeText).toHaveBeenCalledWith(source)
      await waitFor(function checkCopyFeedback() {
        expect(screen.getByRole('status').textContent).toBe(
          'Mermaid source copied.',
        )
      })
      expect(screen.getByRole('img')).toBe(diagram)

      const toggle = screen.getByRole('button', { name: 'Show Mermaid source' })
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-pressed')).toBe('true')
      expect(screen.queryByRole('img')).toBeNull()
      expect(screen.getByText(/flowchart LR/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull()

      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-pressed')).toBe('false')
      expect(screen.getByRole('img')).toBeTruthy()
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })
})
