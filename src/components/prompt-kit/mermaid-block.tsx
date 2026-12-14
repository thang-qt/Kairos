import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import { cn } from '@/lib/utils'
import {
  Add01Icon,
  Cancel01Icon,
  Copy01Icon,
  FullScreenIcon,
  MinusSignIcon,
  SourceCodeIcon,
  Tick02Icon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { Button } from '@/components/ui/button'
import {
  DialogClose,
  DialogContent,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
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

const FIT_ZOOM = 100
const MIN_ZOOM = 25
const MAX_ZOOM = 400
const ZOOM_STEP = 25

function MermaidZoomControls({
  zoom,
  onZoomChange,
}: {
  zoom: number
  onZoomChange: (zoom: number) => void
}) {
  function zoomOut() {
    onZoomChange(Math.max(MIN_ZOOM, zoom - ZOOM_STEP))
  }

  function zoomIn() {
    onZoomChange(Math.min(MAX_ZOOM, zoom + ZOOM_STEP))
  }

  function resetZoom() {
    onZoomChange(FIT_ZOOM)
  }

  return (
    <div
      role="group"
      aria-label="Diagram zoom"
      className="flex items-center [&>button]:pointer-coarse:min-h-11 [&>button]:pointer-coarse:min-w-11"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom out"
        title="Zoom out"
        onClick={zoomOut}
        disabled={zoom === MIN_ZOOM}
      >
        <HugeiconsIcon
          aria-hidden="true"
          icon={MinusSignIcon}
          size={20}
          strokeWidth={1.5}
        />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="min-w-12 px-1 tabular-nums"
        aria-label={`Reset diagram zoom, current zoom ${zoom}%`}
        title="Reset zoom"
        onClick={resetZoom}
      >
        {zoom}%
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom in"
        title="Zoom in"
        onClick={zoomIn}
        disabled={zoom === MAX_ZOOM}
      >
        <HugeiconsIcon
          aria-hidden="true"
          icon={Add01Icon}
          size={20}
          strokeWidth={1.5}
        />
      </Button>
    </div>
  )
}

function MermaidViewport({
  image,
  zoom,
  onZoomChange,
  expanded = false,
}: {
  image: DiagramImage
  zoom: number
  onZoomChange: (zoom: number) => void
  expanded?: boolean
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const wheelAnchor = useRef<{
    x: number
    y: number
    u: number
    v: number
  } | null>(null)
  const drag = useRef<{
    id: number
    x: number
    y: number
    left: number
    top: number
  } | null>(null)
  const [dragging, setDragging] = useState(false)
  const scale = zoom / FIT_ZOOM
  const aspectRatio = image.width / image.height

  useLayoutEffect(
    function enableWheelZoom() {
      const viewport = viewportRef.current
      if (!viewport) return

      function handleWheel(event: WheelEvent) {
        const diagram = imageRef.current
        if (
          !diagram ||
          (!expanded && !event.ctrlKey && !event.metaKey) ||
          !event.deltaY
        )
          return

        event.preventDefault()
        const nextZoom = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, zoom - Math.sign(event.deltaY) * ZOOM_STEP),
        )
        if (nextZoom === zoom) return

        const bounds = diagram.getBoundingClientRect()
        if (bounds.width && bounds.height) {
          wheelAnchor.current = {
            x: event.clientX,
            y: event.clientY,
            u: (event.clientX - bounds.left) / bounds.width,
            v: (event.clientY - bounds.top) / bounds.height,
          }
        }
        onZoomChange(nextZoom)
      }

      viewport.addEventListener('wheel', handleWheel, { passive: false })
      return function disableWheelZoom() {
        viewport.removeEventListener('wheel', handleWheel)
      }
    },
    [expanded, onZoomChange, zoom],
  )

  useLayoutEffect(
    function keepWheelPosition() {
      const anchor = wheelAnchor.current
      wheelAnchor.current = null
      const viewport = viewportRef.current
      const diagram = imageRef.current
      if (!anchor || !viewport || !diagram) return

      const bounds = diagram.getBoundingClientRect()
      viewport.scrollLeft += bounds.left + anchor.u * bounds.width - anchor.x
      viewport.scrollTop += bounds.top + anchor.v * bounds.height - anchor.y
    },
    [zoom],
  )

  function startPan(event: PointerEvent<HTMLDivElement>) {
    const viewport = viewportRef.current
    if (!viewport || event.pointerType !== 'mouse' || event.button !== 0) return
    if (
      viewport.scrollWidth <= viewport.clientWidth &&
      viewport.scrollHeight <= viewport.clientHeight
    )
      return

    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: viewport.scrollLeft,
      top: viewport.scrollTop,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const viewport = viewportRef.current
    const start = drag.current
    if (!viewport || !start || start.id !== event.pointerId) return

    viewport.scrollLeft = start.left + start.x - event.clientX
    viewport.scrollTop = start.top + start.y - event.clientY
  }

  function endPan(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
  }

  return (
    <div
      ref={viewportRef}
      aria-label={expanded ? 'Diagram viewport' : 'Inline diagram viewport'}
      role="region"
      tabIndex={0}
      className={cn(
        'overflow-auto focus-visible:outline-primary-400 focus-visible:-outline-offset-2',
        expanded
          ? 'min-h-0 flex-1 overscroll-contain [container-type:size]'
          : '[container-type:inline-size]',
      )}
    >
      <div
        className={cn(
          'flex w-max min-w-full select-none',
          expanded && 'min-h-full p-4',
          dragging ? 'cursor-grabbing' : 'cursor-grab',
        )}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onLostPointerCapture={endPan}
      >
        <img
          ref={imageRef}
          alt={image.alt}
          className="m-auto block h-auto max-w-none shrink-0"
          decoding="async"
          draggable={false}
          height={image.height}
          src={image.url}
          width={image.width}
          style={
            {
              '--diagram-scale': scale,
              width: expanded
                ? `calc(min(100cqw - 2rem, (100cqh - 2rem) * ${aspectRatio}) * var(--diagram-scale))`
                : `calc(min(${image.width}px, 100cqw) * var(--diagram-scale))`,
            } as CSSProperties
          }
        />
      </div>
    </div>
  )
}

function MermaidViewer({ image }: { image: DiagramImage }) {
  const [zoom, setZoom] = useState(FIT_ZOOM)

  return (
    <DialogRoot
      onOpenChange={function resetOnOpen(open) {
        if (open) setZoom(FIT_ZOOM)
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-primary-600 hover:bg-transparent hover:text-primary-950"
          />
        }
        aria-label="Expand Mermaid diagram"
        title="Expand Mermaid diagram"
      >
        <HugeiconsIcon
          aria-hidden="true"
          icon={FullScreenIcon}
          size={20}
          strokeWidth={1.5}
        />
      </DialogTrigger>
      <DialogContent
        viewportClassName="mermaid-viewer-viewport pointer-events-none fixed inset-x-0 top-0 z-50 flex h-dvh items-center justify-center"
        className="pointer-events-auto relative inset-auto flex h-full min-h-0 max-h-[85dvh] w-full max-w-7xl translate-x-0 translate-y-0 flex-col overflow-hidden"
      >
        <DialogTitle className="sr-only">Mermaid diagram</DialogTitle>
        <div className="flex shrink-0 items-center justify-end gap-0.5 px-2 pt-2">
          <MermaidZoomControls zoom={zoom} onZoomChange={setZoom} />
          <DialogClose
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="pointer-coarse:size-11"
              />
            }
            aria-label="Close Mermaid viewer"
            title="Close Mermaid viewer"
          >
            <HugeiconsIcon
              aria-hidden="true"
              icon={Cancel01Icon}
              size={20}
              strokeWidth={1.5}
            />
          </DialogClose>
        </div>
        <MermaidViewport
          image={image}
          zoom={zoom}
          onZoomChange={setZoom}
          expanded
        />
      </DialogContent>
    </DialogRoot>
  )
}

function MermaidBlock({ source }: { source: string }) {
  const theme = useResolvedTheme()
  const [showSource, setShowSource] = useState(false)
  const [inlineZoom, setInlineZoom] = useState(FIT_ZOOM)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  )

  useEffect(
    function resetCopyFeedback() {
      if (copyStatus === 'idle') return
      const timeout = window.setTimeout(function resetCopyStatus() {
        setCopyStatus('idle')
      }, 1600)
      return () => window.clearTimeout(timeout)
    },
    [copyStatus],
  )

  async function copySource() {
    try {
      await navigator.clipboard.writeText(source)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  function toggleSource() {
    setShowSource(!showSource)
  }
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
    <figure className="group/mermaid relative min-w-0 rounded-lg border border-primary-200 p-3">
      <div
        aria-label="Mermaid diagram controls"
        role="group"
        className="mb-2 flex flex-wrap items-center justify-end gap-0.5 transition-opacity motion-reduce:transition-none pointer-fine:pointer-events-none pointer-fine:absolute pointer-fine:end-2 pointer-fine:top-2 pointer-fine:z-10 pointer-fine:mb-0 pointer-fine:opacity-0 pointer-fine:group-hover/mermaid:pointer-events-auto pointer-fine:group-hover/mermaid:opacity-100 pointer-fine:group-focus-within/mermaid:pointer-events-auto pointer-fine:group-focus-within/mermaid:opacity-100"
      >
        {showSource ? null : <MermaidViewer image={image} />}
        <Button
          aria-label="Copy Mermaid source"
          title={copyStatus === 'copied' ? 'Copied' : 'Copy Mermaid source'}
          variant="ghost"
          className="text-primary-600 hover:bg-transparent hover:text-primary-950"
          size="icon-sm"
          onClick={copySource}
        >
          <HugeiconsIcon
            aria-hidden="true"
            icon={copyStatus === 'copied' ? Tick02Icon : Copy01Icon}
            size={20}
            strokeWidth={1.5}
          />
        </Button>
        <Button
          aria-label="Show Mermaid source"
          aria-pressed={showSource}
          title={showSource ? 'Show diagram' : 'Show Mermaid source'}
          variant="ghost"
          className="text-primary-600 hover:bg-transparent hover:text-primary-950"
          size="icon-sm"
          onClick={toggleSource}
        >
          <HugeiconsIcon
            aria-hidden="true"
            icon={showSource ? ViewIcon : SourceCodeIcon}
            size={20}
            strokeWidth={1.5}
          />
        </Button>
      </div>
      <span className="sr-only" role="status">
        {copyStatus === 'copied'
          ? 'Mermaid source copied.'
          : copyStatus === 'failed'
            ? 'Could not copy Mermaid source.'
            : ''}
      </span>
      {showSource ? (
        <CodeBlock content={source} language="mermaid" hideHeader />
      ) : (
        <MermaidViewport
          image={image}
          zoom={inlineZoom}
          onZoomChange={setInlineZoom}
        />
      )}
    </figure>
  )
}

export { MermaidBlock }
