// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import type { Spec } from '@json-render/core'
import { describe, expect, it } from 'vitest'
import {
  evaluateGenUIExpression,
  genuiComputedFunctions,
  isGenUIExpressionFailure,
} from './genui-functions'
import { GenUIRenderer } from './genui-renderer'

describe('GenUI expression diagnostics', function () {
  it.each([
    ['missing_state', 'value * 2', { value: undefined }],
    ['invalid_syntax', '1 +', {}],
    ['unsupported_operation', 'Math.round(1)', {}],
    ['unsupported_operation', '1 === 1', {}],
    ['unsupported_operation', 'map(rows, row => row.count)', { rows: [] }],
    ['unsupported_operation', 'notAFunction(1)', {}],
    ['invalid_argument', 'sqrt(value)', { value: 'bad' }],
    ['budget_exceeded', 'range(0, 1001)', {}],
    ['budget_exceeded', 'padStart("a", 20000, "b")', {}],
  ] as const)('classifies %s for %s', function (code, source, variables) {
    expect(evaluateGenUIExpression({ source, ...variables })).toMatchObject({
      ok: false,
      diagnostic: { code, message: expect.any(String) },
    })
  })

  it('points at the existing non-coercing comparisons instead of calling triple equals assignment', function () {
    expect(evaluateGenUIExpression({ source: 'r === 0', r: 0 })).toMatchObject({
      ok: false,
      diagnostic: {
        code: 'unsupported_operation',
        message: expect.stringContaining('use "=="'),
      },
    })
    expect(evaluateGenUIExpression({ source: 'r !== 0', r: 0 })).toMatchObject({
      ok: false,
      diagnostic: {
        code: 'unsupported_operation',
        message: expect.stringContaining('use "!="'),
      },
    })
    expect(evaluateGenUIExpression({ source: '"1" == 1' })).toEqual({
      ok: true,
      value: false,
    })
  })

  it('preserves nested failure information when the core resolves arguments', function () {
    const bad = genuiComputedFunctions.expr({
      source: 'sqrt(value)',
      value: 'bad',
    })
    expect(isGenUIExpressionFailure(bad)).toBe(true)
    if (!isGenUIExpressionFailure(bad))
      throw new Error('Expected a failure sentinel')
    expect(
      evaluateGenUIExpression({ source: 'child * 2', child: bad }),
    ).toEqual({
      ok: false,
      error: bad.diagnostic.message,
      diagnostic: bad.diagnostic,
    })
    expect(
      evaluateGenUIExpression({
        source: 'false ? later : 0',
        later: undefined,
      }),
    ).toEqual({
      ok: true,
      value: 0,
    })
  })
})

function valueSpec(state: Spec['state']): Spec {
  return {
    root: 'root',
    state,
    elements: {
      root: {
        type: 'Stack',
        props: {},
        children: ['metric', 'sibling', 'table'],
      },
      metric: {
        type: 'Metric',
        props: {
          label: 'Derived total',
          value: {
            $computed: 'expr',
            args: { source: 'amount * 2', amount: { $state: '/amount' } },
          },
        },
        children: [],
      },
      sibling: {
        type: 'Heading',
        props: { content: 'Other content' },
        children: [],
      },
      table: {
        type: 'Table',
        props: {
          columns: [{ key: 'value', label: 'Value' }],
          data: { $computed: 'expr', args: { source: 'badFunction()' } },
        },
        children: [],
      },
    },
  }
}

describe('GenUI unavailable-value rendering', function () {
  it('does not render a transient error but shows a durable fallback when loading finishes', function () {
    const spec = valueSpec({})
    const view = render(<GenUIRenderer spec={spec} loading />)
    expect(screen.queryByText('Value unavailable')).toBeNull()
    const heading = screen.getByRole('heading', { name: 'Other content' })
    view.rerender(<GenUIRenderer spec={spec} />)
    const [metric, chart] = screen.getAllByText('Value unavailable')
    expect(metric?.getAttribute('data-genui-unavailable')).toBe('missing_state')
    expect(chart?.getAttribute('data-genui-unavailable')).toBe(
      'unsupported_operation',
    )
    expect(screen.getByRole('heading', { name: 'Other content' })).toBe(heading)
    view.unmount()
  })

  it('does not render a successfully evaluated value of the wrong output type as a metric', function () {
    const spec = valueSpec({ amount: 1 })
    spec.elements.metric.props.value = {
      $computed: 'expr',
      args: { source: 'false' },
    }
    const view = render(<GenUIRenderer spec={spec} />)
    const metric = view.container.querySelector(
      '[data-genui-metric] [data-genui-unavailable]',
    )
    expect(metric?.getAttribute('data-genui-unavailable')).toBe(
      'invalid_argument',
    )
    view.unmount()
  })

  it('recovers when the state arrives without remounting other elements or inventing zero', function () {
    const view = render(<GenUIRenderer spec={valueSpec({})} />)
    const heading = screen.getByRole('heading', { name: 'Other content' })
    expect(
      view.container.querySelector('[data-genui-metric-value]')?.textContent,
    ).toBe('Value unavailable')
    view.rerender(<GenUIRenderer spec={valueSpec({ amount: 0 })} />)
    expect(
      view.container.querySelector('[data-genui-metric-value]')?.textContent,
    ).toBe('0')
    expect(screen.getByRole('heading', { name: 'Other content' })).toBe(heading)
    view.unmount()
  })
})
