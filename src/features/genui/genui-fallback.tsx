import type { Spec } from '@json-render/core'

const MAX_RECOVERY_NODES = 80
const MAX_SECTIONS = 6
const MAX_ROWS = 20
const MAX_COLUMNS = 6
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

type Cell = string | number | boolean | null
type Section =
  | { kind: 'text'; key: string; text: string }
  | {
      kind: 'table'
      key: string
      labels: Array<string>
      rows: Array<Array<Cell>>
      truncated: boolean
    }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asLabel(value: unknown): string | null {
  return typeof value === 'string' && value.trim() && value.length <= 280
    ? value
    : null
}

function isCell(value: unknown): value is Cell {
  return (
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' && value.length <= 280)
  )
}

function chartTable(
  type: string,
  key: string,
  props: Record<string, unknown>,
): Section | null {
  if (!Array.isArray(props.data) || props.data.length === 0) return null
  if (
    !['LineChart', 'AreaChart', 'BarChart', 'PieChart', 'Table'].includes(type)
  )
    return null

  const columns =
    type === 'PieChart'
      ? [props.nameKey, props.valueKey]
      : type === 'Table'
        ? Array.isArray(props.columns) && props.columns.length <= MAX_COLUMNS
          ? props.columns.map((column: unknown) =>
              isRecord(column) ? column.key : undefined,
            )
          : []
        : Array.isArray(props.series) && props.series.length < MAX_COLUMNS
          ? [
              props.xKey,
              ...props.series.map((series: unknown) =>
                isRecord(series) ? series.key : undefined,
              ),
            ]
          : []
  const keys = columns.filter(
    (name): name is string =>
      typeof name === 'string' &&
      !!asLabel(name) &&
      !name.startsWith('$') &&
      !UNSAFE_KEYS.has(name),
  )
  if (
    keys.length !== columns.length ||
    keys.length < 2 ||
    new Set(keys).size !== keys.length
  )
    return null

  const rows: Array<Array<Cell>> = []
  for (const entry of props.data.slice(0, MAX_ROWS)) {
    if (!isRecord(entry)) return null
    const values = keys.map((name) =>
      Object.hasOwn(entry, name) ? entry[name] : undefined,
    )
    if (!values.every(isCell)) return null
    rows.push(values)
  }
  return {
    kind: 'table',
    key,
    labels: keys,
    rows,
    truncated: props.data.length > MAX_ROWS,
  }
}

function recoverSections(spec: Spec): Array<Section> {
  const sections: Array<Section> = []
  const seen = new Set<string>()
  let remaining = MAX_RECOVERY_NODES
  function visit(key: unknown, depth: number): void {
    if (
      remaining-- <= 0 ||
      depth > 24 ||
      sections.length >= MAX_SECTIONS ||
      typeof key !== 'string' ||
      seen.has(key) ||
      !Object.hasOwn(spec.elements, key)
    )
      return
    seen.add(key)
    const node = spec.elements[key]
    if (!node || node.visible !== undefined || node.repeat !== undefined) return
    const props = node.props
    if (isRecord(props)) {
      const table = chartTable(node.type, key, props)
      const label = ['Text', 'Heading'].includes(node.type)
        ? asLabel(props.content)
        : null
      if (table) sections.push(table)
      else if (label) sections.push({ kind: 'text', key, text: label })
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (remaining <= 0 || sections.length >= MAX_SECTIONS) break
        visit(child, depth + 1)
      }
    }
  }
  if (spec.elements) visit(spec.root, 0)
  return sections
}

/** Deliberately reads only literal content on reachable unconditional nodes.
 * Do not resolve directives, display computed results, or mount controls here.
 */
export function GenUIFallback({ spec }: { spec: Spec | null }) {
  const sections = spec ? recoverSections(spec) : []
  return (
    <div
      data-genui-fallback
      className="space-y-2 px-3 py-2 text-sm text-primary-700"
    >
      <p role="status">
        {sections.length
          ? 'The interactive view is unavailable. The content below is read-only.'
          : 'The interactive view is unavailable. No reliable static preview could be shown.'}
      </p>
      {sections.map((section) =>
        section.kind === 'text' ? (
          <p key={section.key}>{section.text}</p>
        ) : (
          <div key={section.key} className="overflow-x-auto">
            <table className="text-left tabular-nums">
              <caption className="text-left">
                {section.truncated
                  ? 'First 20 rows of the supplied data'
                  : 'Supplied data'}
              </caption>
              <thead>
                <tr>
                  {section.labels.map((label) => (
                    <th
                      key={label}
                      scope="col"
                      className="px-2 py-1 font-medium"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.rows.map((row, index) => (
                  <tr key={index}>
                    {row.map((value, field) => (
                      <td key={section.labels[field]} className="px-2 py-1">
                        {value === null ? 'Not provided' : String(value)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </div>
  )
}
