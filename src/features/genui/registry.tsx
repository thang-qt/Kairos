import {
  createElement,
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import type { ExpressionDiagnosticCode } from './genui-expressions'
import { isGenUIExpressionFailure } from './genui-functions'
import { defineRegistry, useBoundProp } from '@json-render/react'
import {
  Area,
  AreaChart as RechartsAreaChart,
  Bar,
  BarChart as RechartsBarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart as RechartsLineChart,
  Pie,
  PieChart as RechartsPieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react'
import {
  AlertCircleIcon,
  AlertDiamondIcon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  Calendar01Icon,
  Cancel01Icon,
  ChartLineData01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  DatabaseIcon,
  GlobeIcon,
  InformationCircleIcon,
  LinkSquare02Icon,
  Mail01Icon,
  MinusSignIcon,
  Search01Icon,
  Settings01Icon,
  SourceCodeIcon,
  SparklesIcon,
  SquareLock01Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { genuiCatalog, type SvgShape } from './catalog'
import {
  sanitizeSvgShapes,
  sanitizeViewBox,
  type SanitizedSvgShape,
} from './svg-sanitize'
import { sanitizeExternalUrl, useGenUIActionBridge } from './genui-actions'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { RadioGroup } from '@/components/ui/radio-group'
import { Select } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Markdown } from '@/components/prompt-kit/markdown'
import { cn } from '@/lib/utils'

/**
 * Maps catalog component names to Kairos-styled React components.
 *
 * Security: only names present in `genuiCatalog` can ever be rendered — the
 * Renderer looks components up in this registry and falls back for anything
 * else. Props arrive as plain JSON data (never code); URLs are sanitized and
 * no component evaluates model-generated expressions beyond json-render's
 * declarative $state/$bindState resolution.
 */

// Resolve a theme token (e.g. --color-primary-600) to its current computed
// value so charts follow the active palette and dark mode.
function themeColor(token: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return 'currentColor'
  }
  const value = getComputedStyle(document.documentElement).getPropertyValue(
    token,
  )
  return value.trim() || 'currentColor'
}

const CHART_PALETTE = [
  '--color-primary-900',
  '--color-primary-600',
  '--color-primary-400',
  '--color-primary-700',
  '--color-primary-500',
  '--color-primary-300',
]

// Re-render when the theme changes: the dark/palette classes live on <html>,
// and "system" mode follows the OS via a media query. Chart colors are read
// from computed CSS custom properties, so they must be re-read on change.
function useThemeEpoch(): void {
  const [, setEpoch] = useState(0)
  useEffect(() => {
    const bump = () => setEpoch((epoch) => epoch + 1)
    const observer = new MutationObserver(bump)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    })
    if (typeof window.matchMedia === 'function') {
      const media = window.matchMedia('(prefers-color-scheme: dark)')
      media.addEventListener('change', bump)
      return () => {
        observer.disconnect()
        media.removeEventListener('change', bump)
      }
    }
    return () => observer.disconnect()
  }, [])
}

function useThemeColor(token: string): string {
  useThemeEpoch()
  return themeColor(token)
}

function useChartPalette(): Array<string> {
  useThemeEpoch()
  return CHART_PALETTE.map((token) => themeColor(token))
}

function paletteColor(palette: Array<string>, index: number): string {
  return palette[index % palette.length] ?? themeColor('--color-primary-600')
}

// Column counts a generated Grid collapses through as its own container
// narrows. Literal class strings so Tailwind emits the container queries.
const GRID_COLUMNS_CLASS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 @min-[20rem]:grid-cols-2',
  3: 'grid-cols-1 @min-[20rem]:grid-cols-2 @min-[38rem]:grid-cols-3',
  4: 'grid-cols-1 @min-[20rem]:grid-cols-2 @min-[38rem]:grid-cols-4',
  5: 'grid-cols-1 @min-[20rem]:grid-cols-2 @min-[38rem]:grid-cols-3 @min-[54rem]:grid-cols-5',
  6: 'grid-cols-1 @min-[20rem]:grid-cols-2 @min-[38rem]:grid-cols-3 @min-[54rem]:grid-cols-6',
}

function gridColumnCount(props: { columns: number }): number {
  return Math.max(1, Math.min(6, Math.floor(props.columns) || 1))
}

function gridColumnsClass(columns: number): string {
  return GRID_COLUMNS_CLASS[columns] ?? 'grid-cols-1'
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  return ''
}

const unavailableReason: Record<ExpressionDiagnosticCode, string> = {
  missing_state: 'A required input is missing.',
  invalid_syntax: 'The calculation formula could not be read.',
  unsupported_operation: 'The calculation uses an unsupported operation.',
  invalid_argument:
    'The calculation received a value of the wrong type or outside its domain.',
  budget_exceeded: 'The calculation exceeded its limits.',
}

function GenUIUnavailableValue({
  code,
  loading,
}: {
  code: ExpressionDiagnosticCode
  loading?: boolean
}) {
  // During a stream the missing inputs or a replacement formula can still arrive.
  if (loading) return null
  return (
    <span
      className="text-xs font-normal text-primary-600"
      data-genui-unavailable={code}
      title={unavailableReason[code]}
    >
      Value unavailable
    </span>
  )
}

function findExpressionFailure(
  value: unknown,
): ExpressionDiagnosticCode | null {
  const pending = [value]
  let budget = 20_000
  while (pending.length > 0 && budget-- > 0) {
    const node = pending.pop()
    if (isGenUIExpressionFailure(node)) return node.diagnostic.code
    if (node && typeof node === 'object') {
      for (const child of Object.values(node)) {
        if (pending.length >= 20_000) return 'budget_exceeded'
        pending.push(child)
      }
    }
  }
  return pending.length ? 'budget_exceeded' : null
}

function missingValueReason(value: unknown): ExpressionDiagnosticCode {
  if (isGenUIExpressionFailure(value)) return value.diagnostic.code
  return value === undefined ? 'missing_state' : 'invalid_argument'
}

const SVG_TEXT_TAGS = new Set(['text', 'tspan'])

// React expects camelCase SVG props; the spec/sanitizer use kebab-case.
const SVG_ATTR_CAMEL: Record<string, string> = {
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  'stroke-width': 'strokeWidth',
  'stroke-opacity': 'strokeOpacity',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'font-size': 'fontSize',
  'font-family': 'fontFamily',
  'font-weight': 'fontWeight',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'alignment-baseline': 'alignmentBaseline',
}

function toReactSvgAttrs(
  attrs: Record<string, string | number>,
): Record<string, string | number> {
  const out: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(attrs)) {
    out[SVG_ATTR_CAMEL[key] ?? key] = value
  }
  return out
}

function renderSanitizedShape(
  shape: SanitizedSvgShape,
  key: number,
): ReactNode {
  // Props arrive as plain data; the tag is allowlisted and attrs sanitized, so
  // createElement only ever builds safe SVG elements with escaped text.
  const children =
    shape.children.length > 0
      ? shape.children.map(function renderChild(child, childIndex) {
          return renderSanitizedShape(child, childIndex)
        })
      : undefined
  const content = shape.text ?? undefined
  return createSvgElement(
    shape.tag,
    { key, ...toReactSvgAttrs(shape.attrs) },
    content,
    children,
  )
}

function createSvgElement(
  tag: string,
  attrs: Record<string, unknown>,
  content: string | undefined,
  children: ReactNode,
): ReactNode {
  if (SVG_TEXT_TAGS.has(tag)) {
    return createElement(tag, attrs, content ?? children)
  }
  return createElement(tag, attrs, children)
}

function asRows(data: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(data)) return []
  return data.filter(
    (row): row is Record<string, unknown> =>
      typeof row === 'object' && row !== null && !Array.isArray(row),
  )
}

function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function gapStyle(gap: number | null | undefined): CSSProperties | undefined {
  const size = clampSize(gap, 0, 64)
  return size === null ? undefined : { gap: size }
}

// width: 'full' (default) spans the parent, 'auto' shrink-wraps to content, or
// a pixel value clamped to 120-1200. maxWidth caps any of them (120-1400).
function sizingStyle(
  width: 'full' | 'auto' | number | null | undefined,
  maxWidth: number | null | undefined,
): CSSProperties {
  const style: CSSProperties = {}
  if (typeof width === 'number' && Number.isFinite(width)) {
    style.width = Math.max(120, Math.min(1200, Math.round(width)))
  } else if (width === 'auto') {
    style.width = 'fit-content'
  } else {
    style.width = '100%'
  }
  if (typeof maxWidth === 'number' && Number.isFinite(maxWidth)) {
    style.maxWidth = Math.max(120, Math.min(1400, Math.round(maxWidth)))
  }
  return style
}

type LayoutSizing = {
  width?: 'full' | 'auto' | number | null
  maxWidth?: number | null
  minWidth?: number | null
  height?: number | null
  minHeight?: number | null
  maxHeight?: number | null
  flexBasis?: number | null
  flexGrow?: number | null
  flexShrink?: number | null
}

function layoutStyle(props: LayoutSizing): CSSProperties {
  const style = sizingStyle(props.width, props.maxWidth)
  const minWidth = clampSize(props.minWidth, 0, 1200)
  const height = clampSize(props.height, 0, 1200)
  const minHeight = clampSize(props.minHeight, 0, 1200)
  const maxHeight = clampSize(props.maxHeight, 0, 1200)
  const flexBasis = clampSize(props.flexBasis, 0, 1200)
  if (minWidth !== null) {
    style.minWidth = `min(100%, ${Math.min(minWidth, Number(style.maxWidth ?? 1200))}px)`
  }
  if (height !== null) style.height = height
  if (minHeight !== null) style.minHeight = minHeight
  if (maxHeight !== null) style.maxHeight = Math.max(minHeight ?? 0, maxHeight)
  if (flexBasis !== null) style.flexBasis = flexBasis
  if (typeof props.flexGrow === 'number' && Number.isFinite(props.flexGrow))
    style.flexGrow = Math.max(0, Math.min(8, props.flexGrow))
  if (typeof props.flexShrink === 'number' && Number.isFinite(props.flexShrink))
    style.flexShrink = Math.max(0, Math.min(8, props.flexShrink))
  return style
}

const layoutFillClass = {
  surface: 'bg-primary-50',
  subtle: 'bg-primary-100',
  accent: 'bg-primary-200',
} as const

const textToneClass = {
  neutral: 'text-primary-900',
  muted: 'text-primary-600',
  accent: 'text-primary-700',
  strong: 'text-primary-950',
} as const

const textAlignClass = {
  start: 'text-start',
  center: 'text-center',
  end: 'text-end',
} as const

const textSizeClass = {
  xs: 'text-xs',
  sm: 'text-sm',
  md: '',
  lg: 'text-base',
  xl: 'text-xl',
} as const

const paddingClass = {
  none: 'p-0',
  sm: 'p-2',
  md: 'p-4',
  lg: 'p-6',
} as const

const alignClass = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
} as const

const justifyClass = {
  start: 'justify-start',
  center: 'justify-center',
  end: 'justify-end',
  between: 'justify-between',
} as const

// Box radius scale: lg matches the Card chrome (rounded-xl) so a styled Box
// lines up with the built-in surfaces, md matches the input chrome.
const radiusClass = {
  none: 'rounded-none',
  sm: 'rounded-sm',
  md: 'rounded-lg',
  lg: 'rounded-xl',
  full: 'rounded-full',
} as const

// aspectRatio is width/height (1.5 means 3:2). Clamped so a bad value cannot
// collapse the element to zero height.
function aspectRatioStyle(
  ratio: number | null | undefined,
): CSSProperties | undefined {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return undefined
  return { aspectRatio: Math.max(0.1, Math.min(10, ratio)) }
}

function clampSize(
  value: number | null | undefined,
  min: number,
  max: number,
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(min, Math.min(max, Math.round(value)))
}

// The only glyphs generated UI can render. A name outside this map renders
// nothing, so a spec can never pull an arbitrary icon or markup into the page.
// A Map (not an object) so inherited keys such as "constructor" miss too.
const ICON_GLYPHS = new Map<string, IconSvgElement>([
  ['check', CheckmarkCircle02Icon],
  ['alert', AlertCircleIcon],
  ['warning', AlertDiamondIcon],
  ['info', InformationCircleIcon],
  ['arrow-right', ArrowRight01Icon],
  ['clock', Clock01Icon],
  ['calendar', Calendar01Icon],
  ['chart', ChartLineData01Icon],
  ['code', SourceCodeIcon],
  ['database', DatabaseIcon],
  ['globe', GlobeIcon],
  ['lock', SquareLock01Icon],
  ['mail', Mail01Icon],
  ['search', Search01Icon],
  ['settings', Settings01Icon],
  ['sparkles', SparklesIcon],
  ['user', UserIcon],
  ['x', Cancel01Icon],
])

// Tones are palette text colors only (the app is monochrome by design), with
// stronger ink for higher emphasis — the same scale Badge uses for its fills.
const iconToneClass = {
  neutral: 'text-primary-900',
  info: 'text-primary-600',
  success: 'text-primary-700',
  warning: 'text-primary-500',
  danger: 'text-primary-950',
} as const

function FieldLabel({
  label,
  id,
}: {
  label: string | null | undefined
  id?: string
}) {
  if (!label) return null
  return (
    <label htmlFor={id} className="text-sm font-medium text-primary-900">
      {label}
    </label>
  )
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean
  payload?: Array<{ name?: string; value?: number | string; color?: string }>
  label?: string | number
}) {
  const fallbackDot = useThemeColor('--color-primary-900')
  if (!active || !payload || payload.length === 0) return null
  return (
    <div className="rounded-lg border border-primary-200 bg-surface px-2.5 py-1.5 text-xs text-primary-900 shadow-lg">
      {label !== undefined && label !== '' && (
        <div className="font-medium tabular-nums">{asText(label)}</div>
      )}
      {payload.map((entry, index) => (
        <div key={index} className="flex items-center gap-1.5 tabular-nums">
          <span
            className="size-2 rounded-full"
            style={{ backgroundColor: entry.color ?? fallbackDot }}
          />
          <span className="text-primary-600">{asText(entry.name)}</span>
          <span className="font-medium">{asText(entry.value)}</span>
        </div>
      ))}
    </div>
  )
}

function ChartShell({
  height,
  children,
}: {
  height: number | null | undefined
  children: ReactNode
}) {
  return (
    <div
      className="w-full min-w-0"
      style={{ height: typeof height === 'number' ? height : 240 }}
    >
      <ResponsiveContainer width="100%" height="100%">
        {children as never}
      </ResponsiveContainer>
    </div>
  )
}

type ChartProps = {
  data: unknown
  xKey: string
  series: Array<{
    key: string
    label: string | null
    color: string | null
  }> | null
  height: number | null
}

// Allow declarative paint without letting a generated series fetch an SVG
// paint server or inject CSS. State may still switch between these colors.
function safeChartPaint(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return /^(?:#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})|var\(--color-primary-(?:50|100|200|300|400|500|600|700|800|900|950)\))$/i.test(
    value,
  )
    ? value
    : undefined
}

function baseChartProps(props: ChartProps) {
  const rows = asRows(props.data)
  const series = Array.isArray(props.series)
    ? props.series
        .filter((s) => s && typeof s.key === 'string')
        .slice(0, 12)
        .map((s) => ({
          key: s.key,
          label: s.label,
          color: safeChartPaint(s.color),
        }))
    : []
  return { rows, series }
}

function chartTickInterval(rowCount: number, targetTicks: number): number {
  // Recharts' default preserveEnd reads live font/label widths. The first
  // progressive render may measure a different set than a one-shot mount.
  // Use a bounded positional stride without changing the scale or data.
  return Math.max(0, Math.ceil(rowCount / targetTicks) - 1)
}

function useCartesianProps(xKey: string, rowCount: number) {
  const tickFill = useThemeColor('--color-primary-600')
  const gridStroke = useThemeColor('--color-primary-200')
  const cursorStroke = useThemeColor('--color-primary-300')
  return {
    tickFill,
    gridStroke,
    cursorStroke,
    xAxis: (
      <XAxis
        dataKey={xKey}
        interval={chartTickInterval(rowCount, 6)}
        tickLine={false}
        axisLine={false}
        fontSize={12}
        tick={{ fill: tickFill }}
        tickMargin={8}
      />
    ),
    yAxis: (
      <YAxis
        tickLine={false}
        axisLine={false}
        fontSize={12}
        width={48}
        interval={0}
        tick={{ fill: tickFill }}
        tickFormatter={(value: number) => String(value)}
      />
    ),
    grid: (
      <CartesianGrid
        vertical={false}
        strokeDasharray="3 3"
        stroke={gridStroke}
      />
    ),
    tooltip: (
      <Tooltip content={<ChartTooltip />} cursor={{ stroke: cursorStroke }} />
    ),
  }
}

/**
 * Pixel box for an Image: explicit width/height (clamped) plus an optional
 * aspect ratio. Shared by the image and its fallback so the message does not
 * jump when a source is rejected or fails.
 */
function imageFrameStyle(props: {
  width: number | null
  height: number | null
  aspectRatio: number | null
}): CSSProperties {
  const style: CSSProperties = {}
  const width = clampSize(props.width, 16, 2000)
  const height = clampSize(props.height, 16, 2000)
  if (width !== null) style.width = width
  if (height !== null) style.height = height
  return { ...style, ...aspectRatioStyle(props.aspectRatio) }
}

/**
 * Muted stand-in for an Image whose URL was rejected or failed to load. Never
 * an <img>: a rejected source must not reach the DOM at all.
 */
function ImageFallback({
  alt,
  message,
  style,
}: {
  alt: string
  message: string
  style: CSSProperties
}) {
  return (
    <div
      className="flex min-h-16 w-full min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-lg border border-dashed border-primary-300 bg-primary-100 px-3 py-4 text-center"
      style={style}
    >
      <span className="text-xs text-pretty text-primary-600">{message}</span>
      {alt && (
        <span className="line-clamp-2 text-xs text-pretty text-primary-600">
          {alt}
        </span>
      )}
    </div>
  )
}

export const { registry, handlers } = defineRegistry(genuiCatalog, {
  components: {
    // ------------------------------------------------------------------ layout
    Stack: ({ props, children }) => (
      <div
        className={cn(
          'flex min-w-0',
          props.direction === 'horizontal' ? 'flex-row' : 'flex-col',
          props.padding && paddingClass[props.padding],
          props.fillTone && layoutFillClass[props.fillTone],
          props.align && alignClass[props.align],
          props.justify && justifyClass[props.justify],
        )}
        style={{
          ...gapStyle(props.gap),
          ...layoutStyle(props),
        }}
      >
        {children}
      </div>
    ),
    Row: ({ props, children }) => (
      <div
        className={cn(
          'flex min-w-0 flex-row',
          props.wrap && 'flex-wrap',
          props.padding && paddingClass[props.padding],
          props.fillTone && layoutFillClass[props.fillTone],
          props.align && alignClass[props.align],
          props.justify && justifyClass[props.justify],
        )}
        style={{
          ...gapStyle(props.gap),
          ...layoutStyle(props),
        }}
      >
        {children}
      </div>
    ),
    Grid: ({ props, children }) => (
      // The column count is a maximum: generated UI is rendered inside the
      // message column, which narrows with the sidebar and on mobile, so the
      // grid collapses through container queries instead of viewport widths.
      <div
        className={cn(
          '@container min-w-0',
          props.padding && paddingClass[props.padding],
          props.fillTone && layoutFillClass[props.fillTone],
        )}
        style={layoutStyle(props)}
      >
        <div
          className={cn(
            'grid min-w-0',
            gridColumnsClass(gridColumnCount(props)),
            props.align && alignClass[props.align],
          )}
          style={gapStyle(props.gap)}
        >
          {children}
        </div>
      </div>
    ),
    Card: ({ props, children }) => {
      // The chat column sits on bg-surface, so cards use the primary scale for
      // contrast in both light and dark mode. variant "plain" drops all chrome
      // (border, background, default padding) so content sits flush in prose.
      const plain = (props.variant ?? 'default') === 'plain'
      const padding = props.padding ?? (plain ? 'none' : 'md')
      return (
        <div
          className={cn(
            'min-w-0',
            !plain &&
              cn(
                'rounded-xl border border-primary-200',
                props.variant === 'subtle' ? 'bg-primary-100' : 'bg-primary-50',
              ),
            props.fillTone && layoutFillClass[props.fillTone],
          )}
          style={layoutStyle(props)}
        >
          {(props.title || props.description) && (
            <div
              className={cn(
                'flex flex-col gap-0.5',
                padding !== 'none' && 'px-4 py-3',
                !plain && 'border-b border-primary-200',
              )}
            >
              {props.title && (
                <div className="text-sm font-medium text-balance text-primary-900">
                  {props.title}
                </div>
              )}
              {props.description && (
                <div className="text-pretty text-xs text-primary-600">
                  {props.description}
                </div>
              )}
            </div>
          )}
          <div className={cn(paddingClass[padding])}>{children}</div>
        </div>
      )
    },
    Box: ({ props, children }) => {
      // One div with explicit knobs, deliberately: composition over another
      // widget. Surfaces reuse Card's palette — "subtle"/"surface" are the same
      // tinted fills Card uses, "outline" is a border with no fill, "plain" (the
      // default) adds no chrome at all.
      const surface = props.surface ?? 'plain'
      const bordered =
        props.border === true ||
        surface === 'subtle' ||
        surface === 'surface' ||
        surface === 'outline'
      return (
        <div
          className={cn(
            'min-w-0',
            props.padding && paddingClass[props.padding],
            props.radius && radiusClass[props.radius],
            bordered && 'border border-primary-200',
            surface === 'subtle' && 'bg-primary-100',
            surface === 'surface' && 'bg-primary-50',
            props.fillTone && layoutFillClass[props.fillTone],
            props.clipChildren && 'overflow-hidden',
          )}
          style={{
            ...layoutStyle(props),
            ...aspectRatioStyle(props.aspectRatio),
            backgroundColor:
              typeof props.fill === 'string' &&
              /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(props.fill)
                ? props.fill
                : undefined,
          }}
        >
          {children}
        </div>
      )
    },
    Divider: () => <div className="h-px w-full bg-primary-200" />,
    Spacer: ({ props }) => (
      <div style={{ height: clampSize(props.size, 0, 240) ?? 8 }} />
    ),

    // -------------------------------------------------------------- typography
    Heading: ({ props }) => {
      const level = props.level ?? '2'
      const className = cn(
        'text-balance',
        props.weight === 'regular' ? 'font-normal' : 'font-medium',
        textToneClass[props.tone ?? 'neutral'],
        props.align && textAlignClass[props.align],
        props.family === 'mono' && 'font-mono tabular-nums',
        props.size
          ? textSizeClass[props.size]
          : {
              '1': 'text-xl',
              '2': 'text-lg',
              '3': 'text-base',
              '4': 'text-sm',
            }[level],
      )
      switch (level) {
        case '1':
          return <h1 className={className}>{props.content}</h1>
        case '3':
          return <h3 className={className}>{props.content}</h3>
        case '4':
          return <h4 className={className}>{props.content}</h4>
        default:
          return <h2 className={className}>{props.content}</h2>
      }
    },
    Text: ({ props }) => (
      // The catalog advertises inline Markdown (**bold**, links), so route the
      // content through the shared renderer rather than printing delimiters.
      // Remote images stay blocked: generated text must not start requests.
      <Markdown
        className={cn(
          'text-pretty',
          textToneClass[props.tone ?? (props.muted ? 'muted' : 'neutral')],
          props.align && textAlignClass[props.align],
          props.weight === 'medium' && 'font-medium',
          props.family === 'mono' && 'font-mono tabular-nums',
          props.size && textSizeClass[props.size],
        )}
        blockRemoteImages
      >
        {asText(props.content)}
      </Markdown>
    ),
    Markdown: ({ props }) => (
      <Markdown className="text-sm text-pretty text-primary-900">
        {asText(props.content)}
      </Markdown>
    ),
    Badge: ({ props }) => {
      const tone = props.tone ?? 'neutral'
      return (
        <span
          className={cn(
            'inline-flex w-fit items-center rounded-full px-2 py-0.5 text-xs font-medium',
            tone === 'neutral' && 'bg-primary-200 text-primary-900',
            tone === 'info' &&
              'bg-primary-100 text-primary-900 outline outline-primary-900/10',
            tone === 'success' && 'bg-primary-900 text-primary-50',
            tone === 'warning' && 'bg-primary-300 text-primary-950',
            tone === 'danger' && 'bg-primary-950 text-primary-50',
          )}
        >
          {asText(props.label)}
        </span>
      )
    },
    Link: ({ props, on }) => {
      const href = sanitizeExternalUrl(props.href)
      const click = on('click')
      if (!href) {
        return (
          <span className="text-sm text-primary-600">
            {asText(props.label)}
          </span>
        )
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-sm font-medium text-primary-900 underline decoration-primary-400 underline-offset-2 hover:decoration-primary-700"
          onClick={(event) => {
            if (click.shouldPreventDefault || click.bound) {
              event.preventDefault()
            }
            if (click.bound) click.emit()
          }}
        >
          {asText(props.label)}
          <HugeiconsIcon
            icon={LinkSquare02Icon}
            size={20}
            strokeWidth={1.5}
            className="size-3.5 text-primary-600"
          />
        </a>
      )
    },

    // ------------------------------------------------------------------ inputs
    Button: ({ props, emit }) => (
      <Button
        variant={props.variant ?? 'default'}
        size={props.size ?? 'default'}
        disabled={props.disabled ?? false}
        onClick={() => emit('press')}
      >
        {asText(props.label)}
      </Button>
    ),
    TextInput: ({ props, bindings, emit }) => {
      const id = useId()
      const [value, setValue] = useBoundProp<string>(
        props.value ?? undefined,
        bindings?.value,
      )
      return (
        <div className="flex w-full min-w-0 flex-col gap-1.5">
          <FieldLabel label={props.label} id={id} />
          <Input
            id={id}
            type={props.type ?? 'text'}
            placeholder={props.placeholder ?? ''}
            value={value ?? ''}
            onChange={(event) => {
              setValue(event.target.value)
              emit('change')
            }}
          />
        </div>
      )
    },
    Textarea: ({ props, bindings, emit }) => {
      const id = useId()
      const [value, setValue] = useBoundProp<string>(
        props.value ?? undefined,
        bindings?.value,
      )
      return (
        <div className="flex w-full min-w-0 flex-col gap-1.5">
          <FieldLabel label={props.label} id={id} />
          <textarea
            id={id}
            rows={props.rows ?? 3}
            placeholder={props.placeholder ?? ''}
            value={value ?? ''}
            onChange={(event) => {
              setValue(event.target.value)
              emit('change')
            }}
            className="w-full min-w-0 resize-y rounded-lg border border-primary-200 bg-surface px-3 py-2 text-base text-primary-900 outline-none transition-shadow placeholder:text-primary-600/70 focus-visible:border-primary-400 focus-visible:ring-[3px] focus-visible:ring-primary-500/24 sm:text-sm"
          />
        </div>
      )
    },
    Slider: ({ props, bindings, emit }) => {
      const id = useId()
      const [value, setValue] = useBoundProp<number>(
        props.value ?? undefined,
        bindings?.value,
      )
      const min = typeof props.min === 'number' ? props.min : 0
      const max = typeof props.max === 'number' ? props.max : 100
      const current = typeof value === 'number' ? value : min
      return (
        <div className="flex w-full min-w-0 flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <FieldLabel label={props.label} id={id} />
            <span className="text-sm tabular-nums text-primary-900">
              {current}
            </span>
          </div>
          <Slider
            id={id}
            aria-label={props.label ?? 'slider'}
            value={current}
            min={min}
            max={max}
            step={props.step ?? 1}
            onValueChange={(next) => {
              if (Number.isFinite(next)) {
                setValue(next)
                emit('change')
              }
            }}
          />
        </div>
      )
    },
    Select: ({ props, bindings, emit }) => {
      const id = useId()
      const [value, setValue] = useBoundProp<string>(
        props.value ?? undefined,
        bindings?.value,
      )
      const options = (props.options ?? []).map((option) => ({
        value: String(option.value),
        label: asText(option.label) || String(option.value),
      }))
      const current = value ?? options[0]?.value ?? ''
      return (
        <div className="flex w-full min-w-0 flex-col gap-1.5">
          <FieldLabel label={props.label} id={id} />
          <Select
            id={id}
            label={props.label ?? props.placeholder ?? 'Select'}
            value={current}
            options={options}
            onValueChange={(next) => {
              setValue(next)
              emit('change')
            }}
          />
        </div>
      )
    },
    Checkbox: ({ props, bindings, emit }) => {
      const id = useId()
      const [checked, setChecked] = useBoundProp<boolean>(
        props.checked ?? undefined,
        bindings?.checked,
      )
      return (
        <label
          htmlFor={id}
          className="flex w-fit cursor-pointer items-center gap-2 text-sm text-primary-900"
        >
          <Checkbox
            id={id}
            checked={Boolean(checked)}
            onCheckedChange={(next) => {
              setChecked(next)
              emit('change')
            }}
          />
          {asText(props.label)}
        </label>
      )
    },
    Switch: ({ props, bindings, emit }) => {
      const id = useId()
      const [checked, setChecked] = useBoundProp<boolean>(
        props.checked ?? undefined,
        bindings?.checked,
      )
      return (
        <div className="flex w-fit items-center gap-2">
          <Switch
            id={id}
            checked={Boolean(checked)}
            onCheckedChange={(next) => {
              setChecked(Boolean(next))
              emit('change')
            }}
          />
          {props.label && (
            <label
              htmlFor={id}
              className="cursor-pointer text-sm text-primary-900"
            >
              {asText(props.label)}
            </label>
          )}
        </div>
      )
    },
    RadioGroup: ({ props, bindings, emit }) => {
      const [value, setValue] = useBoundProp<string>(
        props.value ?? undefined,
        bindings?.value,
      )
      const current = value ?? ''
      const options = (props.options ?? []).map((option) => ({
        value: String(option.value),
        label: asText(option.label) || String(option.value),
      }))
      return (
        <div className="flex w-full min-w-0 flex-col gap-1.5">
          <FieldLabel label={props.label} />
          <RadioGroup
            value={current}
            options={options}
            onValueChange={(next) => {
              setValue(next)
              emit('change')
            }}
          />
        </div>
      )
    },

    // -------------------------------------------------------- data display
    Metric: ({ props, loading }) => {
      const TrendIcon =
        props.trend === 'up'
          ? ArrowUp01Icon
          : props.trend === 'down'
            ? ArrowDown01Icon
            : props.trend === 'flat'
              ? MinusSignIcon
              : null
      const label = asText(props.label)
      const validValue =
        (typeof props.value === 'string' && props.value.trim() !== '') ||
        (typeof props.value === 'number' && Number.isFinite(props.value))
      const value = validValue ? asText(props.value) : ''
      const issue = validValue ? null : missingValueReason(props.value)
      return (
        <div
          className="flex min-w-0 flex-col gap-0.5"
          data-genui-metric={label}
        >
          <span className="text-xs font-medium text-primary-600">{label}</span>
          <span
            className="flex items-center gap-1.5 text-2xl font-medium tabular-nums text-primary-900"
            data-genui-metric-value
          >
            {issue ? (
              <GenUIUnavailableValue code={issue} loading={loading} />
            ) : (
              value
            )}
            {!issue && TrendIcon && (
              <HugeiconsIcon
                icon={TrendIcon}
                size={20}
                strokeWidth={1.5}
                className="size-4 text-primary-600"
              />
            )}
          </span>
          {props.detail && (
            <span className="text-xs text-pretty text-primary-600">
              {asText(props.detail)}
            </span>
          )}
        </div>
      )
    },
    ProgressBar: ({ props, loading }) => {
      if (typeof props.value !== 'number' || !Number.isFinite(props.value)) {
        return (
          <GenUIUnavailableValue
            code={missingValueReason(props.value)}
            loading={loading}
          />
        )
      }
      const min = typeof props.min === 'number' ? props.min : 0
      const max = typeof props.max === 'number' ? props.max : 100
      const range = max - min
      const pct =
        range > 0
          ? Math.max(
              0,
              Math.min(100, ((asNumber(props.value) - min) / range) * 100),
            )
          : 0
      return (
        <div className="flex w-full min-w-0 flex-col gap-1.5">
          {props.label && (
            <span className="text-xs font-medium text-primary-600">
              {asText(props.label)}
            </span>
          )}
          <div
            role="progressbar"
            aria-valuenow={asNumber(props.value)}
            aria-valuemin={min}
            aria-valuemax={max}
            className="h-2 w-full overflow-hidden rounded-full bg-primary-200"
          >
            <div
              className="h-full rounded-full bg-primary-900 transition-[width] duration-150"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )
    },
    LineChart: ({ props }) => {
      const { rows, series } = baseChartProps(props)
      const axis = useCartesianProps(props.xKey, rows.length)
      const palette = useChartPalette()
      return (
        <ChartShell height={props.height}>
          <RechartsLineChart
            data={rows}
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          >
            {axis.grid}
            {axis.xAxis}
            {axis.yAxis}
            {axis.tooltip}
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
            {series.map((s, index) => (
              <Line
                key={s.key}
                type="monotone"
                dataKey={s.key}
                name={s.label ?? s.key}
                stroke={s.color ?? paletteColor(palette, index)}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 3 }}
              />
            ))}
          </RechartsLineChart>
        </ChartShell>
      )
    },
    AreaChart: ({ props }) => {
      const { rows, series } = baseChartProps(props)
      const axis = useCartesianProps(props.xKey, rows.length)
      const palette = useChartPalette()
      return (
        <ChartShell height={props.height}>
          <RechartsAreaChart
            data={rows}
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          >
            {axis.grid}
            {axis.xAxis}
            {axis.yAxis}
            {axis.tooltip}
            {series.map((s, index) => (
              <Area
                key={s.key}
                type="monotone"
                dataKey={s.key}
                name={s.label ?? s.key}
                stroke={s.color ?? paletteColor(palette, index)}
                fill={s.color ?? paletteColor(palette, index)}
                fillOpacity={0.15}
                strokeWidth={2}
              />
            ))}
          </RechartsAreaChart>
        </ChartShell>
      )
    },
    BarChart: ({ props }) => {
      const { rows, series } = baseChartProps(props)
      const axis = useCartesianProps(props.xKey, rows.length)
      const palette = useChartPalette()
      const horizontal = props.layout === 'horizontal'
      return (
        <ChartShell height={props.height}>
          <RechartsBarChart
            data={rows}
            layout={horizontal ? 'vertical' : 'horizontal'}
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          >
            {axis.grid}
            {/* Recharts 2 needs direct axis children with React 19. */}
            {horizontal ? (
              <XAxis
                type="number"
                interval={0}
                tickLine={false}
                axisLine={false}
                fontSize={12}
                tick={{ fill: axis.tickFill }}
              />
            ) : (
              axis.xAxis
            )}
            {horizontal ? (
              <YAxis
                type="category"
                interval={chartTickInterval(rows.length, 8)}
                dataKey={props.xKey}
                tickLine={false}
                axisLine={false}
                fontSize={12}
                width={64}
                tick={{ fill: axis.tickFill }}
              />
            ) : (
              axis.yAxis
            )}
            {axis.tooltip}
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
            {series.map((s, index) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.label ?? s.key}
                fill={s.color ?? paletteColor(palette, index)}
                radius={[4, 4, 0, 0]}
              />
            ))}
          </RechartsBarChart>
        </ChartShell>
      )
    },
    PieChart: ({ props }) => {
      const rows = asRows(props.data)
      const palette = useChartPalette()
      return (
        <ChartShell height={props.height}>
          <RechartsPieChart margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
            <Tooltip content={<ChartTooltip />} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Pie
              data={rows}
              dataKey={props.valueKey}
              nameKey={props.nameKey}
              innerRadius="45%"
              outerRadius="75%"
              paddingAngle={2}
              strokeWidth={0}
            >
              {rows.map((_, index) => (
                <Cell key={index} fill={paletteColor(palette, index)} />
              ))}
            </Pie>
          </RechartsPieChart>
        </ChartShell>
      )
    },
    Table: ({ props }) => {
      const rows = asRows(props.data)
      const columns = (props.columns ?? []).filter(
        (c) => typeof c.key === 'string',
      )
      if (rows.length === 0) {
        return (
          <div className="py-4 text-center text-sm text-primary-600">
            {props.emptyMessage ?? 'No data'}
          </div>
        )
      }
      return (
        <div className="w-full min-w-0 overflow-x-auto rounded-lg border border-primary-200">
          <table className="w-full min-w-full text-sm">
            <thead>
              <tr className="border-b border-primary-200 bg-primary-100 text-left">
                {columns.map((column) => (
                  <th
                    key={column.key}
                    className="whitespace-nowrap px-3 py-2 font-medium text-primary-900"
                  >
                    {asText(column.label) || column.key}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr
                  key={rowIndex}
                  className="border-b border-primary-100 last:border-b-0"
                >
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className="max-w-64 truncate px-3 py-2 tabular-nums text-primary-900"
                      title={asText(row[column.key])}
                    >
                      {asText(row[column.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    },
    Svg: ({ props }) => {
      const viewBox = sanitizeViewBox(props.viewBox)
      const shapes = sanitizeSvgShapes(props.shapes as Array<SvgShape> | null)
      if (!viewBox || !shapes) {
        return (
          <div className="rounded-lg border border-dashed border-primary-300 px-3 py-2 text-xs text-primary-600">
            This diagram could not be rendered.
          </div>
        )
      }
      return (
        <svg
          viewBox={viewBox}
          role="img"
          aria-label={props.title ?? 'diagram'}
          className="h-auto w-full min-w-0"
          // Default paint so text/shapes stay readable in dark mode and every
          // palette; shapes with their own fill/stroke override this.
          fill="var(--color-primary-900)"
        >
          {props.title && <title>{props.title}</title>}
          {shapes.map(function renderShape(shape, index) {
            return renderSanitizedShape(shape, index)
          })}
        </svg>
      )
    },

    // -------------------------------------------------------------- primitives
    Icon: ({ props }) => {
      const glyph = ICON_GLYPHS.get(asText(props.name))
      // Unknown names render nothing: the allowlist is the contract.
      if (!glyph) return null
      const size = clampSize(props.size, 12, 48) ?? 20
      const label = asText(props.label).trim()
      return (
        <HugeiconsIcon
          icon={glyph}
          size={size}
          strokeWidth={1.5}
          role={label ? 'img' : undefined}
          aria-label={label || undefined}
          aria-hidden={label ? undefined : true}
          className={cn('shrink-0', iconToneClass[props.tone ?? 'neutral'])}
        />
      )
    },
    Image: ({ props }) => {
      // Generated UI must not be able to point the browser at data:, blob:,
      // file: or a relative source, so every URL goes through the same http(s)
      // sanitizer the Link component uses.
      const src = sanitizeExternalUrl(props.src)
      const alt = asText(props.alt)
      const frame = imageFrameStyle(props)
      // Track the failed source instead of a boolean so a later patch with a
      // new src retries the image, without an effect.
      const [failedSrc, setFailedSrc] = useState<string | null>(null)
      if (!src) {
        return (
          <ImageFallback
            alt={alt}
            message="This image URL is not allowed."
            style={frame}
          />
        )
      }
      if (failedSrc === src) {
        return (
          <ImageFallback
            alt={alt}
            message="This image could not be loaded."
            style={frame}
          />
        )
      }
      return (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailedSrc(src)}
          className={cn(
            'block min-w-0 max-w-full border-0',
            props.rounded && 'rounded-lg',
          )}
          style={{ ...frame, objectFit: props.fit ?? 'cover' }}
        />
      )
    },
  },

  actions: {
    send_message: async (params) => {
      const message =
        typeof params?.message === 'string' ? params.message.trim() : ''
      if (!message) return
      useGenUIActionBridge.getState().sendFollowUp?.(message)
    },
    open_link: async (params) => {
      const url = sanitizeExternalUrl(params?.url)
      if (!url) return
      window.open(url, '_blank', 'noopener,noreferrer')
    },
    copy_text: async (params) => {
      const text = typeof params?.text === 'string' ? params.text : ''
      if (!text) return
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        // Clipboard may be unavailable (permissions, insecure context).
      }
    },
  },
})

// The runtime resolves $computed props before calling the registered renderer.
// Keep the existing registry object (and its slot metadata), but stop
// diagnostic sentinels from reaching third-party charts, DOM props, or JSX text.
for (const [name, Component] of Object.entries(registry)) {
  registry[name] = function GuardedGenUIComponent(input) {
    const props = input.element.props
    // Metric can preserve its label and show the fallback inline.
    const code = findExpressionFailure(
      name === 'Metric' ? { ...props, value: undefined } : props,
    )
    // A temporary failure in a container prop must not unmount its children;
    // omit only failed props and leave the layout component in place.
    if (
      name === 'Stack' ||
      name === 'Row' ||
      name === 'Grid' ||
      name === 'Card' ||
      name === 'Box'
    ) {
      const element = code
        ? {
            ...input.element,
            props: Object.fromEntries(
              Object.entries(props).filter(
                ([, value]) => !findExpressionFailure(value),
              ),
            ),
          }
        : input.element
      return (
        <>
          <Component {...input} element={element} />
          {code && (
            <GenUIUnavailableValue code={code} loading={input.loading} />
          )}
        </>
      )
    }
    if (code)
      return <GenUIUnavailableValue code={code} loading={input.loading} />
    return <Component {...input} />
  }
}

/** Rendered for element types that are not in the catalog (graceful fallback). */
export function GenUIFallback({ element }: { element?: { type?: string } }) {
  return (
    <div className="rounded-lg border border-dashed border-primary-300 px-3 py-2 text-xs text-primary-600">
      Unsupported component: {asText(element?.type) || 'unknown'}
    </div>
  )
}
