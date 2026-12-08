// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { compileSpecStream, type Spec } from '@json-render/core'
import { GenUIRenderer } from './genui-renderer'

// The three composable primitives (Box, Icon, Image) are rendered through the
// same path a streamed answer takes: a Spec compiled from JSONL patches.

function specFrom(lines: Array<string>): Spec {
  return compileSpecStream(lines.join('\n')) as unknown as Spec
}

function rootLine(root: string): string {
  return `{"op":"add","path":"/root","value":"${root}"}`
}

function elementLine(
  id: string,
  type: string,
  props: Record<string, unknown>,
  children: Array<string> = [],
): string {
  return `{"op":"add","path":"/elements/${id}","value":${JSON.stringify({
    type,
    props,
    children,
  })}}`
}

function renderBox(props: Record<string, unknown>) {
  const spec = specFrom([
    rootLine('root'),
    elementLine('root', 'Box', props, ['body']),
    elementLine('body', 'Text', { content: 'Box content' }),
  ])
  return render(<GenUIRenderer spec={spec} />)
}

describe('Box primitive', function () {
  it('paints data colors literally and declines CSS that is not hex', function () {
    const valid = renderBox({ fill: '#3B6EA5', fillTone: 'accent' })
    const swatch = valid.container.firstElementChild as HTMLElement
    expect(swatch.style.backgroundColor).toBe('rgb(59, 110, 165)')
    valid.unmount()
    const invalid = renderBox({ fill: 'url(https://example.invalid/pixel)' })
    const box = invalid.container.firstElementChild as HTMLElement
    expect(box.style.backgroundColor).toBe('')
    invalid.unmount()
  })

  it('applies padding, radius and surface tokens', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine(
        'root',
        'Box',
        {
          padding: 'lg',
          radius: 'md',
          surface: 'subtle',
          clipChildren: true,
        },
        ['body'],
      ),
      elementLine('body', 'Text', { content: 'Framed content' }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const box = view.container.firstElementChild as HTMLElement
    // padding "lg" is the largest step (p-6), and nothing else adds padding.
    expect(box.className).toContain('p-6')
    expect(view.container.querySelectorAll('.p-2').length).toBe(0)
    expect(view.container.querySelectorAll('.p-4').length).toBe(0)
    // radius "md" lines up with the input chrome.
    expect(box.className).toContain('rounded-lg')
    // surface "subtle" is the tinted fill Card uses for its subtle variant.
    expect(box.className).toContain('bg-primary-100')
    expect(box.className).toContain('border-primary-200')
    // clipChildren hides overflow.
    expect(box.className).toContain('overflow-hidden')
    expect(screen.getByText('Framed content')).toBeTruthy()
    view.unmount()
  })

  it('separates the steps: small padding, full radius, outline surface', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine(
        'root',
        'Box',
        { padding: 'sm', radius: 'full', surface: 'outline' },
        ['body'],
      ),
      elementLine('body', 'Text', { content: 'Chip' }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const box = view.container.firstElementChild as HTMLElement
    expect(box.className).toContain('p-2')
    expect(box.className).toContain('rounded-full')
    // outline keeps the border but adds no fill.
    expect(box.className).toContain('border-primary-200')
    expect(box.className).not.toContain('bg-primary-100')
    expect(box.className).not.toContain('bg-primary-50')
    expect(box.className).not.toContain('overflow-hidden')
    view.unmount()
  })

  it('adds a border only when asked, and no chrome by default', function () {
    const plainView = renderBox({})
    const plainBox = plainView.container.firstElementChild as HTMLElement
    expect(plainBox.className).not.toContain('border')
    expect(plainBox.className).not.toContain('bg-primary')
    expect(plainBox.className).not.toContain('rounded')
    plainView.unmount()

    const borderView = renderBox({ border: true })
    const borderBox = borderView.container.firstElementChild as HTMLElement
    // border: true draws the outline but still adds no fill.
    expect(borderBox.className).toContain('border-primary-200')
    expect(borderBox.className).not.toContain('bg-primary')
    borderView.unmount()
  })

  it('honours width, maxWidth and aspectRatio', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Box', {
        width: 320,
        maxWidth: 400,
        aspectRatio: 1.5,
      }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const box = view.container.firstElementChild as HTMLElement
    expect(box.style.width).toBe('320px')
    expect(box.style.maxWidth).toBe('400px')
    expect(box.style.aspectRatio).toBe('1.5')
    view.unmount()
  })

  it('clamps an absurd aspect ratio instead of collapsing', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Box', { aspectRatio: 500 }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const box = view.container.firstElementChild as HTMLElement
    expect(box.style.aspectRatio).toBe('10')
    view.unmount()
  })
})

describe('Icon primitive', function () {
  it('renders an allowlisted glyph with the shared icon defaults', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Icon', { name: 'check', label: 'Done' }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const svg = view.container.querySelector('svg')
    expect(svg).toBeTruthy()
    // Default size and stroke match the app-wide icon convention.
    expect(svg?.getAttribute('width')).toBe('20')
    expect(svg?.getAttribute('height')).toBe('20')
    expect(svg?.getAttribute('stroke-width')).toBe('1.5')
    // A label makes the glyph an accessible image.
    expect(screen.getByRole('img', { name: 'Done' })).toBeTruthy()
    view.unmount()
  })

  it('renders nothing for a name outside the allowlist', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Icon', { name: 'definitely-not-an-icon' }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    expect(view.container.querySelector('svg')).toBeNull()
    expect(view.container.querySelector('[role="img"]')).toBeNull()
    view.unmount()
  })

  it('renders nothing for prototype keys used as names', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Icon', { name: 'constructor' }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    expect(view.container.querySelector('svg')).toBeNull()
    view.unmount()
  })

  it('renders nothing hostile for an unknown name next to a known one', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Stack', { gap: 4 }, ['known', 'unknown']),
      elementLine('known', 'Icon', { name: 'sparkles', tone: 'success' }),
      elementLine('unknown', 'Icon', { name: 'Bomb' }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    // Exactly one glyph: the unknown name contributes nothing.
    expect(view.container.querySelectorAll('svg').length).toBe(1)
    const svg = view.container.querySelector('svg') as SVGElement
    expect(svg.getAttribute('class')).toContain('text-primary-700')
    view.unmount()
  })

  it('clamps a size prop into the allowed range', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Icon', { name: 'clock', size: 400 }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    expect(view.container.querySelector('svg')?.getAttribute('width')).toBe(
      '48',
    )
    view.unmount()
  })

  it('hides an unlabelled glyph from assistive tech', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Icon', { name: 'search' }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const svg = view.container.querySelector('svg')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(view.container.querySelector('[role="img"]')).toBeNull()
    view.unmount()
  })
})

describe('Image primitive', function () {
  it('renders an https image lazily and without a referrer', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Image', {
        src: 'https://example.com/cat.png',
        alt: 'A cat',
        width: 240,
        height: 160,
        rounded: true,
      }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const img = view.container.querySelector('img')
    expect(img).toBeTruthy()
    expect(img?.getAttribute('src')).toBe('https://example.com/cat.png')
    expect(img?.getAttribute('alt')).toBe('A cat')
    expect(img?.getAttribute('loading')).toBe('lazy')
    expect(img?.getAttribute('decoding')).toBe('async')
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(img?.style.width).toBe('240px')
    expect(img?.style.height).toBe('160px')
    expect(img?.className).toContain('rounded-lg')
    view.unmount()
  })

  it('applies aspectRatio and object-fit', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Image', {
        src: 'http://example.com/chart.png',
        alt: 'Chart',
        aspectRatio: 2,
        fit: 'contain',
      }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const img = view.container.querySelector('img')
    expect(img?.style.aspectRatio).toBe('2')
    expect(img?.style.objectFit).toBe('contain')
    view.unmount()
  })

  it('rejects data:, blob:, file: and javascript: sources', function () {
    const hostile = [
      'data:image/svg+xml;base64,PHN2Zy8+',
      'blob:https://example.com/1234',
      'file:///etc/passwd',
      'javascript:alert(1)',
      '/relative/path.png',
      '//example.com/protocol-relative.png',
      '',
    ]
    for (const src of hostile) {
      const spec = specFrom([
        rootLine('root'),
        elementLine('root', 'Image', { src, alt: 'Nope' }),
      ])
      const view = render(<GenUIRenderer spec={spec} />)
      // No <img> reaches the DOM for a rejected source, and nothing throws.
      expect(view.container.querySelector('img')).toBeNull()
      expect(view.container.textContent).toContain(
        'This image URL is not allowed.',
      )
      view.unmount()
    }
  })

  it('swaps in a muted placeholder when the image fails to load', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine('root', 'Image', {
        src: 'https://example.com/missing.png',
        alt: 'Product shot',
      }),
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const img = view.container.querySelector('img')
    expect(img).toBeTruthy()
    fireEvent.error(img as HTMLElement)
    // Never a broken-image icon: the img is replaced by a muted box.
    expect(view.container.querySelector('img')).toBeNull()
    expect(screen.getByText('This image could not be loaded.')).toBeTruthy()
    expect(screen.getByText('Product shot')).toBeTruthy()
    view.unmount()
  })
})

describe('bounded presentation', function () {
  it('uses clamped dimensions and dynamic, allowlisted theme colors', function () {
    const spec = specFrom([
      rootLine('root'),
      elementLine(
        'root',
        'Box',
        {
          height: 9000,
          minHeight: 24,
          maxHeight: 400,
          minWidth: 180,
          flexBasis: 240,
          flexGrow: 99,
          fillTone: { $state: '/fill' },
        },
        ['title'],
      ),
      elementLine('title', 'Heading', {
        content: 'Label',
        level: '2',
        size: 'xl',
        align: 'center',
        tone: { $state: '/ink' },
        family: 'mono',
        weight: 'regular',
      }),
      '{"op":"add","path":"/state","value":{"fill":"accent","ink":"muted"}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const box = view.container.firstElementChild as HTMLElement
    expect(box.classList.contains('bg-primary-200')).toBe(true)
    expect(box.style.height).toBe('1200px')
    expect(box.style.minHeight).toBe('24px')
    expect(box.style.maxHeight).toBe('400px')
    expect(box.style.flexBasis).toBe('240px')
    expect(box.style.flexGrow).toBe('8')
    const heading = screen.getByRole('heading', { name: 'Label' })
    expect(heading.className).toContain('text-primary-600')
    expect(heading.className).toContain('text-center')
    expect(heading.className).toContain('font-mono')
    view.unmount()
  })
})
