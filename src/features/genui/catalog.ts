import { defineCatalog } from '@json-render/core'
import { schema } from '@json-render/react/schema'
import { z } from 'zod'

/**
 * The GenUI component catalog.
 *
 * This is the single source of truth for what the model may generate: every
 * component here is rendered by `registry.tsx`, and `catalog.prompt()` (used
 * by scripts/gen-genui-catalog.mjs to build the server-side system prompt)
 * describes exactly this vocabulary to the model. Never render anything that
 * is not in this catalog — the registry is the allowlist.
 */

const optionSchema = z.object({
  label: z.string(),
  value: z.string(),
})

const columnSchema = z.object({
  key: z.string(),
  label: z.string(),
})

// Recursive shape descriptor for the Svg component. Rendered through a strict
// tag/attribute allowlist in the registry — never raw markup.
export type SvgShape = {
  tag:
    | 'g'
    | 'rect'
    | 'circle'
    | 'ellipse'
    | 'line'
    | 'polyline'
    | 'polygon'
    | 'path'
    | 'text'
    | 'tspan'
  attrs?: Record<string, string | number> | null
  text?: string | null
  children?: Array<SvgShape> | null
}

const svgShapeSchema: z.ZodType<SvgShape> = z.lazy(() =>
  z.object({
    tag: z.enum([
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
    ]),
    attrs: z.record(z.string(), z.union([z.string(), z.number()])).nullable(),
    text: z.string().nullable(),
    children: z.array(svgShapeSchema).nullable(),
  }),
)

const seriesSchema = z.object({
  key: z.string(),
  label: z.string().nullable(),
  color: z.string().nullable(),
})

const gapSchema = z.number().nullable()
const paddingSchema = z.enum(['none', 'sm', 'md', 'lg']).nullable()
const alignSchema = z.enum(['start', 'center', 'end', 'stretch']).nullable()
const justifySchema = z.enum(['start', 'center', 'end', 'between']).nullable()
// 'full' spans the message column, 'auto' shrink-wraps to content, or a pixel
// width. The renderer clamps pixel values (width 120-1200, maxWidth 120-1400)
// so the schema stays permissive and validation never drops an element.
const widthSchema = z
  .union([z.enum(['full', 'auto']), z.number().int().min(1).max(100000)])
  .nullable()
const maxWidthSchema = z.number().int().min(1).max(100000).nullable()

export const genuiCatalog = defineCatalog(schema, {
  components: {
    // ----------------------------------------------------------------- layout
    Stack: {
      props: z.object({
        direction: z.enum(['vertical', 'horizontal']).nullable(),
        gap: gapSchema,
        align: alignSchema,
        justify: justifySchema,
        padding: paddingSchema,
        width: widthSchema,
        maxWidth: maxWidthSchema,
      }),
      slots: ['default'],
      description:
        'Flexible box that lays out children in a column (vertical, default) or row (horizontal). The main building block for any generated interface. padding adds inner space ("none" by default); width is "full" (default, spans the message column), "auto" (shrink to content) or a pixel value (clamped to 120-1200); maxWidth caps it.',
    },
    Row: {
      props: z.object({
        gap: gapSchema,
        align: alignSchema,
        justify: justifySchema,
        wrap: z.boolean().nullable(),
        padding: paddingSchema,
        width: widthSchema,
        maxWidth: maxWidthSchema,
      }),
      slots: ['default'],
      description:
        'Horizontal row of children with optional wrapping. Same width/maxWidth/padding controls as Stack.',
    },
    Grid: {
      props: z.object({
        columns: z.number().int().min(1).max(6),
        gap: gapSchema,
        padding: paddingSchema,
        width: widthSchema,
        maxWidth: maxWidthSchema,
      }),
      slots: ['default'],
      description:
        'Responsive grid with a fixed column count. Same width/maxWidth/padding controls as Stack.',
    },
    Card: {
      props: z.object({
        title: z.string().nullable(),
        description: z.string().nullable(),
        padding: paddingSchema,
        variant: z.enum(['default', 'subtle', 'plain']).nullable(),
        width: widthSchema,
        maxWidth: maxWidthSchema,
      }),
      slots: ['default'],
      description:
        'Surface container with an optional title and description. variant "plain" removes the border, background and default padding so content sits flush in the chat flow. padding defaults to "md" (or "none" for plain); width/maxWidth work like on Stack.',
    },
    Divider: {
      props: z.object({}),
      slots: [],
      description: 'A thin horizontal rule separating sections.',
    },
    Spacer: {
      props: z.object({
        size: z.number().nullable(),
      }),
      slots: [],
      description: 'Empty vertical space of the given pixel size.',
    },

    // ------------------------------------------------------------ typography
    Heading: {
      props: z.object({
        content: z.string(),
        level: z.enum(['1', '2', '3', '4']).nullable(),
      }),
      slots: [],
      description: 'Section heading. Level 1 is the largest.',
    },
    Text: {
      props: z.object({
        content: z.string(),
        muted: z.boolean().nullable(),
        size: z.enum(['sm', 'md', 'lg']).nullable(),
      }),
      slots: [],
      description: 'Body text paragraph. Supports Markdown inline formatting.',
    },
    Markdown: {
      props: z.object({
        content: z.string(),
      }),
      slots: [],
      description: 'A block of Markdown content (lists, tables, links, code).',
    },
    Badge: {
      props: z.object({
        label: z.string(),
        tone: z
          .enum(['neutral', 'info', 'success', 'warning', 'danger'])
          .nullable(),
      }),
      slots: [],
      description: 'Small status pill for labels and tags.',
    },
    Link: {
      props: z.object({
        href: z.string(),
        label: z.string(),
      }),
      events: ['click'],
      slots: [],
      description:
        'A link. href must be an absolute https:// or http:// URL. Use the click event to also trigger actions.',
    },

    // ---------------------------------------------------------------- inputs
    Button: {
      props: z.object({
        label: z.string(),
        variant: z
          .enum(['default', 'secondary', 'outline', 'ghost', 'destructive'])
          .nullable(),
        size: z.enum(['sm', 'default', 'lg']).nullable(),
        disabled: z.boolean().nullable(),
      }),
      events: ['press'],
      slots: [],
      description:
        'A clickable button. Bind the press event with the element "on" field to run actions.',
    },
    TextInput: {
      props: z.object({
        label: z.string().nullable(),
        value: z.string().nullable(),
        placeholder: z.string().nullable(),
        type: z.enum(['text', 'email', 'password', 'number', 'url']).nullable(),
      }),
      events: ['change'],
      slots: [],
      description:
        'Single-line text input. Bind value with {"$bindState": "/path"} for two-way binding.',
    },
    Textarea: {
      props: z.object({
        label: z.string().nullable(),
        value: z.string().nullable(),
        placeholder: z.string().nullable(),
        rows: z.number().int().min(2).max(12).nullable(),
      }),
      events: ['change'],
      slots: [],
      description: 'Multi-line text input with two-way value binding.',
    },
    Slider: {
      props: z.object({
        label: z.string().nullable(),
        value: z.number().nullable(),
        min: z.number(),
        max: z.number(),
        step: z.number().nullable(),
      }),
      events: ['change'],
      slots: [],
      description:
        'A slider for numeric ranges. Bind value with {"$bindState": "/path"} so moving it updates bound visualizations instantly.',
    },
    Select: {
      props: z.object({
        label: z.string().nullable(),
        value: z.string().nullable(),
        options: z.array(optionSchema),
        placeholder: z.string().nullable(),
      }),
      events: ['change'],
      slots: [],
      description: 'Dropdown single-choice picker with two-way value binding.',
    },
    Checkbox: {
      props: z.object({
        label: z.string(),
        checked: z.boolean().nullable(),
      }),
      events: ['change'],
      slots: [],
      description: 'A checkbox with a label and two-way checked binding.',
    },
    Switch: {
      props: z.object({
        label: z.string(),
        checked: z.boolean().nullable(),
      }),
      events: ['change'],
      slots: [],
      description: 'A toggle switch with a label and two-way checked binding.',
    },
    RadioGroup: {
      props: z.object({
        label: z.string().nullable(),
        value: z.string().nullable(),
        options: z.array(optionSchema),
      }),
      events: ['change'],
      slots: [],
      description: 'A group of radio buttons for choosing one option.',
    },

    // ---------------------------------------------------- data visualization
    Metric: {
      props: z.object({
        label: z.string(),
        value: z.union([z.string(), z.number()]),
        detail: z.string().nullable(),
        trend: z.enum(['up', 'down', 'flat']).nullable(),
      }),
      slots: [],
      description: 'A single prominent metric value with a label.',
    },
    ProgressBar: {
      props: z.object({
        label: z.string().nullable(),
        value: z.number(),
        min: z.number().nullable(),
        max: z.number().nullable(),
      }),
      slots: [],
      description:
        'A horizontal progress bar. Bind value to state for live updates.',
    },
    LineChart: {
      props: z.object({
        data: z.array(z.record(z.string(), z.unknown())),
        xKey: z.string(),
        series: z.array(seriesSchema),
        height: z.number().int().min(120).max(480).nullable(),
      }),
      slots: [],
      description:
        'A line chart. data is an array of row objects (or a {"$state": "/path"} reference to one); each series reads one numeric field per row.',
    },
    AreaChart: {
      props: z.object({
        data: z.array(z.record(z.string(), z.unknown())),
        xKey: z.string(),
        series: z.array(seriesSchema),
        height: z.number().int().min(120).max(480).nullable(),
      }),
      slots: [],
      description:
        'A filled area chart, like LineChart but with emphasis on magnitude.',
    },
    BarChart: {
      props: z.object({
        data: z.array(z.record(z.string(), z.unknown())),
        xKey: z.string(),
        series: z.array(seriesSchema),
        height: z.number().int().min(120).max(480).nullable(),
        layout: z.enum(['vertical', 'horizontal']).nullable(),
      }),
      slots: [],
      description: 'A bar chart for comparing categories.',
    },
    PieChart: {
      props: z.object({
        data: z.array(z.record(z.string(), z.unknown())),
        nameKey: z.string(),
        valueKey: z.string(),
        height: z.number().int().min(160).max(480).nullable(),
      }),
      slots: [],
      description: 'A donut/pie chart of proportional slices.',
    },
    Table: {
      props: z.object({
        columns: z.array(columnSchema),
        data: z.array(z.record(z.string(), z.unknown())),
        emptyMessage: z.string().nullable(),
      }),
      slots: [],
      description:
        'A data table. columns define key/label pairs; data is an array of row objects or a {"$state": "/path"} reference.',
    },

    // ---------------------------------------------------------------- graphics
    Svg: {
      props: z.object({
        viewBox: z.string(),
        title: z.string().nullable(),
        shapes: z.array(svgShapeSchema),
      }),
      slots: [],
      description:
        'A custom SVG diagram (flowchart, architecture sketch, geometric illustration). viewBox is "minX minY width height" (e.g. "0 0 400 200"). shapes is a tree of shape descriptors: {tag, attrs, text, children}. Allowed tags: g, rect, circle, ellipse, line, polyline, polygon, path, text, tspan. Use attrs for geometry and styling (x, y, width, height, cx, cy, r, d, points, fill, stroke, stroke-width, opacity, transform, font-size, text-anchor...). For fill/stroke prefer theme tokens like "var(--color-primary-900)", "var(--color-primary-200)", "var(--color-surface)" so the diagram follows dark mode and the active palette; literal hex colors also work but stay fixed. Text shapes without an explicit fill inherit the theme ink color. Put label text in the text field of text shapes. The renderer sanitizes everything to this allowlist.',
    },
  },

  actions: {
    send_message: {
      params: z.object({
        message: z.string(),
      }),
      description:
        'Send a follow-up chat message to the assistant on behalf of the user, e.g. when a generated UI button should ask for more details.',
    },
    open_link: {
      params: z.object({
        url: z.string(),
      }),
      description:
        'Open an external link in a new browser tab. Only http:// and https:// URLs are allowed.',
    },
    copy_text: {
      params: z.object({
        text: z.string(),
      }),
      description: 'Copy the given text to the clipboard.',
    },
  },
})

export type GenUICatalog = typeof genuiCatalog

/** Prompt rules appended to the generated catalog prompt for Kairos. */
export const genuiCustomRules = [
  'Use the UI only when it genuinely improves the answer: calculators, comparisons, charts, forms, timelines, dashboards. Plain prose is preferred for explanations.',
  'Keep generated interfaces small and focused: usually one Card or Stack at the root, rarely more than ~15 elements.',
  'Interleave prose and UI naturally: explain briefly in text, then emit the UI, then summarize results in text.',
  'When the user asks for something interactive (sliders, toggles, inputs), bind them with {"$bindState": "/path"} to spec state so controls update the UI locally without another request.',
  'Prefer Metric, ProgressBar, Table and the chart components for numbers; never render big raw JSON as text when a chart or table fits.',
  'Use realistic sample data in the spec state when the user did not provide data.',
  'Output each JSONL patch on its own line inside a single ```spec fence per response; output /root first, then /elements, then /state.',
  'Derive numbers with the registered $computed functions instead of hardcoding results: compoundSeries({principal, rate, years}) returns [{year, balance}] rows (rate is a percent), compoundFinal({principal, rate, years}) returns the final balance, sum/average/min/max({values}) reduce arrays, subtract({a, b}), clamp({value, min, max}), round({value, decimals}). Reference bound state inside args, e.g. {"$computed":"compoundSeries","args":{"principal":{"$state":"/principal"},"rate":{"$state":"/rate"},"years":{"$state":"/years"}}}, so charts and tables recompute locally when a control changes.',
  'Use the Svg component for diagrams, flowcharts, architecture sketches and custom illustrations: describe shapes declaratively (rect/circle/line/path/text/...) with attrs, never raw SVG markup or scripts.',
  'Control layout explicitly: use Card variant "plain" (or a Stack/Row with padding "none") when the UI should sit flush in the prose without a bordered box, and set width/maxWidth on the root container when it should not span the full message column — width "full" (default) spans it, "auto" shrink-wraps, or give a pixel width (clamped to 120-1200 by the renderer).',
]
