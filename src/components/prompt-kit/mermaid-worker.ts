import { render } from 'pele'
import { MERMAID_LIMITS } from './mermaid-limits'

type Request = {
  source: string
  palette: Record<string, string>
}

self.onmessage = function renderDiagram({ data }: MessageEvent<Request>) {
  try {
    const { source, palette } = data
    const diagram = render(source, {
      links: false,
      images: false,
      ...MERMAID_LIMITS,
    })
    if (
      !diagram.svg.startsWith('<svg ') ||
      diagram.width < 1 ||
      diagram.height < 1 ||
      diagram.width > 8_192 ||
      diagram.height > 8_192 ||
      !Number.isFinite(diagram.width) ||
      !Number.isFinite(diagram.height)
    ) {
      self.postMessage(null)
      return
    }

    // An SVG loaded as an image can't inherit the chat's theme variables.
    // These values come only from the application's palette, not the diagram.
    const colors = Object.entries(palette)
      .filter(function isPaletteColor([token, color]) {
        return (
          /^--pele-[a-z-]+$/.test(token) &&
          /^(?:#[0-9a-f]{3,8}|(?:oklch|lab|rgb|hsl)\([\d .,%+/-]+\))$/i.test(
            color,
          )
        )
      })
      .map(function toDeclaration([token, color]) {
        return `${token}:${color};`
      })
      .join('')
    const svg = diagram.svg.replace(/^<svg [^>]*>/, function addPalette(root) {
      return root + '<style>:root{' + colors + '}</style>'
    })
    self.postMessage({
      url: `data:image/svg+xml,${encodeURIComponent(svg)}`,
      width: Math.ceil(diagram.width),
      height: Math.ceil(diagram.height),
      alt: `Mermaid ${diagram.type} diagram`,
    })
  } catch {
    self.postMessage(null)
  }
}
