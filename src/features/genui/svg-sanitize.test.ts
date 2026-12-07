import { describe, expect, it } from 'vitest'
import {
  sanitizeSvgAttrs,
  sanitizeSvgShapes,
  sanitizeViewBox,
  SVG_MAX_SHAPES,
} from './svg-sanitize'
import type { SvgShape } from './catalog'

describe('sanitizeViewBox', function () {
  it('accepts valid viewBoxes', function () {
    expect(sanitizeViewBox('0 0 400 200')).toBe('0 0 400 200')
    expect(sanitizeViewBox('0 0 400.5 200')).toBe('0 0 400.5 200')
  })

  it('rejects malformed or oversized viewBoxes', function () {
    expect(sanitizeViewBox('0 0 0 200')).toBeNull()
    expect(sanitizeViewBox('0 0 400')).toBeNull()
    expect(sanitizeViewBox('0 0 999999 200')).toBeNull()
    expect(sanitizeViewBox('hello')).toBeNull()
    expect(sanitizeViewBox(42)).toBeNull()
  })
})

describe('sanitizeSvgAttrs', function () {
  it('keeps allowlisted presentation attributes', function () {
    const clean = sanitizeSvgAttrs({
      x: 10,
      y: '20',
      fill: '#333',
      'stroke-width': 2,
      d: 'M0 0 L10 10',
      'text-anchor': 'middle',
    })
    expect(clean).toEqual({
      x: 10,
      y: '20',
      fill: '#333',
      'stroke-width': 2,
      d: 'M0 0 L10 10',
      'text-anchor': 'middle',
    })
  })

  it('drops event handlers, style, class, href and data attributes', function () {
    const clean = sanitizeSvgAttrs({
      onload: 'alert(1)',
      onclick: 'x',
      style: 'fill:red',
      class: 'evil',
      href: 'https://evil.example',
      'xlink:href': '#x',
      src: 'https://evil.example/x.svg',
      'data-foo': 'bar',
      fill: 'blue',
    })
    expect(clean).toEqual({ fill: 'blue' })
  })

  it('allows only internal url(#id) paint references', function () {
    expect(sanitizeSvgAttrs({ fill: 'url(#grad)' }).fill).toBe('url(#grad)')
    expect(
      sanitizeSvgAttrs({ fill: 'url(https://evil.example/x)' }).fill,
    ).toBeUndefined()
    expect(sanitizeSvgAttrs({ fill: 'url(#)' }).fill).toBeUndefined()
    expect(
      sanitizeSvgAttrs({ fill: 'javascript:alert(1)' }).fill,
    ).toBeUndefined()
  })

  it('keeps theme-token var() paints so diagrams follow dark mode and palettes', function () {
    expect(sanitizeSvgAttrs({ fill: 'var(--color-primary-100)' }).fill).toBe(
      'var(--color-primary-100)',
    )
    expect(
      sanitizeSvgAttrs({ stroke: 'var(--color-primary-900)' }).stroke,
    ).toBe('var(--color-primary-900)')
    // var() must not smuggle in external paint-server references
    expect(
      sanitizeSvgAttrs({ fill: 'var(--x, url(https://evil.example))' }).fill,
    ).toBeUndefined()
    expect(sanitizeSvgAttrs({ fill: 'url(var(--x))' }).fill).toBeUndefined()
  })

  it('drops non-finite numbers', function () {
    expect(sanitizeSvgAttrs({ x: Number.NaN, y: 5 })).toEqual({ y: 5 })
  })
})

describe('sanitizeSvgShapes', function () {
  it('keeps allowed tags and drops dangerous ones with their subtrees', function () {
    const shapes: Array<SvgShape> = [
      { tag: 'rect', attrs: { x: 0, y: 0, width: 10, height: 10 } },
      { tag: 'script', attrs: {}, text: 'alert(1)' },
      { tag: 'g', attrs: null, children: [{ tag: 'circle', attrs: { r: 5 } }] },
      { tag: 'foreignObject', attrs: null, children: [{ tag: 'rect' }] },
    ] as Array<SvgShape>
    const clean = sanitizeSvgShapes(shapes)
    expect(clean).toHaveLength(2)
    expect(clean?.[0]?.tag).toBe('rect')
    expect(clean?.[1]?.tag).toBe('g')
    expect(clean?.[1]?.children[0]?.tag).toBe('circle')
  })

  it('caps shape count', function () {
    const shapes: Array<SvgShape> = Array.from(
      { length: SVG_MAX_SHAPES + 10 },
      () => ({ tag: 'rect', attrs: { width: 1, height: 1 } }),
    )
    expect(sanitizeSvgShapes(shapes)).toBeNull()
  })

  it('truncates long text', function () {
    const clean = sanitizeSvgShapes([
      { tag: 'text', attrs: null, text: 'x'.repeat(5000) },
    ])
    expect(clean?.[0]?.text?.length).toBe(500)
  })
})
