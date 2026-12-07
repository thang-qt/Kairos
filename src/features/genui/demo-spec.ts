import type { Spec } from '@json-render/core'

/**
 * A representative spec exercising every catalog primitive, used by the
 * /genui-demo route to preview the GenUI aesthetic without needing a provider.
 */
export const demoSpec: Spec = {
  root: 'root',
  elements: {
    root: {
      type: 'Stack',
      props: { direction: 'vertical', gap: 16 },
      children: [
        'calcCard',
        'svgCard',
        'layoutBlock',
        'controlsCard',
        'vizCard',
        'contentCard',
      ],
    },

    // ---- SVG architecture diagram (sanitized shape tree)
    svgCard: {
      type: 'Card',
      props: {
        title: 'Architecture sketch (SVG)',
        description: 'Rendered from a declarative, sanitized shape tree.',
        padding: 'md',
      },
      children: ['diagram'],
    },
    diagram: {
      type: 'Svg',
      props: {
        viewBox: '0 0 560 190',
        title: 'Kairos request flow',
        shapes: [
          {
            tag: 'rect',
            attrs: {
              x: 8,
              y: 64,
              width: 120,
              height: 62,
              rx: 8,
              fill: 'var(--color-primary-100)',
              stroke: 'var(--color-primary-900)',
              'stroke-width': 1.5,
            },
            text: null,
            children: null,
          },
          {
            tag: 'text',
            attrs: { x: 68, y: 95, 'text-anchor': 'middle', 'font-size': 13 },
            text: 'Browser',
            children: null,
          },
          {
            tag: 'line',
            attrs: {
              x1: 128,
              y1: 95,
              x2: 208,
              y2: 95,
              stroke: 'var(--color-primary-700)',
              'stroke-width': 2,
            },
            text: null,
            children: null,
          },
          {
            tag: 'path',
            attrs: {
              d: 'M208 95 l-8 -4 v8 z',
              fill: 'var(--color-primary-700)',
            },
            text: null,
            children: null,
          },
          {
            tag: 'rect',
            attrs: {
              x: 214,
              y: 64,
              width: 130,
              height: 62,
              rx: 8,
              fill: 'var(--color-primary-100)',
              stroke: 'var(--color-primary-900)',
              'stroke-width': 1.5,
            },
            text: null,
            children: null,
          },
          {
            tag: 'text',
            attrs: { x: 279, y: 95, 'text-anchor': 'middle', 'font-size': 13 },
            text: 'kairosd (Go)',
            children: null,
          },
          {
            tag: 'line',
            attrs: {
              x1: 344,
              y1: 95,
              x2: 424,
              y2: 95,
              stroke: 'var(--color-primary-700)',
              'stroke-width': 2,
            },
            text: null,
            children: null,
          },
          {
            tag: 'path',
            attrs: {
              d: 'M424 95 l-8 -4 v8 z',
              fill: 'var(--color-primary-700)',
            },
            text: null,
            children: null,
          },
          {
            tag: 'rect',
            attrs: {
              x: 430,
              y: 64,
              width: 122,
              height: 62,
              rx: 8,
              fill: 'var(--color-primary-100)',
              stroke: 'var(--color-primary-900)',
              'stroke-width': 1.5,
            },
            text: null,
            children: null,
          },
          {
            tag: 'text',
            attrs: { x: 491, y: 95, 'text-anchor': 'middle', 'font-size': 13 },
            text: 'Provider API',
            children: null,
          },
          {
            tag: 'text',
            attrs: {
              x: 279,
              y: 160,
              'text-anchor': 'middle',
              'font-size': 11,
              fill: 'var(--color-primary-600)',
            },
            text: 'SSE event stream back',
            children: null,
          },
          {
            tag: 'line',
            attrs: {
              x1: 279,
              y1: 126,
              x2: 279,
              y2: 148,
              stroke: 'var(--color-primary-400)',
              'stroke-width': 1.5,
              'stroke-dasharray': '4 3',
            },
            text: null,
            children: null,
          },
        ],
      },
      children: [],
    },

    // ---- layout control: chrome-free plain card + explicit widths
    layoutBlock: {
      type: 'Stack',
      props: { direction: 'vertical', gap: 12, padding: 'none' },
      children: ['layoutNote', 'layoutRow'],
    },
    layoutNote: {
      type: 'Text',
      props: {
        content:
          'Chrome-free Stack (padding: "none") with a plain Card and explicit widths — no border, no background, no default padding.',
        muted: true,
        size: 'sm',
      },
      children: [],
    },
    layoutRow: {
      type: 'Row',
      props: { gap: 12, wrap: true, align: 'start' },
      children: ['plainCard', 'fixedCard', 'autoCard'],
    },
    plainCard: {
      type: 'Card',
      props: {
        variant: 'plain',
        title: 'Plain card',
        padding: 'none',
        width: 'auto',
      },
      children: ['plainText'],
    },
    plainText: {
      type: 'Text',
      props: { content: 'No border, no background, no padding.' },
      children: [],
    },
    fixedCard: {
      type: 'Card',
      props: { title: 'width: 320', padding: 'sm', width: 320 },
      children: ['fixedMetric'],
    },
    fixedMetric: {
      type: 'Metric',
      props: { label: 'Fixed width', value: '320 px' },
      children: [],
    },
    autoCard: {
      type: 'Card',
      props: {
        title: 'width: "auto"',
        variant: 'subtle',
        padding: 'sm',
        width: 'auto',
      },
      children: ['autoText'],
    },
    autoText: {
      type: 'Text',
      props: { content: 'Shrink-wraps to its content.' },
      children: [],
    },

    // ---- interactive calculator: sliders bound to state, chart/table via $computed
    calcCard: {
      type: 'Card',
      props: {
        title: 'Compound interest calculator',
        description: 'Move the sliders — results and the chart update locally.',
        padding: 'md',
      },
      children: ['metrics', 'sliders', 'chart', 'progress'],
    },
    metrics: {
      type: 'Row',
      props: { gap: 24, wrap: true },
      children: ['metricFinal', 'metricInterest', 'metricYears'],
    },
    metricFinal: {
      type: 'Metric',
      props: {
        label: 'Final balance',
        value: {
          $computed: 'compoundFinal',
          args: {
            principal: { $state: '/principal' },
            rate: { $state: '/rate' },
            years: { $state: '/years' },
          },
        },
        trend: 'up',
      },
      children: [],
    },
    metricInterest: {
      type: 'Metric',
      props: {
        label: 'Interest earned',
        value: {
          $computed: 'subtract',
          args: {
            a: {
              $computed: 'compoundFinal',
              args: {
                principal: { $state: '/principal' },
                rate: { $state: '/rate' },
                years: { $state: '/years' },
              },
            },
            b: { $state: '/principal' },
          },
        },
      },
      children: [],
    },
    metricYears: {
      type: 'Metric',
      props: { label: 'Years', value: { $state: '/years' } },
      children: [],
    },
    sliders: {
      type: 'Stack',
      props: { gap: 12 },
      children: ['sliderPrincipal', 'sliderRate', 'sliderYears'],
    },
    sliderPrincipal: {
      type: 'Slider',
      props: {
        label: 'Principal',
        value: { $bindState: '/principal' },
        min: 1000,
        max: 100000,
        step: 1000,
      },
      children: [],
    },
    sliderRate: {
      type: 'Slider',
      props: {
        label: 'Rate (%)',
        value: { $bindState: '/rate' },
        min: 0,
        max: 15,
        step: 0.5,
      },
      children: [],
    },
    sliderYears: {
      type: 'Slider',
      props: {
        label: 'Years',
        value: { $bindState: '/years' },
        min: 1,
        max: 40,
        step: 1,
      },
      children: [],
    },
    chart: {
      type: 'LineChart',
      props: {
        data: {
          $computed: 'compoundSeries',
          args: {
            principal: { $state: '/principal' },
            rate: { $state: '/rate' },
            years: { $state: '/years' },
          },
        },
        xKey: 'year',
        series: [{ key: 'balance', label: 'Balance', color: null }],
        height: 240,
      },
      children: [],
    },
    progress: {
      type: 'ProgressBar',
      props: {
        label: 'Progress through the term',
        value: { $state: '/years' },
        min: 1,
        max: 40,
      },
      children: [],
    },

    // ---- form controls
    controlsCard: {
      type: 'Card',
      props: { title: 'Form controls', padding: 'md' },
      children: ['formGrid'],
    },
    formGrid: {
      type: 'Grid',
      props: { columns: 2, gap: 16 },
      children: [
        'inputName',
        'selectPlan',
        'textareaNote',
        'toggles',
        'radioTier',
        'buttons',
      ],
    },
    inputName: {
      type: 'TextInput',
      props: {
        label: 'Name',
        value: { $bindState: '/name' },
        placeholder: 'Ada Lovelace',
        type: 'text',
      },
      children: [],
    },
    selectPlan: {
      type: 'Select',
      props: {
        label: 'Plan',
        value: { $bindState: '/plan' },
        options: [
          { label: 'Free', value: 'free' },
          { label: 'Pro', value: 'pro' },
          { label: 'Team', value: 'team' },
        ],
        placeholder: 'Choose a plan',
      },
      children: [],
    },
    textareaNote: {
      type: 'Textarea',
      props: {
        label: 'Notes',
        value: { $bindState: '/note' },
        placeholder: 'Anything else…',
        rows: 3,
      },
      children: [],
    },
    toggles: {
      type: 'Stack',
      props: { gap: 8 },
      children: ['switchNews', 'checkUpdates'],
    },
    switchNews: {
      type: 'Switch',
      props: { label: 'Newsletter', checked: { $bindState: '/newsletter' } },
      children: [],
    },
    checkUpdates: {
      type: 'Checkbox',
      props: { label: 'Auto-updates', checked: { $bindState: '/updates' } },
      children: [],
    },
    radioTier: {
      type: 'RadioGroup',
      props: {
        label: 'Tier',
        value: { $bindState: '/tier' },
        options: [
          { label: 'Starter', value: 'starter' },
          { label: 'Growth', value: 'growth' },
          { label: 'Scale', value: 'scale' },
        ],
      },
      children: [],
    },
    buttons: {
      type: 'Row',
      props: { gap: 8, wrap: true },
      children: [
        'btnDefault',
        'btnSecondary',
        'btnOutline',
        'btnGhost',
        'btnDanger',
        'btnAsk',
      ],
    },
    btnDefault: {
      type: 'Button',
      props: { label: 'Save', variant: 'default' },
      children: [],
    },
    btnSecondary: {
      type: 'Button',
      props: { label: 'Preview', variant: 'secondary' },
      children: [],
    },
    btnOutline: {
      type: 'Button',
      props: { label: 'Export', variant: 'outline' },
      children: [],
    },
    btnGhost: {
      type: 'Button',
      props: { label: 'Dismiss', variant: 'ghost' },
      children: [],
    },
    btnDanger: {
      type: 'Button',
      props: { label: 'Delete', variant: 'destructive' },
      children: [],
    },
    btnAsk: {
      type: 'Button',
      props: { label: 'Ask the assistant', variant: 'outline', size: 'sm' },
      on: {
        press: {
          action: 'send_message',
          params: { message: 'Explain this calculator in more detail.' },
          confirm: {
            title: 'Send follow-up?',
            message:
              'This sends "Explain this calculator in more detail." to the assistant.',
          },
        },
      },
      children: [],
    },

    // ---- charts with literal data
    vizCard: {
      type: 'Card',
      props: { title: 'Charts', padding: 'md' },
      children: ['vizGrid'],
    },
    vizGrid: {
      type: 'Grid',
      props: { columns: 2, gap: 16 },
      children: ['barChart', 'pieChart', 'areaChart', 'table'],
    },
    barChart: {
      type: 'BarChart',
      props: {
        data: [
          { q: 'Q1', revenue: 42, costs: 31 },
          { q: 'Q2', revenue: 58, costs: 36 },
          { q: 'Q3', revenue: 51, costs: 33 },
          { q: 'Q4', revenue: 74, costs: 40 },
        ],
        xKey: 'q',
        series: [
          { key: 'revenue', label: 'Revenue', color: null },
          { key: 'costs', label: 'Costs', color: null },
        ],
        height: 220,
      },
      children: [],
    },
    pieChart: {
      type: 'PieChart',
      props: {
        data: [
          { name: 'Search', value: 44 },
          { name: 'Direct', value: 23 },
          { name: 'Social', value: 18 },
          { name: 'Referral', value: 15 },
        ],
        nameKey: 'name',
        valueKey: 'value',
        height: 220,
      },
      children: [],
    },
    areaChart: {
      type: 'AreaChart',
      props: {
        data: [
          { month: 'Jan', users: 120 },
          { month: 'Feb', users: 180 },
          { month: 'Mar', users: 240 },
          { month: 'Apr', users: 310 },
          { month: 'May', users: 420 },
        ],
        xKey: 'month',
        series: [{ key: 'users', label: 'Users', color: null }],
        height: 220,
      },
      children: [],
    },
    table: {
      type: 'Table',
      props: {
        columns: [
          { key: 'plan', label: 'Plan' },
          { key: 'price', label: 'Price' },
          { key: 'seats', label: 'Seats' },
        ],
        data: [
          { plan: 'Free', price: '$0', seats: '1' },
          { plan: 'Pro', price: '$12', seats: '5' },
          { plan: 'Team', price: '$49', seats: 'Unlimited' },
        ],
        emptyMessage: 'No plans',
      },
      children: [],
    },

    // ---- typography, badges, links, markdown
    contentCard: {
      type: 'Card',
      props: { title: 'Typography & content', padding: 'md' },
      children: ['headings', 'badges', 'prose', 'divider', 'linkRow'],
    },
    headings: {
      type: 'Stack',
      props: { gap: 4 },
      children: ['h1', 'h2', 'h3', 'h4'],
    },
    h1: {
      type: 'Heading',
      props: { content: 'Heading level 1', level: '1' },
      children: [],
    },
    h2: {
      type: 'Heading',
      props: { content: 'Heading level 2', level: '2' },
      children: [],
    },
    h3: {
      type: 'Heading',
      props: { content: 'Heading level 3', level: '3' },
      children: [],
    },
    h4: {
      type: 'Heading',
      props: { content: 'Heading level 4', level: '4' },
      children: [],
    },
    badges: {
      type: 'Row',
      props: { gap: 8, wrap: true },
      children: ['b1', 'b2', 'b3', 'b4', 'b5'],
    },
    b1: {
      type: 'Badge',
      props: { label: 'Neutral', tone: 'neutral' },
      children: [],
    },
    b2: { type: 'Badge', props: { label: 'Info', tone: 'info' }, children: [] },
    b3: {
      type: 'Badge',
      props: { label: 'Success', tone: 'success' },
      children: [],
    },
    b4: {
      type: 'Badge',
      props: { label: 'Warning', tone: 'warning' },
      children: [],
    },
    b5: {
      type: 'Badge',
      props: { label: 'Danger', tone: 'danger' },
      children: [],
    },
    prose: {
      type: 'Stack',
      props: { gap: 8 },
      children: ['textNormal', 'textMuted', 'md'],
    },
    textNormal: {
      type: 'Text',
      props: { content: 'Regular body text in the chat’s voice.' },
      children: [],
    },
    textMuted: {
      type: 'Text',
      props: { content: 'Muted secondary text.', muted: true, size: 'sm' },
      children: [],
    },
    md: {
      type: 'Markdown',
      props: {
        content:
          'Markdown block with **bold**, a list:\n\n- one\n- two\n\nAnd a [link](https://json-render.dev).',
      },
      children: [],
    },
    divider: { type: 'Divider', props: {}, children: [] },
    linkRow: {
      type: 'Row',
      props: { gap: 16 },
      children: ['link1', 'spacer1'],
    },
    link1: {
      type: 'Link',
      props: { href: 'https://json-render.dev', label: 'json-render docs' },
      children: [],
    },
    spacer1: { type: 'Spacer', props: { size: 8 }, children: [] },
  },
  state: {
    principal: 10000,
    rate: 5,
    years: 10,
    name: '',
    note: '',
    plan: 'pro',
    newsletter: true,
    updates: false,
    tier: 'starter',
  },
}
