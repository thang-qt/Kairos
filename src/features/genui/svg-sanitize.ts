import type { SvgShape } from './catalog'

/**
 * Sanitizer for model-generated SVG shape trees.
 *
 * Only allowlisted tags and attributes survive; event handlers, style/class,
 * href/src, external url() paints and executable content are dropped. The
 * result is rendered as plain React SVG elements, so text is escaped by React
 * and nothing is ever injected as markup.
 */

export const SVG_ALLOWED_TAGS = new Set([
  'g',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
  'text',
  'tspan',
])

// Presentation attributes that are safe to pass through. Anything else
// (on*, style, class, href, xlink:*, src, data-*) is dropped.
const SVG_ALLOWED_ATTRS = new Set([
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'width',
  'height',
  'd',
  'points',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'transform',
  'opacity',
  'id',
  'dx',
  'dy',
  'font-size',
  'font-family',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
])

export const SVG_MAX_SHAPES = 250
export const SVG_MAX_DEPTH = 12
export const SVG_MAX_TEXT_LENGTH = 500

const VIEWBOX_PATTERN =
  /^-?\d+(\.\d+)?[ ,]+-?\d+(\.\d+)?[ ,]+\d+(\.\d+)?[ ,]+\d+(\.\d+)?$/

/** Validate a viewBox string; returns it normalized or null. */
export function sanitizeViewBox(viewBox: unknown): string | null {
  if (typeof viewBox !== 'string') return null
  const trimmed = viewBox.trim()
  if (!VIEWBOX_PATTERN.test(trimmed)) return null
  const parts = trimmed.split(/[ ,]+/).map(Number)
  const width = parts[2] ?? 0
  const height = parts[3] ?? 0
  if (!(width > 0 && width <= 4000 && height > 0 && height <= 4000)) return null
  return trimmed
}

function sanitizePaint(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  // Only internal paint-server references are allowed, never external URLs.
  const urlMatch = trimmed.match(/^url\((.*)\)$/i)
  if (urlMatch) {
    const ref = urlMatch[1]?.trim().replace(/^['"]|['"]$/g, '') ?? ''
    if (!ref.startsWith('#') || ref.length <= 1) return null
    return `url(${ref})`
  }
  // No url() anywhere else (e.g. hidden in a var() fallback) — external paint
  // servers are never allowed.
  if (/url\s*\(/i.test(trimmed)) return null
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return null
  return trimmed
}

/** Sanitize one shape's attribute map. Returns a clean attr record. */
export function sanitizeSvgAttrs(
  attrs: Record<string, string | number> | null | undefined,
): Record<string, string | number> {
  const clean: Record<string, string | number> = {}
  if (!attrs || typeof attrs !== 'object') return clean
  for (const [rawKey, rawValue] of Object.entries(attrs)) {
    const key = rawKey.toLowerCase()
    if (key.startsWith('on')) continue
    if (key === 'style' || key === 'class') continue
    if (key === 'href' || key === 'xlink:href' || key === 'src') continue
    if (!SVG_ALLOWED_ATTRS.has(key)) continue
    if (typeof rawValue === 'number') {
      if (Number.isFinite(rawValue)) clean[key] = rawValue
      continue
    }
    if (typeof rawValue !== 'string') continue
    if (key === 'fill' || key === 'stroke') {
      const paint = sanitizePaint(rawValue)
      if (paint !== null) clean[key] = paint
      continue
    }
    if (/^(javascript|data|vbscript):/i.test(rawValue.trim())) continue
    clean[key] = rawValue.slice(0, 2000)
  }
  return clean
}

export type SanitizedSvgShape = {
  tag: string
  attrs: Record<string, string | number>
  text: string | null
  children: Array<SanitizedSvgShape>
}

/**
 * Sanitize a whole shape tree. Returns null when the tree is unusable
 * (too many shapes, too deep). Unknown tags are dropped with their subtree.
 */
export function sanitizeSvgShapes(
  shapes: Array<SvgShape> | null | undefined,
): Array<SanitizedSvgShape> | null {
  if (!Array.isArray(shapes)) return []
  let count = 0
  function walk(shape: SvgShape, depth: number): SanitizedSvgShape | null {
    if (depth > SVG_MAX_DEPTH) return null
    count += 1
    if (count > SVG_MAX_SHAPES) return null
    if (!shape || typeof shape !== 'object') return null
    if (!SVG_ALLOWED_TAGS.has(shape.tag)) return null
    const text =
      typeof shape.text === 'string'
        ? shape.text.slice(0, SVG_MAX_TEXT_LENGTH)
        : null
    const children: Array<SanitizedSvgShape> = []
    if (Array.isArray(shape.children)) {
      for (const child of shape.children) {
        const sanitized = walk(child, depth + 1)
        if (sanitized) children.push(sanitized)
      }
    }
    return {
      tag: shape.tag,
      attrs: sanitizeSvgAttrs(shape.attrs),
      text,
      children,
    }
  }
  const out: Array<SanitizedSvgShape> = []
  for (const shape of shapes) {
    const sanitized = walk(shape, 1)
    if (sanitized) out.push(sanitized)
    if (count > SVG_MAX_SHAPES) return null
  }
  return out
}
