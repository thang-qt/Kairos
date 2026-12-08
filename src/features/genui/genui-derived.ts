import type { Spec } from '@json-render/core'

export const MAX_DERIVED_NODES = 48
export const MAX_DERIVED_EDGES = 384
export const MAX_DERIVED_DEPTH = 16
export const COMPACT_DERIVED_FUNCTION = 'compactDerived'

export type DerivedNode = Readonly<{
  source: string
  inputs: ReadonlyArray<string>
  dependencies: ReadonlyArray<string>
}>

export type DerivedGraph = Readonly<Record<string, DerivedNode>>

/** Internal compiler metadata, never accepted as a JSON Patch target. */
export type CompactSpec = Spec & { compactDerived?: DerivedGraph }

export function compactDerivedGraph(spec: Spec): DerivedGraph | undefined {
  return (spec as CompactSpec).compactDerived
}
