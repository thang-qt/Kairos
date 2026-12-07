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
        'Grid of up to `columns` columns that collapses to fewer columns as the message column narrows. Same width/maxWidth/padding controls as Stack.',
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
    Box: {
      props: z.object({
        padding: paddingSchema,
        radius: z.enum(['none', 'sm', 'md', 'lg', 'full']).nullable(),
        border: z.boolean().nullable(),
        surface: z.enum(['plain', 'subtle', 'surface', 'outline']).nullable(),
        width: widthSchema,
        maxWidth: maxWidthSchema,
        aspectRatio: z.number().min(0.1).max(10).nullable(),
        clipChildren: z.boolean().nullable(),
      }),
      slots: ['default'],
      description:
        'A bare styled container: the primitive to reach for when you need one explicit visual knob and no built-in structure. Give it padding, a radius, a border or a Card-like surface ("plain" none, "subtle"/"surface" tinted fills, "outline" border only), an aspectRatio (width/height, e.g. 1.5) for image or chart frames, and clipChildren to crop overflow. Use Stack/Row/Grid for flow layout and Card when you also need a title; Box is for pure styling.',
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

    // -------------------------------------------------------------- primitives
    Icon: {
      props: z.object({
        name: z.string(),
        label: z.string().nullable(),
        tone: z
          .enum(['neutral', 'info', 'success', 'warning', 'danger'])
          .nullable(),
        size: z.number().int().min(12).max(48).nullable(),
      }),
      slots: [],
      description:
        'A single familiar glyph from a fixed name allowlist: check, alert, info, arrow-right, clock, calendar, chart, code, database, globe, lock, mail, search, settings, sparkles, user, x, warning. Use it instead of emoji or ASCII bullets to label a Metric, mark a status in a Row, or lead into a section; any other name renders nothing. Add label when the icon carries meaning on its own, and tone ("neutral" default, "info", "success", "warning", "danger") to color it.',
    },
    Image: {
      props: z.object({
        src: z.string(),
        alt: z.string(),
        width: z.number().int().min(16).max(2000).nullable(),
        height: z.number().int().min(16).max(2000).nullable(),
        aspectRatio: z.number().min(0.1).max(10).nullable(),
        rounded: z.boolean().nullable(),
        fit: z.enum(['cover', 'contain']).nullable(),
      }),
      slots: [],
      description:
        'A real raster image loaded from an absolute https:// (or http://) URL, lazily and without a referrer. Use it for product shots, photos, avatars or diagrams hosted elsewhere; data:, blob:, file: and relative URLs are rejected and show a muted placeholder instead. alt is required (describe the image, or "" only when it is purely decorative); set width/height or aspectRatio (width/height) so the message does not jump while it loads.',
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
  'An answer may contain several independent interfaces. Wrap each one in its own ```spec fence, placed where it belongs in the prose. Every fence is self-contained: its own /root, /elements and /state, and patches never carry from one fence into another.',
  'Inside a fence, output each JSONL patch on its own line: /root first, then /elements, then /state.',
  'When the answer is interactive (sliders, toggles, inputs), bind them with {"$bindState": "/path"} and recompute everything that depends on them instead of duplicating values.',
  'Derive numbers with $computed instead of hardcoding results, so charts, tables and metrics recompute locally when a control moves. The general form is {"$computed":"expr","args":{"source":"<expression>", <name>: <value>}}: every arg except source becomes a variable, and any arg may be a {"$state":"/path"} reference. Expressions support + - * / % **, comparisons, && || !, ??, cond ? a : b, arrays, objects, a.b and a[i], and these functions: abs ceil floor round(x,d) trunc sign sqrt pow exp log log10 log2 sin cos tan asin acos atan atan2 hypot deg rad clamp lerp len sum average median min max map(arr,expr) filter(arr,expr) range(a,b,step) sort reverse slice join concat contains first last upper lower trim replace padStart padEnd formatNumber(v,d) toNumber if(c,a,b) coalesce, plus the constants pi and e. map and filter expose the current element and index as item and index. Expressions are interpreted in a sandbox with fixed budgets (no JS, no network, no unbounded loops), so never try to call methods or write statements. compoundSeries, compoundFinal, sum, average, min, max, subtract, clamp and round stay available for compound interest.',
  'Use Svg for diagrams, flowcharts, architecture sketches and custom illustrations: describe shapes declaratively (rect/circle/line/path/text/...) with attrs, never raw SVG markup or scripts. Coordinates live in the viewBox space, so compute geometry from the same expressions rather than guessing pixels.',
  'Prefer Metric, ProgressBar, Table and the chart components for numbers; never render raw JSON as text when a chart or table fits.',
  'Control layout explicitly: Stack/Row/Grid/Box with padding "none" sit flush in the prose; Card is for content that needs a surface or a title (variant "plain" keeps it chromeless). Set width/maxWidth on a root container to narrow it — "full" spans the message column, "auto" shrink-wraps, or give a pixel width (clamped to 120-1200 by the renderer).',
]
