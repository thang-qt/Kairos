import {
  Children,
  Suspense,
  createContext,
  isValidElement,
  lazy,
  memo,
  useContext,
  useMemo,
} from 'react'
import { createMathPlugin } from '@streamdown/math'
import 'katex/dist/katex.min.css'
import { Streamdown } from 'streamdown'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { CodeBlock } from './code-block'
import { remarkMathWithBoundaries } from './remark-math-with-boundaries'
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/utils'

const MermaidBlock = lazy(async function loadMermaidBlock() {
  const module = await import('./mermaid-block')
  return { default: module.MermaidBlock }
})

const MarkdownStreamingContext = createContext(false)
const READY_MERMAID_LANGUAGE = 'kairosmermaidready'

export type MarkdownProps = {
  children: string
  id?: string
  className?: string
  components?: Record<string, React.ComponentType<any>>
  blockRemoteImages?: boolean
  streaming?: boolean
}

function extractLanguage(className?: string): string {
  if (!className) return 'text'
  const match = className.match(/language-(\w+)/)
  return match ? match[1] : 'text'
}

function textFromNode(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textFromNode).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return textFromNode(node.props.children)
  }
  return ''
}

function codePropsFromPreChildren(
  children: ReactNode,
): ComponentProps<'code'> | null {
  const child = Children.toArray(children)[0]
  if (!isValidElement<ComponentProps<'code'>>(child)) return null
  return child.props
}

function backtickRunLength(markdown: string, start: number): number {
  let end = start
  while (markdown[end] === '`') end += 1
  return end - start
}

function findClosingBackticks(
  markdown: string,
  start: number,
  runLength: number,
): number {
  let cursor = start

  while (cursor < markdown.length) {
    const next = markdown.indexOf('`', cursor)
    if (next === -1) return -1
    if (backtickRunLength(markdown, next) === runLength) return next
    cursor = next + 1
  }

  return -1
}

function findLatexMathClose(
  markdown: string,
  delimiter: '\\)' | '\\]',
  start: number,
): number {
  let cursor = start

  while (cursor < markdown.length) {
    const next = markdown.indexOf(delimiter, cursor)
    if (next === -1) return -1
    if (next === 0 || markdown[next - 1] !== '\\') return next
    cursor = next + delimiter.length
  }

  return -1
}

function normalizeLatexMathDelimiters(markdown: string): string {
  let normalized = ''
  let cursor = 0

  while (cursor < markdown.length) {
    if (markdown[cursor] === '`') {
      const runLength = backtickRunLength(markdown, cursor)
      const close = findClosingBackticks(
        markdown,
        cursor + runLength,
        runLength,
      )

      if (close === -1) {
        normalized += markdown.slice(cursor)
        break
      }

      const end = close + runLength
      normalized += markdown.slice(cursor, end)
      cursor = end
      continue
    }

    const opening = markdown.slice(cursor, cursor + 2)
    if (
      (opening === '\\(' || opening === '\\[') &&
      (cursor === 0 || markdown[cursor - 1] !== '\\')
    ) {
      const closing = opening === '\\(' ? '\\)' : '\\]'
      const close = findLatexMathClose(markdown, closing, cursor + 2)

      if (close !== -1) {
        const marker = opening === '\\(' ? '$' : '$$'
        normalized += `${marker}${markdown.slice(cursor + 2, close)}${marker}`
        cursor = close + 2
        continue
      }
    }

    normalized += markdown[cursor]
    cursor += 1
  }

  return normalized
}

type MarkdownNode = {
  type: string
  lang?: string | null
  position?: {
    start: { offset?: number }
    end: { offset?: number }
  }
  children?: Array<MarkdownNode>
}

function prepareMarkdown(markdown: string, streaming: boolean): string {
  const codeRanges: Array<{ start: number; end: number; lang?: string }> = []
  const closingFences = new WeakMap<object, number>()

  // Read real fence tokens before Streamdown's incomplete Markdown repair.
  // At a closing marker, mdast's code node is one above its buffered fragment.
  const parsed = fromMarkdown(markdown, {
    mdastExtensions: [
      {
        enter: {
          codeFencedFence(token) {
            const fragment = this.stack.at(-1)
            const code = this.stack.at(-2)
            const end = token.end.offset
            if (
              fragment?.type === 'fragment' &&
              code?.type === 'code' &&
              end !== undefined
            ) {
              closingFences.set(code, end)
            }
          },
        },
      },
    ],
  })

  function collectCodeRanges(node: MarkdownNode): void {
    if (node.type === 'code' || node.type === 'inlineCode') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined) {
        const fenceEnd = closingFences.get(node)
        // A marker at the end of the last streamed line could still acquire
        // trailing non-whitespace. Wait for its newline or for the stream to end.
        const closed =
          fenceEnd !== undefined &&
          (!streaming ||
            markdown[fenceEnd] === '\n' ||
            markdown[fenceEnd] === '\r')
        const label = node.lang?.toLowerCase()
        let lang: string | undefined
        if (label === 'mermaid' && closed) lang = READY_MERMAID_LANGUAGE
        // Only the parser, not Markdown input, can set the ready marker.
        if (label === READY_MERMAID_LANGUAGE) lang = 'text'
        codeRanges.push({ start, end, lang })
      }
      return
    }
    node.children?.forEach(collectCodeRanges)
  }

  collectCodeRanges(parsed)
  let result = ''
  let cursor = 0
  for (const range of codeRanges) {
    result += normalizeLatexMathDelimiters(markdown.slice(cursor, range.start))
    const code = markdown.slice(range.start, range.end)
    // Change the Markdown language label only; do not touch copyable source.
    result += range.lang
      ? code.replace(/^([`~]{3,}[ \t]*)[^ \t\r\n]+/, '$1' + range.lang)
      : code
    cursor = range.end
  }
  return result + normalizeLatexMathDelimiters(markdown.slice(cursor))
}

const INITIAL_COMPONENTS: Record<string, React.ComponentType<any>> = {
  code: function CodeComponent({ children }) {
    return (
      <code className="rounded border border-primary-200 bg-primary-100 px-1.5 py-1 font-mono text-sm text-primary-900">
        {children}
      </code>
    )
  },
  h1: function H1Component({ children }) {
    return (
      <h1 className="text-xl font-medium text-primary-950 text-balance">
        {children}
      </h1>
    )
  },
  h2: function H2Component({ children }) {
    return (
      <h2 className="text-lg font-medium text-primary-900 text-balance">
        {children}
      </h2>
    )
  },
  h3: function H3Component({ children }) {
    return (
      <h3 className="font-medium text-primary-900 text-balance">{children}</h3>
    )
  },
  p: function PComponent({ children }) {
    return (
      <p className="text-primary-950 text-pretty leading-relaxed">{children}</p>
    )
  },
  ul: function UlComponent({ children }) {
    return (
      <ul className="ml-4 list-disc text-primary-950 marker:text-primary-400">
        {children}
      </ul>
    )
  },
  ol: function OlComponent({ children }) {
    return (
      <ol className="ml-4 list-decimal text-primary-950 marker:text-primary-500">
        {children}
      </ol>
    )
  },
  li: function LiComponent({ children }) {
    return <li className="leading-relaxed">{children}</li>
  },
  a: function AComponent({ children, href }) {
    return (
      <a
        href={href}
        className="text-primary-950 underline decoration-primary-300 underline-offset-4 transition-colors hover:text-primary-950 hover:decoration-primary-500"
        target="_blank"
        rel="noopener noreferrer"
      >
        {children}
      </a>
    )
  },
  blockquote: function BlockquoteComponent({ children }) {
    return (
      <blockquote className="border-l-2 border-primary-300 pl-4 text-primary-900 italic">
        {children}
      </blockquote>
    )
  },
  strong: function StrongComponent({ children }) {
    return <strong className="font-medium text-primary-950">{children}</strong>
  },
  em: function EmComponent({ children }) {
    return <em className="italic text-primary-950">{children}</em>
  },
  hr: function HrComponent() {
    return <hr className="my-3 border-primary-200" />
  },
  table: function TableComponent({ children }) {
    return (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    )
  },
  thead: function TheadComponent({ children }) {
    return (
      <thead className="border-b border-primary-200 bg-primary-50">
        {children}
      </thead>
    )
  },
  tbody: function TbodyComponent({ children }) {
    return <tbody className="divide-y divide-primary-100">{children}</tbody>
  },
  tr: function TrComponent({ children }) {
    return (
      <tr className="transition-colors hover:bg-primary-50/50">{children}</tr>
    )
  },
  th: function ThComponent({ children }) {
    return (
      <th className="px-3 py-2 text-left font-medium text-primary-950">
        {children}
      </th>
    )
  },
  td: function TdComponent({ children }) {
    return <td className="px-3 py-2 text-primary-950">{children}</td>
  },
}

const STREAMDOWN_PLUGINS = {
  math: {
    ...createMathPlugin(),
    remarkPlugin: remarkMathWithBoundaries,
  },
}

function ImportedImage({ alt }: { alt?: string }) {
  return (
    <span className="text-pretty text-sm text-primary-500">
      [External image blocked{alt ? `: ${alt}` : ''}]
    </span>
  )
}

const SAFE_COMPONENTS = { ...INITIAL_COMPONENTS, img: ImportedImage }

function MarkdownPre({ children }: { children?: ReactNode }) {
  const streaming = useContext(MarkdownStreamingContext)
  const codeProps = codePropsFromPreChildren(children)
  if (!codeProps) return <pre>{children}</pre>

  const content = textFromNode(codeProps.children)
  const language = extractLanguage(codeProps.className)
  const renderMermaid =
    codeProps.className
      ?.split(/\s+/)
      .includes('language-' + READY_MERMAID_LANGUAGE) === true
  const code = (
    <CodeBlock
      content={content}
      language={renderMermaid ? 'mermaid' : language}
      className="w-full"
      streaming={streaming && !renderMermaid}
    />
  )
  if (!renderMermaid) return code
  return (
    <Suspense fallback={code}>
      <MermaidBlock source={content} />
    </Suspense>
  )
}

function MarkdownComponent({
  children,
  className,
  components = INITIAL_COMPONENTS,
  blockRemoteImages = false,
  streaming = false,
}: MarkdownProps) {
  const markdownComponents = useMemo(() => {
    return {
      // Markdown can contain generated or imported URLs. Keep images on the
      // dedicated attachment path so rendering text never starts a request.
      ...(blockRemoteImages
        ? SAFE_COMPONENTS
        : { ...components, img: ImportedImage }),
      pre: components.pre ?? MarkdownPre,
    }
  }, [blockRemoteImages, components])

  return (
    <MarkdownStreamingContext.Provider value={streaming}>
      <Streamdown
        className={cn('flex flex-col gap-2', className)}
        components={markdownComponents}
        isAnimating={streaming}
        plugins={STREAMDOWN_PLUGINS}
      >
        {prepareMarkdown(children, streaming)}
      </Streamdown>
    </MarkdownStreamingContext.Provider>
  )
}

const Markdown = memo(MarkdownComponent)
Markdown.displayName = 'Markdown'

export { Markdown }
