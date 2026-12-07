import {
  Component,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { JSONUIProvider, Renderer, useStateStore } from '@json-render/react'
import type { SetState, Spec, StateModel } from '@json-render/react'
import { flattenToPointers } from '@json-render/core/store-utils'
import { genuiComputedFunctions } from './genui-functions'
import { GenUIFallback, handlers, registry } from './registry'

/**
 * Renders a json-render spec inside a chat message.
 *
 * JSONUIProvider wires state (initialized from spec.state and synced as
 * streamed state patches arrive), visibility, validation, actions, the
 * confirm dialog, and the allowlisted $computed functions. Widget-local state
 * lives in the provider store, so incoming spec patches update the UI in place
 * without remounting controls.
 */

type ActionBridge = {
  set: SetState
  getSnapshot: () => StateModel
}

type BridgeRef = RefObject<ActionBridge | null>

function ActionBridge({ bridgeRef }: { bridgeRef: BridgeRef }) {
  const store = useStateStore()
  const setState = useCallback<SetState>(
    function setState(updater) {
      const prev = store.getSnapshot()
      const next = updater(prev)
      if (next === prev) return
      const prevFlat = flattenToPointers(prev)
      const nextFlat = flattenToPointers(next)
      const updates: Record<string, unknown> = {}
      const keys = new Set([...Object.keys(prevFlat), ...Object.keys(nextFlat)])
      for (const key of keys) {
        if (prevFlat[key] !== nextFlat[key]) {
          updates[key] = key in nextFlat ? nextFlat[key] : undefined
        }
      }
      if (Object.keys(updates).length > 0) store.update(updates)
    },
    [store],
  )
  bridgeRef.current = { set: setState, getSnapshot: store.getSnapshot }
  return null
}

type ErrorBoundaryProps = {
  children: ReactNode
  /** Changes whenever the spec changes; a new value clears a previous failure. */
  resetKey: string
}

type ErrorBoundaryState = {
  failed: boolean
  resetKey: string
}

class GenUIErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = {
    failed: false,
    resetKey: this.props.resetKey,
  }

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { failed: true }
  }

  // Patches keep arriving while the answer streams, so a failure in one
  // transient intermediate spec must not poison the rest of the message: a
  // changed spec gets a fresh attempt instead of the stale error notice.
  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState,
  ): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return { failed: false, resetKey: props.resetKey }
    }
    return null
  }

  override componentDidCatch(error: unknown) {
    console.warn('GenUI render failed, falling back to text', error)
  }

  override render() {
    if (this.state.failed) {
      return (
        <div className="rounded-lg border border-dashed border-primary-300 px-3 py-2 text-xs text-primary-600">
          This generated interface could not be rendered.
        </div>
      )
    }
    return this.props.children
  }
}

export type GenUIRendererProps = {
  spec: Spec
  loading?: boolean
}

export function GenUIRenderer({ spec, loading = false }: GenUIRendererProps) {
  const bridgeRef = useRef<ActionBridge | null>(null)
  const actionHandlers = useMemo(
    () =>
      handlers(
        () => bridgeRef.current?.set,
        () => bridgeRef.current?.getSnapshot() ?? {},
      ),
    [],
  )
  // Cheap structural identity: patches only ever add elements as the answer
  // streams, so a growing tree retries the boundary without serializing the
  // whole spec on every tick.
  const specKey = `${spec.root}:${Object.keys(spec.elements ?? {}).length}`

  return (
    <GenUIErrorBoundary resetKey={specKey}>
      <JSONUIProvider
        registry={registry}
        initialState={spec.state ?? {}}
        handlers={actionHandlers}
        functions={genuiComputedFunctions}
      >
        <ActionBridge bridgeRef={bridgeRef} />
        <Renderer
          spec={spec}
          registry={registry}
          fallback={GenUIFallback}
          loading={loading}
        />
      </JSONUIProvider>
    </GenUIErrorBoundary>
  )
}
