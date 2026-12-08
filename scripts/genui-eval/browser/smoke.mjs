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
