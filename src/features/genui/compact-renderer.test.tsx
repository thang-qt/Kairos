// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { GenUIRenderer } from './genui-renderer'
import { createSpecSplitter } from './split-spec-text'

describe('compact authoring through json-render', function () {
  it('streams a reactive calculator and SVG without resetting edited state', function () {
    const splitter = createSpecSplitter()
    const prefix = [
      'Square area follows its side length.',
      '```genui',
      '<Interface>',
      '<State name="length" initial={5}/>',
      '<State name="show" initial={true}/>',
      '<Derived name="area" expr={length ** 2}/>',
      '<Slider id="length-slider" label="Length" bind="length" min={1} max={10}/>',
      '<Metric label="Area" value="@area"/>',
    ].join('\n')
    function draw(source: string, final = false) {
      const pieces = splitter.split([source], final).segments
      const part = pieces.find((segment) => segment.kind === 'spec')
      if (!part || part.kind !== 'spec' || !part.block.spec)
        throw new Error('Expected a renderable compact block')
      expect(part.block.diagnostics).toEqual([])
      return (
        <GenUIRenderer
          key={part.block.id}
          spec={part.block.spec}
          revision={part.block.revision}
          loading={part.block.streaming}
        />
      )
    }
    const view = render(draw(prefix))
    const slider = screen.getByRole('slider', { name: 'Length' })
    expect(screen.getByText('25')).toBeTruthy()
    fireEvent.change(slider, { target: { value: '8' } })
    expect(screen.getByText('64')).toBeTruthy()

    const rest = [
      '<Svg viewBox="0 0 24 24" title="Square" shapes={[{tag:"rect",attrs:{width:length,height:length},text:null,children:null}]}/>',
      '<Text content="Edit the square" when="@show"/>',
      '<Button label="Hide tip" set="show" to={false}/>',
      '</Interface>',
      '```',
      'That is the relationship.',
    ].join('\n')
    view.rerender(draw(prefix + '\n' + rest, true))
    expect(screen.getByRole('slider', { name: 'Length' })).toBe(slider)
    expect(screen.getByText('64')).toBeTruthy()
    expect(view.container.querySelector('rect')?.getAttribute('width')).toBe(
      '8',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Hide tip' }))
    expect(screen.queryByText('Edit the square')).toBeNull()
    fireEvent.change(slider, { target: { value: '9' } })
    expect(screen.getByText('81')).toBeTruthy()
    expect(view.container.querySelector('rect')?.getAttribute('width')).toBe(
      '9',
    )
    view.unmount()
  })
})
