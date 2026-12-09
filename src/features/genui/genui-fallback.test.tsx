// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { GenUIFallback } from './genui-fallback'

describe('GenUIFallback', function () {
  afterEach(cleanup)

  it('recovers bounded, accessible literal chart data', function () {
    render(
      <GenUIFallback
        spec={{
          root: 'chart',
          elements: {
            chart: {
              type: 'BarChart',
              props: {
                xKey: 'Quarter',
                series: [{ key: 'Revenue' }],
                data: Array.from({ length: 21 }, function (_, i) {
                  return { Quarter: 'Q' + (i + 1), Revenue: i }
                }),
              },
            },
          },
        }}
      />,
    )
    expect(
      screen.getByRole('table', { name: 'First 20 rows of the supplied data' }),
    ).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Revenue' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: '0' })).toBeTruthy()
    expect(screen.queryByRole('cell', { name: 'Q21' })).toBeNull()
  })

  it('does not evaluate directives, expose hidden content, or mount controls', function () {
    render(
      <GenUIFallback
        spec={{
          root: 'root',
          state: { hidden: false, secret: 9 },
          elements: {
            root: {
              type: 'Stack',
              props: {},
              children: ['intro', 'hidden', 'chart', 'control'],
            },
            intro: {
              type: 'Text',
              props: { content: '<b>Source commentary</b>' },
            },
            hidden: {
              type: 'Text',
              props: { content: 'Hidden content' },
              visible: { $state: '/hidden' },
            },
            chart: {
              type: 'PieChart',
              props: {
                data: [{ name: 'a', value: { $state: '/secret' } }],
                nameKey: 'name',
                valueKey: 'value',
              },
            },
            control: {
              type: 'Slider',
              props: { value: { $bindState: '/secret' }, label: 'Control' },
            },
          },
        }}
      />,
    )
    expect(screen.getByText('<b>Source commentary</b>')).toBeTruthy()
    expect(screen.queryByText('Hidden content')).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('does not invent values when no material is recoverable', function () {
    render(<GenUIFallback spec={null} />)
    expect(screen.getByRole('status').textContent).toContain(
      'No reliable static preview',
    )
  })
})
