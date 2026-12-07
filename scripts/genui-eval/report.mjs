#!/usr/bin/env node
/**
 * GenUI eval report — renders scores.json as markdown, worst results first.
 *
 * Prints to stdout so CI logs and PR comments can pipe it, and writes report.md
 * when `--out` is given. Offline, no dependencies.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import {
  EXIT_OK,
  EXIT_USAGE,
  REPO_ROOT,
  fail,
  formatMean,
  formatMs,
  formatRatio,
  isDirectory,
  parseCliArgs,
  readJsonFile,
  relativeTo,
} from './lib/common.mjs'

async function main() {
  const { flags, positional } = parseCliArgs(process.argv.slice(2))
  if (flags.help === true) {
    printUsage()
    process.exit(EXIT_OK)
  }
  const target = positional[0]
  if (!target) {
    fail(
      'missing scores.json\nUsage: node scripts/genui-eval/report.mjs <scores.json> [--out report.md]',
    )
  }
  const scoresPath = await resolveScoresPath(path.resolve(target))
  const scores = await readJsonFile(scoresPath).catch(function onError(error) {
    fail(`cannot read ${scoresPath}: ${error.message}`)
  })
  if (!scores || !Array.isArray(scores.records)) {
    fail(`${scoresPath} is not a scores.json from score.mjs`)
  }

  const markdown = renderReport(scores, scoresPath)
  process.stdout.write(markdown)
  if (typeof flags.out === 'string') {
    const outPath = path.resolve(flags.out)
    await mkdir(path.dirname(outPath), { recursive: true })
    await writeFile(outPath, markdown, 'utf8')
    process.stderr.write(
      `genui-eval report: wrote ${relativeTo(REPO_ROOT, outPath)}\n`,
    )
  }
  process.exit(EXIT_OK)
}

async function resolveScoresPath(target) {
  if (!(await isDirectory(target))) return target
  return path.join(target, 'scores.json')
}

function renderReport(scores, scoresPath) {
  const records = scores.records.slice().sort(worstFirst)
  const { summary } = scores
  const lines = []

  lines.push('# GenUI eval report')
  lines.push('')
  lines.push(
    `- scored: \`${scoresPath ? relativeTo(REPO_ROOT, scoresPath) : 'scores.json'}\` (${scores.scoredAt ?? 'unknown time'})`,
  )
  lines.push(`- model: \`${firstModel(records)}\``)
  lines.push(`- prompts: \`${scores.promptsFile}\``)
  lines.push(
    `- parser replica: \`${scores.parser?.source ?? 'split-spec-text.ts'}\` (depth ≤ ${scores.parser?.limits?.maxSpecDepth ?? 24}, elements ≤ ${scores.parser?.limits?.maxElements ?? 400}, expanded ≤ ${scores.parser?.limits?.maxExpandedNodes ?? 5000})`,
  )
  lines.push('')
  lines.push(
    `**Gate: ${summary.invalidRecords === 0 ? 'PASS' : 'FAIL'}** — ` +
      `${summary.validRecords}/${summary.records} answers clean, ` +
      `${summary.validBlocks}/${summary.blocks} blocks renderable ` +
      `(${percent(summary.validBlockRate)}), ` +
      `${summary.textOnlyViolations}/${summary.textOnlyPrompts} text-only prompts violated, ` +
      `${summary.errors} error(s), ${summary.warnings} warning(s).`,
  )
  lines.push('')

  lines.push('## By category')
  lines.push('')
  lines.push(
    '| category | prompts | valid block rate | mean blocks | mean elements | text-only violations | errors |',
  )
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const [name, bucket] of sortedCategories(summary.byCategory)) {
    lines.push(
      `| ${name} | ${bucket.prompts} | ${percent(bucket.validBlockRate)} | ${formatMean(bucket.meanBlocks)} | ${formatMean(bucket.meanElements)} | ${bucket.textOnlyViolations}/${bucket.textOnlyPrompts} | ${bucket.errors} |`,
    )
  }
  lines.push('')

  lines.push('## Worst first')
  lines.push('')
  lines.push(
    '| # | prompt | category | blocks (valid/total) | elements | depth | dropped lines | first fence | errors | warnings |',
  )
  lines.push(
    '| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  )
  records.forEach(function row(record, index) {
    const firstFence = record.run?.firstSpecFenceMs
    lines.push(
      `| ${index + 1} | \`${record.id}\` | ${record.category} | ${record.totals.validBlocks}/${record.totals.blocks} | ${record.totals.elements} | ${record.totals.maxDepth} | ${record.totals.droppedPatchLines} | ${firstFence === null || firstFence === undefined ? '—' : formatMs(firstFence)} | ${record.errors.length} | ${record.warnings.length} |`,
    )
  })
  lines.push('')

  const failing = records.filter(function isFailing(record) {
    return record.errors.length > 0
  })
  lines.push('## Why answers failed')
  lines.push('')
  if (failing.length === 0) {
    lines.push('No errors: every answer parsed into renderable blocks.')
    lines.push('')
  } else {
    for (const record of failing) {
      lines.push(`### \`${record.id}\` — ${record.category}`)
      lines.push('')
      for (const reason of record.errors) {
        const where =
          reason.block === undefined
            ? ''
            : ` (block ${reason.block + 1}${reason.fenced === false ? ', unfenced' : ''})`
        lines.push(`- **${reason.code}**${where}: ${reason.message}`)
      }
      lines.push('')
    }
  }

  const warned = records.filter(function isWarned(record) {
    return record.warnings.length > 0
  })
  if (warned.length > 0) {
    lines.push('## Quality warnings')
    lines.push('')
    for (const record of warned) {
      lines.push(
        `- \`${record.id}\`: ${record.warnings.map(shortWarning).join('; ')}`,
      )
    }
    lines.push('')
  }

  lines.push('## Block detail (worst first)')
  lines.push('')
  lines.push(
    '| prompt | block | prose | patches | root | elements | depth | expanded | cyclic | missing children | $computed | $state | text-only |',
  )
  lines.push(
    '| --- | ---: | --- | ---: | --- | ---: | ---: | ---: | --- | --- | ---: | ---: | --- |',
  )
  for (const record of records) {
    if (record.blocks.length === 0) {
      lines.push(
        `| \`${record.id}\` | — | — | 0 | — | 0 | 0 | 0 | no | 0 | 0 | 0 | ${record.textOnly.violated ? 'violated' : record.textOnly.expected ? 'expected none' : 'missing'} |`,
      )
      continue
    }
    for (const block of record.blocks) {
      lines.push(
        `| \`${record.id}\` | ${block.index + 1}${block.fenced ? '' : ' (unfenced)'} | ${proseLabel(block)} | ${block.applied}/${block.patches} | ${block.tree.rootExists ? `\`${block.tree.root}\`` : 'missing'} | ${block.tree.elementCount} | ${block.tree.depth} | ${block.tree.expandedNodes} | ${block.tree.cyclic ? 'yes' : 'no'} | ${block.tree.missingChildKeys.length} | ${block.usage.computed} | ${block.usage.stateRefs} | ${record.textOnly.expected ? 'violation' : 'not expected'} |`,
      )
    }
  }
  lines.push('')

  const grounded = records.filter(function hasGrounding(record) {
    return record.grounding?.applicable
  })
  if (grounded.length > 0) {
    lines.push('## Data grounding')
    lines.push('')
    lines.push('| prompt | verdict | state numbers matched | source data |')
    lines.push('| --- | --- | ---: | --- |')
    for (const record of grounded) {
      const g = record.grounding
      const unmatched = g.unmatchedSample
        .slice(0, 3)
        .map(function describe(entry) {
          return `${entry.path}=${entry.value}`
        })
        .join(', ')
      lines.push(
        `| \`${record.id}\` | ${g.verdict} | ${g.matchedCount}/${g.stateNumberCount} | ${unmatched ? `unmatched: ${unmatched}` : 'all supplied numbers reused'} |`,
      )
    }
    lines.push('')
  }

  const timings = records.filter(function hasTiming(record) {
    return Number.isFinite(record.run?.firstSpecFenceMs)
  })
  if (timings.length > 0) {
    lines.push('## Latency')
    lines.push('')
    lines.push(
      '| prompt | first ```spec | total | prompt tokens | completion tokens |',
    )
    lines.push('| --- | ---: | ---: | ---: | ---: |')
    for (const record of records) {
      lines.push(
        `| \`${record.id}\` | ${record.run?.firstSpecFenceMs === null || record.run?.firstSpecFenceMs === undefined ? '—' : formatMs(record.run.firstSpecFenceMs)} | ${record.run?.totalLatencyMs === null || record.run?.totalLatencyMs === undefined ? '—' : formatMs(record.run.totalLatencyMs)} | ${record.run?.usage?.promptTokens ?? '—'} | ${record.run?.usage?.completionTokens ?? '—'} |`,
      )
    }
    lines.push('')
  }

  lines.push('## What good looks like')
  lines.push('')
  lines.push(
    '1. Every fence sets `/root` before `/elements`, and every child name resolves.',
  )
  lines.push(
    '2. Prose introduces the interface and closes the answer; no wall of JSONL.',
  )
  lines.push(
    '3. Interactive answers derive values (`$computed`/`expr`) instead of printing literals.',
  )
  lines.push(
    '4. Data prompts reuse the numbers the user gave; state arrays back every list.',
  )
  lines.push(
    '5. Prose prompts stay prose: a ```spec fence there is a failure, not a bonus.',
  )
  lines.push('')
  lines.push(
    'Rates are per answer here, not per browser: this measures what the model produced, which is what the renderer tests never covered.',
  )
  lines.push('')
  return lines.join('\n')
}

/** Sort so the worst answers are impossible to miss. */
function worstFirst(a, b) {
  const errorDelta = b.errors.length - a.errors.length
  if (errorDelta !== 0) return errorDelta
  const invalidDelta = b.totals.invalidBlocks - a.totals.invalidBlocks
  if (invalidDelta !== 0) return invalidDelta
  const warningDelta = b.warnings.length - a.warnings.length
  if (warningDelta !== 0) return warningDelta
  return a.id.localeCompare(b.id)
}

function sortedCategories(byCategory) {
  return Object.entries(byCategory ?? {}).sort(function byErrors(a, b) {
    const errorDelta = (b[1].errors ?? 0) - (a[1].errors ?? 0)
    if (errorDelta !== 0) return errorDelta
    const rateA = a[1].validBlockRate ?? 1
    const rateB = b[1].validBlockRate ?? 1
    if (rateA !== rateB) return rateA - rateB
    return a[0].localeCompare(b[0])
  })
}

function firstModel(records) {
  const withModel = records.find(function hasModel(record) {
    return Boolean(record.model)
  })
  return withModel?.model ?? 'unknown-model'
}

function percent(value) {
  if (value === null || value === undefined) return '—'
  return formatRatio(value)
}

function proseLabel(block) {
  if (block.proseBefore && block.proseAfter) return 'before + after'
  if (block.proseBefore) return 'before only'
  if (block.proseAfter) return 'after only'
  return 'none'
}

function shortWarning(reason) {
  return `**${reason.code}**${reason.block === undefined ? '' : ` (block ${reason.block + 1})`}`
}

function printUsage() {
  process.stdout.write(
    [
      'Usage: node scripts/genui-eval/report.mjs <scores.json> [--out report.md]',
      '',
      'Prints a markdown report with the worst results first.',
      'Exit codes: 0 ok, 2 usage error.',
    ].join('\n') + '\n',
  )
}

main().catch(function onError(error) {
  process.stderr.write(`genui-eval report: ${error?.stack ?? error}\n`)
  process.exit(EXIT_USAGE)
})
