// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatComposer } from './chat-composer'

afterEach(function reset() {
  cleanup()
  vi.unstubAllGlobals()
})

it('previews and sends an image pasted into the prompt', async function () {
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:pasted-image'),
    revokeObjectURL: vi.fn(),
  })
  const onSubmit = vi.fn()
  render(
    <ChatComposer onSubmit={onSubmit} isLoading={false} disabled={false} />,
  )
  const prompt = screen.getByRole('textbox')
  const send = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Send message',
  })
  const file = new File(['image-data'], 'clipboard.gif', { type: 'image/gif' })

  expect(
    fireEvent.paste(prompt, {
      clipboardData: { files: [file], getData: () => '' },
    }),
  ).toBe(false)
  expect(send.disabled).toBe(true)
  expect(await screen.findByAltText('clipboard.gif')).toBeTruthy()
  expect(send.disabled).toBe(false)

  fireEvent.click(send)
  expect(onSubmit).toHaveBeenCalledWith(
    '',
    expect.objectContaining({
      attachments: [
        expect.objectContaining({ file, base64: btoa('image-data') }),
      ],
    }),
  )
})

it('lets the browser handle text-only paste', function () {
  render(<ChatComposer onSubmit={vi.fn()} isLoading={false} disabled={false} />)

  expect(
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [], getData: () => 'copied text' },
    }),
  ).toBe(true)
})
