import { describe, expect, it } from 'vitest'
import { createGenUIState, mergeGenUIState } from './genui-state'
import type { Spec } from '@json-render/core'

describe('GenUI state', function () {
  it('merges untouched siblings and preserves edited arrays and deleted values', function () {
    const previous = { model: { amount: 2, rate: 4, label: 'X' }, rows: [1] }
    const current = { model: { amount: 7, rate: 4 }, rows: [1, 2] }
    const incoming = { model: { amount: 9, rate: 5, label: 'Y' }, rows: [1, 3] }
    expect(mergeGenUIState(previous, current, incoming)).toEqual({
      model: { amount: 7, rate: 5 },
      rows: [1, 2],
    })
  })

  it('rejects locally expanded repeat trees and allows later valid updates', function () {
    const spec = {
      root: 'list',
      state: { rows: [1] },
      elements: {
        list: {
          type: 'Stack',
          props: {},
          repeat: { statePath: '/rows' },
          children: ['leaf'],
        },
        leaf: { type: 'Text', props: { content: 'row' }, children: [] },
      },
    } satisfies Spec
    const store = createGenUIState(spec)
    store.set('/rows', Array(1001).fill(1))
    expect(store.get('/rows')).toEqual([1])
    store.set('/rows', [1, 2])
    expect(store.get('/rows')).toEqual([1, 2])
  })
})
