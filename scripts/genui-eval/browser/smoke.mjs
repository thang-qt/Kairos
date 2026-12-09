// A deliberately staged answer that users can edit before its model update.
const patch = (path, value) => JSON.stringify({ op: 'add', path, value })
const element = (type, props, children = []) => ({ type, props, children })
const open = '```spec'
const close = '```'
export const beforeText =
  'Drag the two controls. The projection uses your chosen rate.'
export const afterText =
  'At a higher multiplier the same principal grows faster.'
export const interactivePrefix = [
  beforeText,
  '',
  open,
  patch('/root', 'root'),
  patch(
    '/elements/root',
    element('Stack', {}, ['amount', 'multiplier', 'total']),
  ),
  patch(
    '/elements/amount',
    element('Slider', {
      label: 'Principal',
      value: { $bindState: '/principal' },
      min: 10,
      max: 100,
      step: 10,
    }),
  ),
  patch(
    '/elements/multiplier',
    element('Slider', {
      label: 'Multiplier',
      value: { $bindState: '/multiplier' },
      min: 1,
      max: 5,
      step: 1,
    }),
  ),
  patch(
    '/elements/total',
    element('Metric', {
      label: 'Projected total',
      value: {
        $computed: 'expr',
        args: {
          source: 'principal * multiplier',
          principal: { $state: '/principal' },
          multiplier: { $state: '/multiplier' },
        },
      },
    }),
  ),
  patch('/state/principal', 30),
  patch('/state/multiplier', 2),
  '',
].join('\n')
export const streamedState = [
  patch('/state/principal', 70),
  patch('/state/multiplier', 3),
  close,
  '',
  afterText,
].join('\n')
export const smokeText = interactivePrefix + streamedState

function lines(...entries) {
  return entries.join('\n') + '\n'
}

export const timingStages = {
  refused: lines(
    open,
    patch('/root', 'unsupported'),
    patch('/elements/unsupported', element('UnsupportedTimingProbe', {})),
    close,
  ),
  heading: lines(
    open,
    patch('/root', 'root'),
    patch('/elements/root', element('Stack', {}, ['title', 'metric', 'input'])),
    patch(
      '/elements/title',
      element('Heading', { content: 'Staged timing probe' }),
    ),
    patch(
      '/elements/metric',
      element('Metric', { label: 'Projection', value: 'Value unavailable' }),
    ),
    patch(
      '/elements/input',
      element('Button', { label: 'Not ready', disabled: true }),
    ),
  ),
  data: lines(
    patch(
      '/elements/metric',
      element('Metric', { label: 'Projection', value: 42 }),
    ),
  ),
  enabled: lines(
    patch(
      '/elements/input',
      element('Slider', {
        label: 'Input',
        min: 1,
        max: 10,
        value: { $bindState: '/input' },
      }),
    ),
    patch('/state/input', 4),
    close,
  ),
}

const compactFence = (text) => ['```genui', text, '```'].join('\n')
const monthlySavings =
  '<Interface>' +
  '<State name="goal" initial={"30000"}/><State name="years" initial={"4"}/>' +
  '<TextInput label="Savings goal" type="number" bind="goal"/>' +
  '<TextInput label="Years" type="number" bind="years"/>' +
  '<Metric label="Save each month" value={round(toNumber(goal) * (0.035 / 12) / ((1 + 0.035 / 12) ** (12 * toNumber(years)) - 1), 2)}/>' +
  '</Interface>'
const storageRadio =
  '<Interface>' +
  '<State name="amount" initial={25}/><State name="units" initial={"GB"}/>' +
  '<Slider label="Size" bind="amount" min={1} max={1000} step={1}/>' +
  '<RadioGroup label="Input unit" bind="units" options={[{"label":"GB (decimal)","value":"GB"},{"label":"GiB (binary)","value":"GiB"}]}/>' +
  '<Metric label="GB (decimal)" value={round(units === "GB" ? amount : amount * 2 ** 30 / 10 ** 9, 4)}/>' +
  '<Metric label="GiB (binary)" value={round(units === "GiB" ? amount : amount * 10 ** 9 / 2 ** 30, 4)}/>' +
  '</Interface>'

export const oracleRegressionCases = [
  {
    id: 'calc-savings-goal',
    text: compactFence(monthlySavings),
    name: 'savings numeric fields and equivalent monthly label',
  },
  {
    id: 'calc-savings-goal',
    text: compactFence(monthlySavings.replace(' / ((1 + ', ' * 1.05 / ((1 + ')),
    name: 'savings wrong calculation is not accepted',
    expectedFailures: [
      'initial: required end-of-month deposit',
      'after target edit: required end-of-month deposit',
      'after deadline edit: required end-of-month deposit',
    ],
  },
  {
    id: 'conv-data-sizes',
    text: compactFence(storageRadio),
    name: 'storage slider and radio units',
  },
  {
    id: 'conv-data-sizes',
    text: compactFence(
      storageRadio.replace('amount * 2 ** 30 / 10 ** 9', 'amount'),
    ),
    name: 'storage wrong reverse conversion is not accepted',
    expectedFailures: ['switching the unit updates GB'],
  },
]

// The first invalid fence contains independently recoverable literal material.
export const fallbackStages = {
  failed: [
    '```genui',
    '<Interface><Stack>',
    '<Text content="Recorded revenue"/>',
    '<Metric label="Rejected" value={notDeclared}/>',
    '</Stack></Interface>',
    '```',
    '```genui',
    '<Interface><Metric label="Rejected" value={notDeclared}/></Interface>',
    '```',
    '',
  ].join('\n'),
  committed: [
    '```genui',
    '<Interface><State name="amount" initial={2}/><Stack>',
    '<Slider label="Amount" bind="amount" min={1} max={5}/>',
    '<Metric label="Observed amount" value={amount}/>',
    '</Stack></Interface>',
    '```',
    '',
  ].join('\n'),
}
