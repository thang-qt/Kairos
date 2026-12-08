// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileSpecStream, type Spec } from '@json-render/core'
import { GenUIRenderer } from './genui-renderer'
import { useGenUIActionBridge } from './genui-actions'

// recharts' ResponsiveContainer needs ResizeObserver, which jsdom lacks.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
;(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub

function specFrom(lines: Array<string>): Spec {
  return compileSpecStream(lines.join('\n')) as unknown as Spec
}

const baseLines = [
  '{"op":"add","path":"/root","value":"root"}',
  '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"title":"Calculator"},"children":["heading","body"]}}',
  '{"op":"add","path":"/elements/heading","value":{"type":"Heading","props":{"content":"Compound interest","level":"2"},"children":[]}}',
  '{"op":"add","path":"/elements/body","value":{"type":"Text","props":{"content":"Move the slider."},"children":[]}}',
]

describe('GenUIRenderer', function () {
  afterEach(function () {
    useGenUIActionBridge.getState().setSendFollowUp(null)
    vi.restoreAllMocks()
  })

  it('renders a spec with catalog components', function () {
    const view = render(<GenUIRenderer spec={specFrom(baseLines)} />)
    expect(screen.getByText('Calculator')).toBeTruthy()
    expect(screen.getByText('Compound interest')).toBeTruthy()
    expect(screen.getByText('Move the slider.')).toBeTruthy()
    view.unmount()
  })

  it('falls back for unknown component types', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"EvilWidget","props":{},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    expect(screen.getByText(/Unsupported component: EvilWidget/)).toBeTruthy()
    view.unmount()
  })

  it('updates bound state locally when a slider moves, without any new spec', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["slider","metric"]}}',
      '{"op":"add","path":"/elements/slider","value":{"type":"Slider","props":{"label":"Amount","value":{"$bindState":"/amount"},"min":0,"max":10000,"step":100},"children":[]}}',
      '{"op":"add","path":"/elements/metric","value":{"type":"Metric","props":{"label":"Total","value":{"$state":"/amount"}},"children":[]}}',
      '{"op":"add","path":"/state/amount","value":1000}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    // The metric shows the initial state value.
    expect(screen.getAllByText('1000').length).toBeGreaterThan(0)
    const slider = screen.getByRole('slider')
    fireEvent.change(slider, { target: { value: '5000' } })
    // Metric and slider readout both follow the new state, no new spec needed.
    expect(screen.getAllByText('5000').length).toBeGreaterThan(0)
    expect(screen.queryByText('1000')).toBeNull()
    view.unmount()
  })

  it('reconciles streamed state without resetting an edited control or remounting it', function () {
    const base = [
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["slider","extra"]}}',
      '{"op":"add","path":"/elements/slider","value":{"type":"Slider","props":{"label":"Amount","value":{"$bindState":"/amount"},"min":0,"max":10,"step":1},"children":[]}}',
      '{"op":"add","path":"/elements/extra","value":{"type":"Text","props":{"content":{"$state":"/detail"}},"children":[]}}',
      '{"op":"add","path":"/state","value":{"amount":1,"detail":"Before"}}',
    ]
    const view = render(
      <GenUIRenderer spec={specFrom(base)} revision={1} loading />,
    )
    const slider = screen.getByRole('slider') as HTMLInputElement
    fireEvent.change(slider, { target: { value: '7' } })
    view.rerender(
      <GenUIRenderer
        spec={specFrom([
          ...base,
          '{"op":"replace","path":"/state","value":{"amount":3,"detail":"After"}}',
        ])}
        revision={2}
      />,
    )
    expect(screen.getByRole('slider')).toBe(slider)
    expect(slider.value).toBe('7')
    expect(screen.getByText('After')).toBeTruthy()
    view.unmount()
  })

  it('runs send_message actions from generated buttons', function () {
    const sendFollowUp = vi.fn()
    useGenUIActionBridge.getState().setSendFollowUp(sendFollowUp)
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Button","props":{"label":"Ask for more"},"on":{"press":{"action":"send_message","params":{"message":"tell me more"}}},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask for more' }))
    expect(sendFollowUp).toHaveBeenCalledWith('tell me more')
    view.unmount()
  })

  it('refuses to render javascript: links', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Link","props":{"href":"javascript:alert(1)","label":"click me"},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('click me')).toBeTruthy()
    view.unmount()
  })

  it('renders http links with sanitized href', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Link","props":{"href":"https://example.com/docs","label":"Docs"},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const link = screen.getByRole('link', { name: /Docs/ })
    expect(link.getAttribute('href')).toBe('https://example.com/docs')
    expect(link.getAttribute('rel')).toContain('noopener')
    view.unmount()
  })

  it('renders charts without crashing', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"LineChart","props":{"data":[{"month":"Jan","value":1},{"month":"Feb","value":3}],"xKey":"month","series":[{"key":"value","label":"Value"}],"height":200},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    expect(
      view.container.querySelector('.recharts-responsive-container'),
    ).toBeTruthy()
    view.unmount()
  })

  it('recomputes $computed chart/table data locally when a bound slider moves', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["slider","metric","table"]}}',
      '{"op":"add","path":"/elements/slider","value":{"type":"Slider","props":{"label":"Years","value":{"$bindState":"/years"},"min":1,"max":10,"step":1},"children":[]}}',
      '{"op":"add","path":"/elements/metric","value":{"type":"Metric","props":{"label":"Final balance","value":{"$computed":"compoundFinal","args":{"principal":{"$state":"/principal"},"rate":{"$state":"/rate"},"years":{"$state":"/years"}}}},"children":[]}}',
      '{"op":"add","path":"/elements/table","value":{"type":"Table","props":{"columns":[{"key":"year","label":"Year"},{"key":"balance","label":"Balance"}],"data":{"$computed":"compoundSeries","args":{"principal":{"$state":"/principal"},"rate":{"$state":"/rate"},"years":{"$state":"/years"}}},"emptyMessage":"none"},"children":[]}}',
      '{"op":"add","path":"/state/principal","value":1000}',
      '{"op":"add","path":"/state/rate","value":10}',
      '{"op":"add","path":"/state/years","value":2}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    // 1000 at 10% for 2 years = 1210
    expect(screen.getAllByText('1210').length).toBeGreaterThan(0)
    // Table shows one row per year including year 0.
    expect(screen.getAllByText('0').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2').length).toBeGreaterThan(0)
    fireEvent.change(screen.getByRole('slider'), { target: { value: '3' } })
    // 1000 at 10% for 3 years = 1331 — the metric and the final table row
    // recompute with no new spec and no inference. (1210 remains as the
    // year-2 row, which is correct.)
    expect(screen.getAllByText('1331').length).toBeGreaterThan(0)
    view.unmount()
  })

  it('evaluates a general $expr against bound state', function () {
    // A projectile range the catalog has no function for: the point of the
    // sandboxed expression evaluator is that no new frontend function is
    // needed for a new kind of calculator.
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["slider","range","double"]}}',
      '{"op":"add","path":"/elements/slider","value":{"type":"Slider","props":{"label":"Angle","value":{"$bindState":"/angle"},"min":0,"max":90,"step":1},"children":[]}}',
      '{"op":"add","path":"/elements/range","value":{"type":"Metric","props":{"label":"Range (m)","value":{"$computed":"expr","args":{"source":"round(pow(v, 2) * sin(rad(2 * a)) / 9.8, 1)","v":{"$state":"/speed"},"a":{"$state":"/angle"}}}},"children":[]}}',
      '{"op":"add","path":"/elements/double","value":{"type":"Metric","props":{"label":"Twice the angle","value":{"$computed":"expr","args":{"source":"a * 2","a":{"$state":"/angle"}}}},"children":[]}}',
      '{"op":"add","path":"/state/speed","value":20}',
      '{"op":"add","path":"/state/angle","value":30}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    // v=20, a=30°: 400 * sin(60°) / 9.8 = 35.3
    expect(screen.getAllByText('35.3').length).toBeGreaterThan(0)
    fireEvent.change(screen.getByRole('slider'), { target: { value: '45' } })
    // v=20, a=45°: 400 * sin(90°) / 9.8 = 40.8, still with no inference.
    expect(screen.getAllByText('40.8').length).toBeGreaterThan(0)
    expect(screen.getAllByText('90').length).toBeGreaterThan(0)
    view.unmount()
  })

  it('renders sanitized SVG diagrams and drops hostile content', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Svg","props":{"viewBox":"0 0 200 80","title":"Flow","shapes":[{"tag":"rect","attrs":{"x":4,"y":20,"width":60,"height":40,"rx":6,"fill":"var(--color-primary-100)","stroke":"var(--color-primary-900)"},"text":null},{"tag":"text","attrs":{"x":34,"y":44,"text-anchor":"middle","font-size":10},"text":"Client"},{"tag":"line","attrs":{"x1":64,"y1":40,"x2":136,"y2":40,"stroke":"var(--color-primary-700)","stroke-width":2}},{"tag":"script","attrs":{},"text":"alert(1)"},{"tag":"rect","attrs":{"x":136,"y":20,"width":60,"height":40,"onload":"alert(2)","style":"fill:red","fill":"url(https://evil.example/p)"},"text":null}]},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const svg = view.container.querySelector('svg')
    expect(svg?.getAttribute('viewBox')).toBe('0 0 200 80')
    const rect = view.container.querySelector('rect')
    const line = view.container.querySelector('line')
    expect(rect).toBeTruthy()
    expect(line).toBeTruthy()
    // kebab-case spec attrs are converted to React camelCase props and land
    // as real SVG presentation attributes
    expect(line?.getAttribute('stroke-width')).toBe('2')
    expect(rect?.getAttribute('fill')).toBe('var(--color-primary-100)')
    expect(screen.getByText('Client')).toBeTruthy()
    const text = view.container.querySelector('text')
    expect(text?.getAttribute('font-size')).toBe('10')
    expect(text?.getAttribute('text-anchor')).toBe('middle')
    // hostile bits removed: no script element, no onload/style attrs, no external paint
    expect(view.container.querySelector('script')).toBeNull()
    const lastRect = view.container.querySelectorAll('rect')[1]
    expect(lastRect?.getAttribute('onload')).toBeNull()
    expect(lastRect?.getAttribute('style')).toBeNull()
    expect(lastRect?.getAttribute('fill')).toBeNull()
    view.unmount()
  })

  it('renders Card variant "plain" without border, background or default padding', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"variant":"plain","title":"Plain card","padding":"none"},"children":["body"]}}',
      '{"op":"add","path":"/elements/body","value":{"type":"Text","props":{"content":"Flush content"},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const card = view.container.firstElementChild as HTMLElement
    expect(card.className).not.toContain('border')
    expect(card.className).not.toContain('bg-primary-50')
    expect(card.className).not.toContain('rounded-xl')
    // No padding anywhere: neither the body wrapper nor the header.
    expect(view.container.querySelector('.p-4')).toBeNull()
    expect(view.container.querySelector('.px-4')).toBeNull()
    expect(screen.getByText('Flush content')).toBeTruthy()
    view.unmount()
  })

  it('keeps border and default padding on the default Card variant', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"title":"Normal card"},"children":["body"]}}',
      '{"op":"add","path":"/elements/body","value":{"type":"Text","props":{"content":"Padded content"},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const card = view.container.firstElementChild as HTMLElement
    expect(card.className).toContain('border')
    expect(card.className).toContain('rounded-xl')
    expect(view.container.querySelector('.p-4')).toBeTruthy()
    view.unmount()
  })

  it('lets the spec control container width: full, auto, pixel and maxWidth', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{"gap":8},"children":["full","auto","fixed","capped"]}}',
      '{"op":"add","path":"/elements/full","value":{"type":"Card","props":{"title":"full","width":"full"},"children":[]}}',
      '{"op":"add","path":"/elements/auto","value":{"type":"Card","props":{"title":"auto","width":"auto"},"children":[]}}',
      '{"op":"add","path":"/elements/fixed","value":{"type":"Card","props":{"title":"fixed","width":320},"children":[]}}',
      '{"op":"add","path":"/elements/capped","value":{"type":"Card","props":{"title":"capped","maxWidth":500},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const root = view.container.firstElementChild as HTMLElement
    expect(root.style.width).toBe('100%')
    const byTitle = (title: string) =>
      screen.getByText(title).closest('div[class]')?.parentElement
        ?.parentElement as HTMLElement
    expect(byTitle('full')?.style.width).toBe('100%')
    expect(byTitle('auto')?.style.width).toBe('fit-content')
    expect(byTitle('fixed')?.style.width).toBe('320px')
    expect(byTitle('capped')?.style.maxWidth).toBe('500px')
    view.unmount()
  })

  it('clamps out-of-range pixel widths', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"title":"huge","width":99999},"children":[]}}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    const card = view.container.firstElementChild as HTMLElement
    expect(card.style.width).toBe('1200px')
    view.unmount()
  })

  it('supports conditional visibility from state', function () {
    const spec = specFrom([
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{},"children":["toggle","note"]}}',
      '{"op":"add","path":"/elements/toggle","value":{"type":"Switch","props":{"label":"Show note","checked":{"$bindState":"/show"}},"children":[]}}',
      '{"op":"add","path":"/elements/note","value":{"type":"Text","props":{"content":"Secret note"},"visible":{"$state":"/show","eq":true},"children":[]}}',
      '{"op":"add","path":"/state/show","value":false}',
    ])
    const view = render(<GenUIRenderer spec={spec} />)
    expect(screen.queryByText('Secret note')).toBeNull()
    fireEvent.click(screen.getByRole('switch'))
    expect(screen.getByText('Secret note')).toBeTruthy()
    view.unmount()
  })
})
