import { Suspense, lazy, memo, useMemo } from 'react'
import { Message, MessageContent } from '@/components/prompt-kit/message'
import { useChatSettingsStore } from '@/app/preferences/app-preferences'
import { createSpecSplitter, type SpecBlock } from './split-spec-text'
import { useGenUIStore } from './genui-actions'
import { GenUIFallback } from './genui-fallback'
import type { MessageContent as MessageContentPart } from '../chat/types'

// The renderer (recharts, json-render) is only needed when a message actually
// contains a spec, so keep it out of the initial chat/transcript bundles.
const GenUIRenderer = lazy(async function loadGenUIRenderer() {
  const module = await import('./genui-renderer')
  return { default: module.GenUIRenderer }
})

/**
 * One generated interface. Memoized on the published block object, which only
 * changes while its own fence is still streaming — so earlier blocks in a long
 * answer stop re-rendering once they are finished.
 */
const GenUIBlock = memo(function GenUIBlock({
  block,
  streaming,
}: {
  block: SpecBlock
  streaming: boolean
}) {
  const spec = block.overflow ? null : block.spec
  const diagnostics = block.diagnostics
  if (!spec && block.status !== 'fallback' && diagnostics.length === 0)
    return null
  return (
    <div
      data-genui-root
      data-genui-block-status={block.status}
      className="w-full max-w-[1200px]"
    >
      {spec && (
        <Suspense
          fallback={
            <div className="h-24 w-full animate-pulse rounded-xl bg-primary-100" />
          }
        >
          <GenUIRenderer
            spec={spec}
            revision={block.revision}
            loading={streaming}
          />
        </Suspense>
      )}
      {block.status === 'fallback' ? (
        <div
          data-genui-block-diagnostic={
            block.overflow
              ? 'budget_exceeded'
              : diagnostics.map((issue) => issue.code).join(',')
          }
        >
          <GenUIFallback spec={block.fallbackSpec} />
        </div>
      ) : (
        diagnostics.length > 0 && (
          <div
            role="status"
            data-genui-block-diagnostic={diagnostics
              .map((issue) => issue.code)
              .join(',')}
            className="rounded-lg border border-dashed border-primary-300 px-3 py-2 text-xs text-primary-600"
          >
            {spec
              ? 'Some parts of this interface could not be displayed.'
              : 'This generated interface could not be displayed.'}
          </div>
        )
      )}
    </div>
  )
})

export type AssistantAnswerProps = {
  /** All content parts of the assistant turn. */
  parts: Array<MessageContentPart>
  /** Indexes of the parts that belong to the final answer (rendered in the main column). */
  answerIndexes: Set<number>
  streaming: boolean
  blockRemoteImages?: boolean
  /** Enable the retired JSON Patch format only in evaluation fixtures. */
  legacyPatchForEvaluation?: boolean
}

/**
 * Renders an assistant answer: Markdown text with any ```spec fenced GenUI
 * blocks rendered inline as live, interactive components.
 *
 * Without GenUI the logical answer is ordinary Markdown. When a spec is
 * present, prose and the generated UI are interleaved
 * in document order. Each block keeps its own state as patches stream in.
 * Completed compact blocks either commit validated content or show a read-only fallback.
 */
export function AssistantAnswer({
  parts,
  answerIndexes,
  streaming,
  blockRemoteImages = false,
  legacyPatchForEvaluation = false,
}: AssistantAnswerProps) {
  // Effective flag = server capability (GENUI_ENABLED) AND the user's
  // settings toggle. When off, spec fences are still stripped so the answer
  // reads as plain prose instead of showing raw JSONL. Both hooks run
  // unconditionally: the server capability can flip mid-session, and a
  // short-circuited hook would change the hook order between renders.
  const serverEnabled = useGenUIStore((state) => state.enabled)
  const userEnabled = useChatSettingsStore(
    (state) => state.settings.genuiEnabled,
  )
  const accountEnabled = useGenUIStore((state) => state.userEnabled)
  const genuiEnabled = serverEnabled && (accountEnabled ?? userEnabled)

  // Message rows are memoized on content equality upstream, so this only
  // recomputes when the answer content actually changed.
  const answerIndexesSorted = [...answerIndexes].sort(
    (left, right) => left - right,
  )
  const answerTexts: Array<string> = []
  for (const index of answerIndexesSorted) {
    const part = parts[index]
    answerTexts.push(part?.type === 'text' ? String(part.text ?? '') : '')
  }

  // One splitter per answer instance: it remembers the text it already parsed,
  // so a streaming message only processes newly appended lines and finished
  // blocks keep their identity.
  const splitter = useMemo(
    function createSplitter() {
      return createSpecSplitter({ legacyPatch: legacyPatchForEvaluation })
    },
    [legacyPatchForEvaluation],
  )

  const split = splitter.split(answerTexts, !streaming)

  // Provider parts are transport chunks, not Markdown document boundaries.
  // Keep raw Markdown intact on the plain-answer path, including fenced code.
  if (!split.hasSpec) {
    const text = answerTexts.join('')
    return text ? (
      <Message key="0-text-1">
        <MessageContent
          markdown
          blockRemoteImages={blockRemoteImages}
          streaming={streaming}
          className="text-primary-900 bg-transparent w-full"
        >
          {text}
        </MessageContent>
      </Message>
    ) : null
  }

  // GenUI path: prose and every generated block in document order. Each block
  // is independent — its own tree, its own state — and keeps a stable key so
  // controls the user already touched survive the rest of the stream.
  return (
    <>
      {split.segments.map((segment) => {
        if (segment.kind === 'text') {
          if (!segment.text.trim()) return null
          return (
            <Message key={`${segment.part}-${segment.id}`}>
              <MessageContent
                markdown
                blockRemoteImages={blockRemoteImages}
                streaming={streaming}
                className="text-primary-900 bg-transparent w-full"
              >
                {segment.text}
              </MessageContent>
            </Message>
          )
        }
        if (!genuiEnabled) return null
        return (
          <GenUIBlock
            key={segment.block.id}
            block={segment.block}
            streaming={segment.block.streaming}
          />
        )
      })}
    </>
  )
}
