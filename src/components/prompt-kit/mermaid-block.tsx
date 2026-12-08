import { useEffect, useState } from 'react'
import { useResolvedTheme } from '@/app/preferences/app-preferences'
import { CodeBlock } from './code-block'
import { MERMAID_LIMITS } from './mermaid-limits'

type DiagramImage = {
  url: string
  width: number
  height: number
  alt: string
}

type DiagramJob = {
  run: () => void
}

const queue: Array<DiagramJob> = []
let active = 0
const MAX_WORKERS = 2
const MAX_PENDING = 24
const TIMEOUT_MS = 2_500
const PALETTE = {
  '--pele-bg': '50',
  '--pele-fg': '950',
  '--pele-line': '700',
  '--pele-muted': '600',
  '--pele-surface': '100',
  '--pele-surface-alt': '200',
  '--pele-border': '400',
  '--pele-accent': '700',
}

function startNextJob() {
  if (active >= MAX_WORKERS) return
  const job = queue.shift()
  if (!job) return
  active += 1
  job.run()
}

function scheduleDiagram(
  source: string,
  receive: (image: DiagramImage | null) => void,
) {
  let worker: Worker | null = null
  let timer: number | undefined
  let running = false
  function finish() {
    window.clearTimeout(timer)
    worker?.terminate()
    worker = null
    if (!running) return
    running = false
    active -= 1
    startNextJob()
  }

  const job: DiagramJob = {
    run: function renderInWorker() {
      running = true
      try {
        worker = new Worker(new URL('./mermaid-worker.ts', import.meta.url), {
          type: 'module',
        })
        function complete(result: DiagramImage | null) {
          finish()
          receive(result)
        }
        worker.onmessage = function handleWorkerResult(
          event: MessageEvent<DiagramImage | null>,
        ) {
          complete(event.data)
        }
        worker.onerror = function handleWorkerError() {
          complete(null)
        }
        timer = window.setTimeout(function stopWorker() {
          complete(null)
        }, TIMEOUT_MS)
        const styles = getComputedStyle(document.documentElement)
        const palette = Object.fromEntries(
          Object.entries(PALETTE).map(function readToken([key, shade]) {
            return [
              key,
              styles.getPropertyValue(`--theme-primary-${shade}`).trim(),
            ]
          }),
        )
        worker.postMessage({ source, palette })
      } catch {
        finish()
        receive(null)
      }
    },
  }
  if (queue.length >= MAX_PENDING) {
    receive(null)
  } else {
    queue.push(job)
    startNextJob()
  }

  return function cancelDiagram() {
    const pending = queue.indexOf(job)
    if (pending !== -1) queue.splice(pending, 1)
    finish()
  }
}

function MermaidBlock({ source }: { source: string }) {
  const theme = useResolvedTheme()
  const [rendered, setRendered] = useState<{
    source: string
    theme: string
    image: DiagramImage | null
  } | null>(null)
  const exceedsLimit = source.length > MERMAID_LIMITS.limit
  useEffect(
    function renderDiagram() {
      if (exceedsLimit) return
      return scheduleDiagram(source, function showDiagram(image) {
        setRendered({ source, theme, image })
      })
    },
    [source, theme, exceedsLimit],
  )

  const result =
    rendered?.source === source && rendered.theme === theme ? rendered : null
  const image = result?.image
  const code = <CodeBlock content={source} language="mermaid" />
  if (!image) {
    return (
      <div className="min-w-0">
        {exceedsLimit || result ? (
          <p className="mb-1 text-sm text-primary-700">
            Diagram could not be rendered. Source is shown below.
          </p>
        ) : null}
        {code}
      </div>
    )
  }

  return (
    <figure className="min-w-0 rounded-lg border border-primary-200 p-3">
      <img
        alt={image.alt}
        className="mx-auto block h-auto max-w-full"
        decoding="async"
        height={image.height}
        src={image.url}
        width={image.width}
      />
      <details className="mt-2 min-w-0 text-sm text-primary-700">
        <summary className="mb-2 cursor-pointer">Mermaid source</summary>
        {code}
      </details>
    </figure>
  )
}

export { MermaidBlock }
