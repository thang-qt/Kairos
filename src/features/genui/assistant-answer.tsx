import { Suspense, lazy } from 'react'
import { Message, MessageContent } from '@/components/prompt-kit/message'
import { useChatSettingsStore } from '@/app/preferences/app-preferences'
import { mayContainSpec, splitAssistantText } from './split-spec-text'
import { useGenUIStore } from './genui-actions'
import type { MessageContent as MessageContentPart } from '../chat/types'

// The renderer (recharts, json-render) is only needed when a message actually
// contains a spec, so keep it out of the initial chat/transcript bundles.
const GenUIRenderer = lazy(async function loadGenUIRenderer() {
  const module = await import('./genui-renderer')
  return { default: module.GenUIRenderer }
})

export type AssistantAnswerProps = {
  /** All content parts of the assistant turn. */
  parts: Array<MessageContentPart>
  /** Indexes of the parts that belong to the final answer (rendered in the main column). */
  answerIndexes: Set<number>
  streaming: boolean
  blockRemoteImages?: boolean
}

/**
 * Renders an assistant answer: Markdown text with any ```spec fenced GenUI
 * blocks rendered inline as live, interactive components.
 *
 * When no spec is present the output is identical to plain per-part Markdown
 * rendering. When a spec is present, prose and the generated UI are interleaved
 * in document order; the merged spec renders once at the position of the first
 * patch and updates in place as more patches stream in. If the spec is
 * malformed or oversized, the raw text (fences included) is rendered instead,
 * so nothing is ever lost.
 */
export function AssistantAnswer({
  parts,
  answerIndexes,
  streaming,
  blockRemoteImages = false,
}: AssistantAnswerProps) {
  // Effective flag = server capability (GENUI_ENABLED) AND the user's
  // settings toggle. When off, spec fences are still stripped so the answer
  // reads as plain prose instead of showing raw JSONL.
  const serverEnabled = useGenUIStore((state) => state.enabled)
  const genuiEnabled =
    serverEnabled &&
    useChatSettingsStore((state) => state.settings.genuiEnabled)

  // Message rows are memoized on content equality upstream, so this only
  // recomputes when the answer content actually changed.
  const answerIndexesSorted = [...answerIndexes].sort(
    (left, right) => left - right,
  )
  const answerTexts: Array<string> = []
  for (const index of answerIndexesSorted) {
    const part = parts[index]
    if (part && part.type === 'text') {
      answerTexts.push(String(part.text ?? ''))
    }
  }

  const split = answerTexts.some(mayContainSpec)
    ? splitAssistantText(answerTexts)
    : null

  // Fast path: no GenUI involved — render each answer part as its own block,
  // exactly like before GenUI existed.
  if (!split || !split.hasSpec) {
    return (
      <>
        {answerIndexesSorted.map((index) => {
          const part = parts[index]
          if (!part || part.type !== 'text') return null
          return (
            <Message key={`text-${index}`}>
              <MessageContent
                markdown
                blockRemoteImages={blockRemoteImages}
                streaming={streaming}
                className="text-primary-900 bg-transparent w-full"
              >
                {String(part.text ?? '')}
              </MessageContent>
            </Message>
          )
        })}
      </>
    )
  }

  // GenUI path: ordered prose + one live spec at the first patch position.
  let specRendered = false
  return (
    <>
      {split.segments.map((segment, segmentIndex) => {
        if (segment.kind === 'text') {
          if (!segment.text.trim()) return null
          return (
            <Message key={`seg-${segmentIndex}`}>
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
        if (!genuiEnabled || specRendered || !split.spec) return null
        specRendered = true
        return (
          <div
            key={`seg-${segmentIndex}`}
            data-genui-root
            className="w-full max-w-[1200px]"
          >
            <Suspense fallback={null}>
              <GenUIRenderer spec={split.spec} loading={streaming} />
            </Suspense>
          </div>
        )
      })}
    </>
  )
}
