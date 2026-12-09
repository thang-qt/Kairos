import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { AssistantAnswer } from '@/features/genui/assistant-answer'
import { useGenUIStore } from '@/features/genui/genui-actions'
import '@/styles.css'

const container = document.getElementById('root')!
const root = createRoot(container)
const answerIndexes = new Set([0])
const parts: Array<{ type: 'text'; text: string }> = [
  { type: 'text', text: '' },
]
let text = ''
let startedAt = 0
let endedAt: number | null = null
let paintedFrame = 0
const BLOCK_SELECTOR = '[data-genui-root]'
const FALLBACK_SELECTOR = '[data-genui-fallback]'

export function blockOutcomes(root: ParentNode = container) {
  return Array.from(
    root.querySelectorAll(BLOCK_SELECTOR),
    function describe(block) {
      const status = block.getAttribute('data-genui-block-status') ?? 'legacy'
      const fallback = block.querySelector(FALLBACK_SELECTOR)
      return {
        status,
        interactive: status !== 'fallback' && hasEnabledControl(block),
        recoveredTable: !!fallback?.querySelector('tbody tr'),
        recoveredText: Array.from(
          fallback?.querySelectorAll('p:not([role="status"])') ?? [],
        ).some((element) => !!element.textContent?.trim()),
      }
    },
  )
}

const timing = {
  firstRenderedComponentMs: null as number | null,
  firstMeaningfulVisualizationMs: null as number | null,
  firstMeaningfulPrefixChars: null as number | null,
  firstUsableInteractionMs: null as number | null,
}

function painted(element: Element): boolean {
  const area = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  return (
    area.width > 0 &&
    area.height > 0 &&
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    style.opacity !== '0'
  )
}

function errorNotice(element: Element): boolean {
  return (
    element.closest(
      '[role="status"], [data-genui-block-diagnostic], [data-genui-fallback], [data-genui-render-diagnostic], [data-genui-unavailable]',
    ) !== null ||
    /^(?:unsupported component|part of this answer could not|this (?:generated interface|diagram|component) (?:could not|exceeds)|no data(?: available)?[.!]?$)/i.test(
      element.textContent?.trim() ?? '',
    )
  )
}

function hasRenderedComponent(block: Element): boolean {
  const child = block.firstElementChild
  return (
    !!child &&
    painted(child) &&
    !errorNotice(child) &&
    !child.classList.contains('animate-pulse') &&
    (Array.from(
      child.querySelectorAll('input, button, select, textarea, svg, table'),
    ).some(painted) ||
      [child, ...child.querySelectorAll('div, p, h1, h2, h3, h4, span')].some(
        (element) =>
          element.children.length === 0 &&
          !!element.textContent?.trim() &&
          !errorNotice(element) &&
          painted(element),
      ))
  )
}

function hasMeaningfulVisualization(block: Element): boolean {
  const leaves = block.querySelectorAll(
    'tbody tr, .tabular-nums.text-2xl, [role="progressbar"], svg[role="img"][aria-label], .recharts-line-curve, .recharts-area-area, .recharts-bar-rectangle path, .recharts-pie-sector path',
  )
  return Array.from(leaves).some(function hasData(element) {
    if (
      !painted(element) ||
      errorNotice(element) ||
      element.querySelector('[data-genui-unavailable]')
    )
      return false
    if (element instanceof SVGGeometryElement) {
      try {
        return element.getTotalLength() > 1
      } catch {
        return false
      }
    }
    if (element instanceof SVGSVGElement)
      return !!element.querySelector(
        'path, line, circle, rect, polyline, polygon, text',
      )
    if (element.getAttribute('role') === 'progressbar')
      return Number.isFinite(Number(element.getAttribute('aria-valuenow')))
    const content = element.textContent?.trim() ?? ''
    return (
      !!content &&
      !/^(?:[—–-]|n\/a|null|undefined|nan|no data|loading|not available|(?:value )?unavailable|[a-z]+ error)$/i.test(
        content,
      )
    )
  })
}

function hasEnabledControl(block: Element): boolean {
  return Array.from(
    block.querySelectorAll(
      'input:not([type="hidden"]), textarea, select, button, [role="slider"], [role="switch"], [role="combobox"]',
    ),
  ).some(function isUsable(element) {
    if (
      !painted(element) ||
      element.matches(
        ':disabled, [readonly], [aria-disabled="true"], [data-disabled]',
      )
    )
      return false
    if (element instanceof HTMLInputElement && element.type === 'range')
      return (
        Number(element.max) > Number(element.min) &&
        Number.isFinite(element.valueAsNumber)
      )
    if (element instanceof HTMLSelectElement) return element.options.length > 0
    return true
  })
}

function measurePaint() {
  const now = performance.now() - startedAt
  for (const block of container.querySelectorAll(BLOCK_SELECTOR)) {
    if (
      block.getAttribute('data-genui-block-status') === 'fallback' ||
      block.querySelector(FALLBACK_SELECTOR)
    )
      continue
    if (timing.firstRenderedComponentMs === null && hasRenderedComponent(block))
      timing.firstRenderedComponentMs = now
    if (!hasMeaningfulVisualization(block)) continue
    if (timing.firstMeaningfulVisualizationMs === null) {
      timing.firstMeaningfulVisualizationMs = now
      timing.firstMeaningfulPrefixChars = text.length
    }
    if (hasEnabledControl(block)) timing.firstUsableInteractionMs ??= now
  }
}

function queuePaintMeasurement() {
  if (paintedFrame || Object.values(timing).every((value) => value !== null))
    return
  paintedFrame = requestAnimationFrame(function waitForPaint() {
    paintedFrame = requestAnimationFrame(function checkVisible() {
      paintedFrame = 0
      measurePaint()
    })
  })
}

const observer = new MutationObserver(queuePaintMeasurement)
observer.observe(container, {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: [
    'class',
    'd',
    'width',
    'height',
    'disabled',
    'aria-disabled',
    'aria-valuenow',
    'data-genui-block-status',
  ],
})

useGenUIStore.getState().setEnabled(true)
useGenUIStore.getState().setUserEnabled(true)

function render(streaming: boolean) {
  flushSync(function updateAnswer() {
    root.render(
      <AssistantAnswer
        parts={parts}
        answerIndexes={answerIndexes}
        streaming={streaming}
        blockRemoteImages
        legacyPatchForEvaluation={
          !new URLSearchParams(location.search).has('live')
        }
      />,
    )
  })
}

Object.assign(window, {
  genuiEval: {
    start() {
      startedAt = performance.now()
    },
    push(delta: string, newPart = false) {
      text += delta
      if (newPart) {
        answerIndexes.add(parts.length)
        parts.push({ type: 'text', text: delta })
      } else {
        const last = parts.length - 1
        parts[last] = { type: 'text', text: parts[last]!.text + delta }
      }
      render(true)
    },
    finish() {
      endedAt = performance.now() - startedAt
      render(false)
    },
    async ensureMarkup() {
      // A final screenshot should not capture LazyMarkdown's temporary
      // whitespace fallback. Do not await this before the stream starts.
      await import('@/components/prompt-kit/markdown')
    },
    blockOutcomes,
    stats() {
      return {
        ...timing,
        firstVisibleMs: timing.firstRenderedComponentMs,
        streamEndedMs: endedAt,
      }
    },
  },
})
