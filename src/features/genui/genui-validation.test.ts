import type { Spec } from '@json-render/core'
import { describe, expect, it } from 'vitest'
import { validateCompletedGenUISpec } from './genui-validation.ts'

describe('visibility-aware completed GenUI validation', function () {
  it('does not resolve props or descendants under a hidden component', function () {
    const spec: Spec = {
      root: 'root',
      state: { show: false, zero: 0 },
      elements: {
        root: { type: 'Stack', props: {}, children: ['parent'] },
        parent: {
          type: 'Stack',
          visible: { $state: '/show' },
          props: { gap: { $state: '/gap' } },
          children: ['missingInput', 'invalidMath'],
        },
        missingInput: {
          type: 'Metric',
          props: { label: 'Missing', value: { $state: '/unavailable' } },
        },
        invalidMath: {
          type: 'Metric',
          props: {
            label: 'Division',
            value: {
              $computed: 'expr',
              args: { source: '1 / zero', zero: { $state: '/zero' } },
            },
          },
        },
      },
    }

    expect(validateCompletedGenUISpec(spec)).toEqual([])
    expect(
      validateCompletedGenUISpec({ ...spec, state: { show: true, zero: 0 } }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          elementKey: 'parent',
          code: 'missing_state',
        }),
        expect.objectContaining({
          elementKey: 'missingInput',
          code: 'missing_state',
          prop: 'value',
        }),
        expect.objectContaining({
          elementKey: 'invalidMath',
          code: 'invalid_argument',
          prop: 'value',
        }),
      ]),
    )
  })

  it('still reports hidden structure, malformed references, and invalid literal types', function () {
    const spec: Spec = {
      root: 'root',
      elements: {
        root: {
          type: 'Stack',
          visible: false,
          props: {},
          children: ['bad', 'absent', 'reference'],
        },
        bad: {
          type: 'Metric',
          props: { label: 7, value: 12, invented: true },
        },
        reference: {
          type: 'Metric',
          props: { label: 'Reference', value: { $state: 'not/a/pointer' } },
        },
      },
    }
    expect(validateCompletedGenUISpec(spec)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ elementKey: 'root', code: 'missing_child' }),
        expect.objectContaining({
          elementKey: 'bad',
          code: 'invalid_value',
          prop: 'label',
        }),
        expect.objectContaining({
          elementKey: 'bad',
          code: 'unknown_property',
          prop: 'invented',
        }),
        expect.objectContaining({
          elementKey: 'reference',
          code: 'invalid_binding',
          prop: 'value',
        }),
      ]),
    )
  })

  it('uses renderer repeat visibility before checking item-scoped values', function () {
    const spec: Spec = {
      root: 'root',
      state: { rows: [{ show: false }, { show: true, amount: 7 }] },
      elements: {
        root: {
          type: 'Stack',
          props: {},
          repeat: { statePath: '/rows' },
          visible: { $item: 'show' },
          children: ['total'],
        },
        total: {
          type: 'Metric',
          props: { label: 'Amount', value: { $item: 'amount' } },
        },
      },
    }
    expect(validateCompletedGenUISpec(spec)).toEqual([])
    const state = { rows: [{ show: true }, { show: true, amount: 7 }] }
    expect(validateCompletedGenUISpec({ ...spec, state })).toContainEqual(
      expect.objectContaining({
        code: 'missing_state',
        elementKey: 'total',
        prop: 'value',
      }),
    )
  })
})
