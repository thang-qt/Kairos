import { resolvePropValue } from '@json-render/core'
import { describe, expect, it, vi } from 'vitest'
import { createCompactGenUICompiler } from './compact-genui.ts'
import {
  genuiComputedFunctions,
  genuiFunctionsForGraph,
} from './genui-functions.ts'
import { validateCompletedGenUISpec } from './genui-validation.ts'

const calculator = `<Interface>
  <State name="length" initial="5"/>
  <State name="show" initial="true"/>
  <Derived name="area" expr={length ** 2}/>
  <Derived name="display" expr={area * 2}/>
  <Row gap="12">
    <Slider label="Length" bind="length" min="1" max="10"/>
    <Metric id="area" label="Area &amp; volume" value="@display" when={show === true}/>
    <Button label="Reset" set="length" to={5}/>
  </Row>
</Interface>`

function compile(code: string) {
  const compiler = createCompactGenUICompiler()
  compiler.push(code)
  compiler.finish()
  return compiler
}

describe('compact GenUI compiler', () => {
  it('retains component IDs over progressive, newline-free appends', () => {
    const compiler = createCompactGenUICompiler()
    compiler.push('<Interface><State name="length" initial="5"/><Sli')
    expect(Object.keys(compiler.spec.elements)).toEqual(['interface'])
    compiler.push('der label="Length" bind="length" min="1" max="10"/>')
    expect(compiler.spec.elements['auto-1']?.props.value).toEqual({
      $bindState: '/length',
    })
    expect(compiler.spec.elements.interface?.children).toEqual(['auto-1'])
    compiler.push('<Metric id="area" label="Area" value={len')
    expect(compiler.spec.elements['id-area']).toBeUndefined()
    compiler.push('gth ** 2}/></Interface>')
    compiler.finish()
    expect(compiler.diagnostics).toEqual([])
    expect(compiler.spec.elements.interface?.children).toEqual([
      'auto-1',
      'id-area',
    ])
  })

  it('reconciles every character split to identical output and runs pure calculations', () => {
    const direct = compile(calculator)
    const chunked = createCompactGenUICompiler()
    for (const char of calculator) chunked.push(char)
    chunked.finish()
    expect(chunked.spec).toEqual(direct.spec)
    expect(chunked.diagnostics).toEqual([])
    expect(validateCompletedGenUISpec(chunked.spec)).toEqual([])
    const metric = chunked.spec.elements['id-area']!
    expect(metric.props.label).toBe('Area & volume')
    expect(metric.visible).toEqual({ $state: '/show', eq: true })
    const state = { length: 7, show: true }
    const functions = genuiFunctionsForGraph(
      chunked.spec.compactDerived,
      () => state,
    )
    expect(
      resolvePropValue(metric.props.value, { stateModel: state, functions }),
    ).toBe(98)
    expect(chunked.spec.elements['auto-4']?.on).toEqual({
      press: { action: 'setState', params: { statePath: '/length', value: 5 } },
    })
  })

  it('shares a diamond-shaped dependency graph across props per snapshot', () => {
    const widgets = Array.from(
      { length: 70 },
      (_, i) => `<Metric label="Value ${i}" value="@total"/>`,
    ).join('')
    const compiled = compile(`<Interface>
      <State name="length" initial={5}/>
      <Derived name="total" expr={left + right}/>
      <Derived name="left" expr={area + 1}/>
      <Derived name="right" expr={area + 2}/>
      <Derived name="area" expr={length ** 2}/>
      ${widgets}</Interface>`)
    expect(compiled.overflow).toBe(false)
    expect(compiled.diagnostics).toEqual([])
    expect(Object.keys(compiled.spec.compactDerived!)).toHaveLength(4)
    expect(validateCompletedGenUISpec(compiled.spec)).toEqual([])
    let state = { length: 5 }
    const functions = genuiFunctionsForGraph(
      compiled.spec.compactDerived,
      () => state,
    )
    const expr = vi.spyOn(genuiComputedFunctions, 'expr')
    function readValues(): Array<unknown> {
      return Object.values(compiled.spec.elements)
        .slice(1)
        .map((el) =>
          resolvePropValue(el.props.value, { functions, stateModel: state }),
        )
    }
    try {
      expect(readValues()).toEqual(Array(70).fill(53))
      expect(readValues()).toEqual(Array(70).fill(53))
      expect(expr).toHaveBeenCalledTimes(4)
      state = { length: 8 }
      expect(readValues()).toEqual(Array(70).fill(131))
      expect(expr).toHaveBeenCalledTimes(8)
      const otherState = { length: 2 }
      const otherFunctions = genuiFunctionsForGraph(
        compiled.spec.compactDerived,
        () => otherState,
      )
      expect(
        resolvePropValue(compiled.spec.elements['auto-1']!.props.value, {
          stateModel: otherState,
          functions: otherFunctions,
        }),
      ).toBe(11)
      expect(genuiFunctionsForGraph(undefined, () => state)).not.toHaveProperty(
        'compactDerived',
      )
    } finally {
      expr.mockRestore()
    }
  })

  it('supports chart and SVG data, and repeat item scopes', () => {
    const compiler = compile(`<Interface>
      <State name="rows" initial={[{"id":"first","value":3}]}/>
      <Svg viewBox="0 0 12 12" shapes={[{tag:'circle',attrs:{cx:3,cy:3,r:rows[0].value}}]}/>
      <LineChart xKey="id" data="@rows" series={[{key:'value',label:'Value'}]}/>
      <Each of="rows" key="id">
        <Metric label="@item.id" value={item.value ** 2}/>
      </Each>
    </Interface>`)
    expect(compiler.diagnostics).toEqual([])
    expect(validateCompletedGenUISpec(compiler.spec)).toEqual([])
    expect(compiler.spec.elements['auto-3']?.repeat).toEqual({
      statePath: '/rows',
      key: 'id',
    })
    expect(compiler.spec.elements['auto-4']?.props.label).toEqual({
      $item: 'id',
    })
  })

  it('reports malformed tokens, duplicate keys, missing names, and unused cycles', () => {
    const compiler = compile(`<Interface>
      <Derived name="alpha" expr={beta + 1}/>
      <Derived name="beta" expr={alpha + 1}/>
      <Metric id="x" label="A" value="4"/>
      <Metric id="x" label="B" value="5"/>
      <Metric label="C" value="@absent"/>
      <Text content="D"
    </Interface>`)
    expect(compiler.diagnostics.map((d) => d.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Cyclic derived value'),
        expect.stringContaining('Duplicate component id'),
        expect.stringContaining('Unknown state name'),
        expect.stringMatching(/unfinished|malformed/i),
      ]),
    )
    expect(compiler.spec.elements['id-x']?.props.label).toBe('A')
    expect(compiler.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'missing_state',
          message: 'Unknown state name: absent.',
        }),
        expect.objectContaining({
          code: 'invalid_state',
          message: expect.stringContaining('Cyclic derived value'),
        }),
      ]),
    )
    expect(
      compile(
        '<Interface><Metric label="Missing" value={absent + 3}/></Interface>',
      ).diagnostics,
    ).toEqual([expect.objectContaining({ code: 'missing_state' })])
  })

  it('never lowers unsupported components, event handlers or prototype keys', () => {
    const compiler = compile(`<Interface>
      <State name="__proto__" initial={1}/>
      <State name="data" initial={{"constructor":2}}/>
      <script name="x"><Metric label="Hidden" value="1"/></script>
      <Button label="No action" onClick={process.exit()}/>
    </Interface>`)
    expect(compiler.diagnostics).not.toEqual([])
    expect(compiler.spec.state).toEqual({})
    const elements = Object.values(compiler.spec.elements)
    expect(elements.map((element) => element.type)).not.toContain('script')
    expect(elements.map((element) => element.type)).not.toContain('Metric')
    expect(elements.every((element) => !element.on)).toBe(true)
  })

  it('enforces tag and source budgets without needing to close the fence', () => {
    const compiler = createCompactGenUICompiler()
    compiler.push('<Interface><Text content="' + 'x'.repeat(17000))
    expect(compiler.overflow).toBe(true)
    expect(compiler.diagnostics[0]?.code).toBe('validation_budget')

    const noisy = createCompactGenUICompiler()
    noisy.push('<Interface>' + '<Unexpected />'.repeat(20))
    expect(noisy.diagnostics).toHaveLength(12)
    noisy.push('<Text content="' + 'x'.repeat(17000))
    expect(noisy.diagnostics).toHaveLength(12)
    expect(noisy.diagnostics.at(-1)?.code).toBe('validation_budget')
  })
})
