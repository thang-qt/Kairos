import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { AssistantAnswer } from '@/features/genui/assistant-answer'
import { useGenUIStore } from '@/features/genui/genui-actions'
import '@/styles.css'

const container = document.getElementById('root')!
const root = createRoot(container)
const answerIndexes = new Set([0])
let text = ''
let startedAt = 0
let endedAt: number | null = null
let firstVisibleAt: number | null = null
let firstVisibleRaf = 0

function visibleWidget() {
  return [...container.querySelectorAll('[data-genui-root]')].some(
    function hasContent(block) {
      const child = block.firstElementChild
      if (
        !child ||
        child.classList.contains('animate-pulse') ||
        !child.getClientRects().length
      )
        return false
      return (
        !!child.textContent?.trim() ||
        !!child.querySelector('svg, canvas, img, input, button, table')
      )
    },
  )
}

const observer = new MutationObserver(function measureVisibleWidget() {
  if (firstVisibleAt !== null || firstVisibleRaf || !visibleWidget()) return
  firstVisibleRaf = requestAnimationFrame(function waitForPaint() {
    firstVisibleRaf = requestAnimationFrame(function checkVisible() {
      firstVisibleRaf = 0
      if (firstVisibleAt === null && visibleWidget())
        firstVisibleAt = performance.now() - startedAt
    })
  })
})
observer.observe(container, {
  subtree: true,
  childList: true,
  characterData: true,
})

useGenUIStore.getState().setEnabled(true)
useGenUIStore.getState().setUserEnabled(true)

function render(streaming: boolean) {
  flushSync(function updateAnswer() {
    root.render(
      <AssistantAnswer
        parts={[{ type: 'text', text }]}
        answerIndexes={answerIndexes}
        streaming={streaming}
        blockRemoteImages
      />,
    )
  })
}

Object.assign(window, {
  genuiEval: {
    start() {
      startedAt = performance.now()
    },
    push(delta: string) {
      text += delta
      render(true)
    },
    finish() {
      endedAt = performance.now() - startedAt
      render(false)
    },
    stats() {
      return { firstVisibleMs: firstVisibleAt, streamEndedMs: endedAt }
    },
  },
})
