import {
  createStateStore,
  getByPath,
  type Spec,
  type StateModel,
  type StateStore,
} from '@json-render/core'
import { isWithinGenUITreeBudget } from './split-spec-text'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sameJSON(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => sameJSON(value, right[index]))
    )
  }
  if (!isRecord(left) || !isRecord(right)) return false
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && sameJSON(left[key], right[key]),
    )
  )
}

function mergeValue(
  previous: unknown,
  current: unknown,
  incoming: unknown,
): unknown {
  if (Object.is(previous, incoming)) return current
  if (Object.is(previous, current)) return incoming
  if (
    isRecord(current) &&
    (previous === undefined || isRecord(previous)) &&
    (incoming === undefined || isRecord(incoming))
  ) {
    return mergeGenUIState(previous ?? {}, current, incoming ?? {})
  }
  if (sameJSON(previous, incoming)) return current
  return sameJSON(previous, current) ? incoming : current
}

/** Merge generated updates into untouched leaves. Arrays are atomic because
 * streamed array indices do not identify items after a local insert or delete. */
export function mergeGenUIState(
  previous: StateModel,
  current: StateModel,
  incoming: StateModel,
): StateModel {
  const entries: Array<[string, unknown]> = []
  for (const key of new Set([
    ...Object.keys(previous),
    ...Object.keys(current),
    ...Object.keys(incoming),
  ])) {
    const value = mergeValue(
      Object.hasOwn(previous, key) ? previous[key] : undefined,
      Object.hasOwn(current, key) ? current[key] : undefined,
      Object.hasOwn(incoming, key) ? incoming[key] : undefined,
    )
    if (value !== undefined) entries.push([key, value])
  }
  const next = Object.fromEntries(entries)
  return sameJSON(current, next) ? current : next
}

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor'])

function validPointer(pointer: string): boolean {
  if (!pointer.startsWith('/') || pointer.length > 1024) return false
  const segments = pointer.slice(1).split('/')
  return (
    segments.length <= 24 &&
    segments.every(
      (part) =>
        part &&
        !forbiddenKeys.has(part.replace(/~1/g, '/').replace(/~0/g, '~')) &&
        (!/^\d+$/.test(part) || Number(part) < 5000),
    )
  )
}

function withinStateBudget(state: StateModel): boolean {
  let remaining = 512 * 1024
  function visit(value: unknown, depth: number): boolean {
    if (depth > 24 || (remaining -= 8) < 0) return false
    if (typeof value === 'string') return (remaining -= value.length) >= 0
    if (Array.isArray(value)) {
      if (value.length > 5000) return false
      for (const item of value) if (!visit(item, depth + 1)) return false
    } else if (isRecord(value)) {
      for (const key of Object.keys(value)) {
        if (
          forbiddenKeys.has(key) ||
          (remaining -= key.length) < 0 ||
          !visit(value[key], depth + 1)
        )
          return false
      }
    }
    return true
  }
  return isRecord(state) && visit(state, 0)
}

const emptyState: StateModel = {}

export function createGenUIState(
  spec: Spec,
): StateStore & { reconcile: (next: Spec) => void } {
  let activeSpec = spec
  let generated = spec.state ?? emptyState
  if (!withinStateBudget(generated)) generated = emptyState
  let snapshot = generated
  const listeners = new Set<() => void>()

  function publish(next: StateModel): boolean {
    if (!withinStateBudget(next) || !isWithinGenUITreeBudget(activeSpec, next))
      return false
    if (snapshot === next || sameJSON(snapshot, next)) return true
    snapshot = next
    for (const listener of listeners) listener()
    return true
  }

  function update(updates: Record<string, unknown>) {
    if (Object.keys(updates).some((pointer) => !validPointer(pointer))) return
    const candidate = createStateStore(snapshot)
    candidate.update(updates)
    publish(candidate.getSnapshot())
  }

  return {
    get: (path) => getByPath(snapshot, path),
    getSnapshot: () => snapshot,
    getServerSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(path, value) {
      update({ [path]: value })
    },
    update,
    reconcile(next) {
      activeSpec = next
      const incoming = next.state ?? emptyState
      if (generated === incoming || !withinStateBudget(incoming)) return
      if (publish(mergeGenUIState(generated, snapshot, incoming)))
        generated = incoming
    },
  }
}
