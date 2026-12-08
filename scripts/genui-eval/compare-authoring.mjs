#!/usr/bin/env node
/**
 * Paired offline evaluation: both authoring formats use the production parser,
 * completed-block validation and browser oracles. Requires Node's TS stripping.
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PROMPTS_PATH, parseCliArgs } from './lib/common.mjs'

const formats = ['patch', 'compact']
const viewports = ['desktop', 'mobile']
const markers = { patch: 'spec', compact: 'genui' }

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

async function writeJson(file, value) {
  await writeFile(file, JSON.stringify(value, null, 2) + '\n')
}

function summary(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return {
    observed: sorted.length,
    median: sorted.length
      ? sorted.length % 2 === 0
        ? (sorted[mid - 1] + sorted[mid]) / 2
        : sorted[mid]
      : null,
    p90: sorted.at(Math.ceil(sorted.length * 0.9) - 1) ?? null,
  }
}

function endpointIdentity(endpoint) {
  assert(typeof endpoint === 'string', 'Missing endpoint identity')
  const url = new URL(endpoint)
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    return `${url.protocol}//loopback${url.pathname}`
  return `${url.protocol}//${url.host}${url.pathname}`
}

function settings(record) {
  const setting = record.generationSettings
  assert(setting, `${record.id}: missing generation settings`)
  return [
    record.model,
    endpointIdentity(record.endpoint),
    record.stream,
    setting.temperature,
    setting.topP,
    setting.maxTokens,
    setting.outputTokenField,
  ]
}

// Distinguish the authored representation independently of its semantics. A
// clean answer accidentally using the other arm is a format-adherence failure.
function ownFences(text) {
  const counts = { spec: 0, genui: 0 }
  let fenced = null
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (fenced) {
      if (
        trimmed[0] === fenced[0] &&
        trimmed.length >= fenced.length &&
        [...trimmed].every((char) => char === fenced[0])
      )
        fenced = null
      continue
    }
    const match = /^(`{3,}|~{3,})(.*)$/.exec(trimmed)
    if (!match) continue
    const [, delimiter, info] = match
    fenced = delimiter
    if (delimiter === '```' && Object.hasOwn(counts, info)) counts[info] += 1
  }
  return counts
}

function inspectAnswer(record, format, createSpecSplitter) {
  if (record.error) return { transportError: true, valid: null }
  const text = record.text ?? ''
  const { segments, overflow } = createSpecSplitter({
    legacyPatch: format === 'patch',
  }).split([text], true)
  const fences = ownFences(text)
  const blocks = segments.filter((segment) => segment.kind === 'spec')
  const diagnostics = blocks.flatMap(({ block }) => block.diagnostics)
  const renderable = blocks.filter(({ block }) => block.spec && !block.overflow)
  const needsUI = record.category !== 'prose-only'
  const expected = markers[format]
  const failures = []
  if (!text.trim()) failures.push('empty_response')
  if (overflow) failures.push('overflow')
  if (diagnostics.length) failures.push('production_diagnostics')
  if (record.finishReason === 'length') failures.push('output_limit')
  if (needsUI) {
    if (!fences[expected]) failures.push('missing_expected_fence')
    if (
      fences[expected] !== blocks.length ||
      renderable.length !== blocks.length
    )
      failures.push('unrenderable_interface')
    if (fences[expected === 'spec' ? 'genui' : 'spec'])
      failures.push('wrong_format')
  } else if (fences.spec || fences.genui || blocks.length) {
    failures.push('unexpected_interface')
  }
  return {
    valid: failures.length === 0,
    failures,
    blocks: blocks.length,
    renderable: renderable.length,
    fences,
    diagnostics: diagnostics.map(({ code, elementKey, prop }) => ({
      code,
      elementKey,
      prop,
    })),
  }
}

function browserIndex(report, corpus, format) {
  if (!report) return new Map()
  assert(Array.isArray(report.recordings), `${format}: invalid browser report`)
  const results = new Map()
  for (const item of report.recordings) {
    assert(
      corpus.has(item.promptId),
      `Unexpected browser prompt ${item.promptId}`,
    )
    assert(
      !results.has(item.promptId),
      `Duplicate browser prompt ${item.promptId}`,
    )
    results.set(item.promptId, item)
  }
  return results
}

function browserResult(item) {
  if (!item) return null
  return Object.fromEntries(
    viewports.map((name) => {
      const view = item.viewports?.[name]
      if (!view) return [name, null]
      return [
        name,
        {
          parity: view.sameAsOneShot === true && view.errors?.length === 0,
          behavior:
            typeof view.behaviorAudit?.pass === 'boolean'
              ? view.behaviorAudit.pass
                ? 'pass'
                : 'fail'
              : null,
          firstMeaningfulProviderPrefixMs:
            view.firstMeaningfulProviderPrefixMs ?? null,
          firstMeaningfulReplayMs:
            view.stats?.firstMeaningfulVisualizationMs ?? null,
          firstMeaningfulRecordedMs:
            view.recordedPace?.firstMeaningfulVisualizationMs ?? null,
        },
      ]
    }),
  )
}

function summarize(rows) {
  const answers = rows.filter(({ check }) => check.valid !== null)
  return {
    prompts: rows.length,
    answered: answers.length,
    transportFailures: rows.length - answers.length,
    validFirstPass: answers.filter(({ check }) => check.valid).length,
    needsRepairProxy: answers.filter(({ check }) => !check.valid).length,
    actualRepairAttempts: 0,
    capped: answers.filter(({ finishReason }) => finishReason === 'length')
      .length,
    blank: answers.filter(({ check }) =>
      check.failures.includes('empty_response'),
    ).length,
    completionTokens: summary(
      answers.map(({ completionTokens }) => completionTokens),
    ),
    visibleCharacters: summary(
      answers.map(({ visibleCharacters }) => visibleCharacters),
    ),
    firstFenceMs: summary(answers.map(({ firstFenceMs }) => firstFenceMs)),
    totalProviderMs: summary(
      answers.map(({ totalProviderMs }) => totalProviderMs),
    ),
    browser: Object.fromEntries(
      viewports.map((viewport) => {
        const views = answers
          .map(({ browser }) => browser?.[viewport])
          .filter(Boolean)
        const audited = views.filter(({ behavior }) =>
          ['pass', 'fail'].includes(behavior),
        )
        return [
          viewport,
          {
            compared: views.length,
            parityPass: views.filter(({ parity }) => parity).length,
            behaviorAudited: audited.length,
            behaviorPass: audited.filter(({ behavior }) => behavior === 'pass')
              .length,
            firstMeaningfulProviderPrefixMs: summary(
              views.map(
                ({ firstMeaningfulProviderPrefixMs }) =>
                  firstMeaningfulProviderPrefixMs,
              ),
            ),
            firstMeaningfulReplayMs: summary(
              views.map(
                ({ firstMeaningfulReplayMs }) => firstMeaningfulReplayMs,
              ),
            ),
            firstMeaningfulRecordedMs: summary(
              views.map(
                ({ firstMeaningfulRecordedMs }) => firstMeaningfulRecordedMs,
              ),
            ),
          },
        ]
      }),
    ),
  }
}

async function createBlindReview(corpus, reports, reportFiles, out) {
  if (!formats.every((format) => reportFiles[format])) return null
  const folder = path.join(out, 'blind-review')
  await mkdir(folder, { recursive: true })
  const entries = []
  const key = {}
  for (const { id, prompt } of corpus) {
    for (const viewport of viewports) {
      const pair = formats.map((format) => ({
        format,
        file: reports[format].get(id)?.viewports?.[viewport]?.screenshot,
        report: reportFiles[format],
      }))
      if (pair.some(({ file }) => !file || !/^[\w-]+\.png$/.test(file)))
        continue
      // UUID order randomizes which arm appears left without revealing its name.
      const randomized = pair
        .map((entry) => ({ ...entry, label: randomUUID() }))
        .sort((a, b) => a.label.localeCompare(b.label))
      const candidates = []
      for (const { format, file, report, label } of randomized) {
        const filename = `${label}.png`
        const chosen = path.join(path.dirname(report), 'blind', file)
        const destination = path.join(folder, filename)
        try {
          await copyFile(chosen, destination)
        } catch (error) {
          // The offline sharder consolidates all screenshots one level up,
          // under the run's blind/ directory instead of the model report's.
          if (
            error?.code !== 'ENOENT' ||
            path.basename(report) !== 'browser-combined.json'
          )
            throw error
          await copyFile(
            path.join(path.dirname(report), '..', 'blind', file),
            destination,
          )
        }
        candidates.push({ label, screenshot: filename })
        key[label] = { id, viewport, format }
      }
      entries.push({ prompt, viewport, candidates })
    }
  }
  await writeJson(path.join(folder, 'manifest.json'), {
    instructions:
      'Grade readability, visual hierarchy, information design, and task-fit. Do not infer numerical correctness from screenshots.',
    cases: entries,
  })
  await writeJson(path.join(out, 'blind-review-key.json'), key)
  return entries.length
}

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2))
  if (flags.help === true) {
    console.log(
      'Usage: compare-authoring.mjs --patch <recordings> --compact <recordings> --out <path> [--patch-browser <browser-report.json> --compact-browser <browser-report.json>] [--blind]',
    )
    return
  }
  for (const field of [...formats, 'out'])
    assert(typeof flags[field] === 'string', `--${field} is required`)
  const corpusBytes = await readFile(PROMPTS_PATH)
  const corpus = JSON.parse(corpusBytes.toString())
  const ids = new Set(corpus.map(({ id }) => id))
  assert(
    corpus.length === 46 && ids.size === 46,
    'Expected the exact 46-prompt corpus',
  )
  const reportFiles = {}
  const reports = {}
  for (const format of formats) {
    const browser = flags[`${format}-browser`]
    if (typeof browser === 'string') reportFiles[format] = path.resolve(browser)
    reports[format] = browserIndex(
      reportFiles[format] && (await readJson(reportFiles[format])),
      ids,
      format,
    )
  }
  const { createSpecSplitter } =
    await import('../../src/features/genui/split-spec-text.ts')
  const rows = { patch: [], compact: [] }
  const revisions = { patch: new Set(), compact: new Set() }
  const providerIds = new Set()
  let cohort = null
  for (const entry of corpus) {
    for (const format of formats) {
      const record = await readJson(
        path.join(flags[format], `${entry.id}.json`),
      )
      assert.equal(record.id, entry.id)
      assert.equal(
        record.category,
        entry.category,
        `${entry.id}: category drift`,
      )
      assert.equal(record.prompt, entry.prompt, `${entry.id}: prompt drift`)
      assert(
        typeof record.systemPromptSha256 === 'string',
        `${entry.id}: no prompt hash`,
      )
      revisions[format].add(record.systemPromptSha256)
      const observed = settings(record)
      cohort ??= observed
      assert.deepEqual(
        observed,
        cohort,
        `${entry.id}: model, endpoint or settings drift`,
      )
      if (record.serverModel) providerIds.add(record.serverModel)
      if (!record.error && reports[format].size)
        assert(
          reports[format].has(entry.id),
          `${format}: browser replay missing ${entry.id}`,
        )
      const replay = reports[format].get(entry.id)
      if (replay?.inputSha256) {
        const inputSha256 = createHash('sha256')
          .update(JSON.stringify([record.systemPromptSha256, record.text]))
          .digest('hex')
        assert.equal(
          replay.inputSha256,
          inputSha256,
          `${format}: stale browser replay for ${entry.id}`,
        )
      }
      rows[format].push({
        id: entry.id,
        category: entry.category,
        check: inspectAnswer(record, format, createSpecSplitter),
        finishReason: record.finishReason,
        completionTokens: record.usage?.completionTokens ?? null,
        visibleCharacters: record.text?.length ?? null,
        firstFenceMs: record.latencyMs?.toFirstSpecFence ?? null,
        totalProviderMs: record.latencyMs?.total ?? null,
        browser: browserResult(replay),
      })
    }
  }
  assert(
    providerIds.size <= 1,
    'Provider returned multiple model IDs across the paired arms',
  )
  assert(
    revisions.patch.size === 1 && revisions.compact.size === 1,
    'Prompt hash drift within arm',
  )
  const promptRevisions = Object.fromEntries(
    formats.map((format) => [format, [...revisions[format]][0]]),
  )
  assert.notEqual(
    promptRevisions.patch,
    promptRevisions.compact,
    'Arms must use distinct system prompts',
  )
  const out = path.resolve(flags.out)
  await mkdir(out, { recursive: true })
  const blindCases = flags.blind
    ? await createBlindReview(corpus, reports, reportFiles, out)
    : null
  const summaries = Object.fromEntries(
    formats.map((format) => [format, summarize(rows[format])]),
  )
  const paired = rows.patch.map(function compare(patch, i) {
    const compact = rows.compact[i]
    return {
      id: patch.id,
      semanticOutcome:
        patch.check.valid === null || compact.check.valid === null
          ? 'transport_failure'
          : patch.check.valid === compact.check.valid
            ? patch.check.valid
              ? 'both_valid'
              : 'neither_valid'
            : patch.check.valid
              ? 'patch_only'
              : 'compact_only',
      completionTokenDelta:
        Number.isFinite(patch.completionTokens) &&
        Number.isFinite(compact.completionTokens)
          ? compact.completionTokens - patch.completionTokens
          : null,
    }
  })
  const corpusSha256 = createHash('sha256').update(corpusBytes).digest('hex')
  const settingsNames = [
    'model',
    'endpoint',
    'stream',
    'temperature',
    'topP',
    'maxTokens',
    'outputTokenField',
  ]
  await writeJson(path.join(out, 'authoring-comparison.json'), {
    settings: Object.fromEntries(
      settingsNames.map((key, i) => [key, cohort[i]]),
    ),
    returnedModels: [...providerIds],
    corpusSha256,
    promptRevisions,
    summaries,
    paired,
    rows,
    blindCases,
    visualQuality: 'not scored (requires a blind reviewer)',
  })
  const lines = [
    '# Kairos GenUI authoring comparison',
    '',
    `Model: \`${cohort[0]}\`. ${corpus.length} fixed prompts per arm, one generation each.`,
    '',
    '| Measure | JSON Patch | Compact |',
    '| --- | ---: | ---: |',
  ]
  function measure(label, get) {
    lines.push(
      `| ${label} | ${formats.map((format) => get(summaries[format])).join(' | ')} |`,
    )
  }
  measure(
    'First-pass semantic validity',
    (s) => `${s.validFirstPass}/${s.answered}`,
  )
  measure('Transport failures', (s) => s.transportFailures)
  measure(
    'Repair needed (first-pass proxy)',
    (s) => `${s.needsRepairProxy}/${s.answered}`,
  )
  measure('Capped / visibly blank', (s) => `${s.capped} / ${s.blank}`)
  measure(
    'Median completion tokens',
    (s) =>
      `${s.completionTokens.median ?? 'n/a'} (n=${s.completionTokens.observed})`,
  )
  lines.push(
    `| Median paired completion token change (compact minus patch) | — | ${summary(paired.map(({ completionTokenDelta }) => completionTokenDelta)).median ?? 'n/a'} |`,
  )
  measure(
    'Median time to first fence (ms)',
    (s) => `${s.firstFenceMs.median ?? 'n/a'} (n=${s.firstFenceMs.observed})`,
  )
  for (const viewport of viewports) {
    measure(
      `${viewport} behavior oracle`,
      (s) =>
        `${s.browser[viewport].behaviorPass}/${s.browser[viewport].behaviorAudited}`,
    )
    measure(
      `${viewport} browser parity`,
      (s) =>
        `${s.browser[viewport].parityPass}/${s.browser[viewport].compared}`,
    )
    for (const [label, key] of [
      ['fast replay', 'firstMeaningfulReplayMs'],
      ['provider-prefix estimate', 'firstMeaningfulProviderPrefixMs'],
      ['recorded pace', 'firstMeaningfulRecordedMs'],
    ]) {
      measure(`${viewport} meaningful UI (median ms, ${label})`, (s) => {
        const v = s.browser[viewport][key]
        return `${v.median ?? 'n/a'} (n=${v.observed})`
      })
    }
  }
  lines.push(
    '',
    'No repair pass was invoked. The repair-needed proxy is simply the first-pass semantic failure rate. Recorded-pace results replay captured provider deltas; fast replay is local rendering, not provider latency. The provider-prefix estimate maps characters consumed at first fast-replay paint to the captured text delta that delivered that prefix. It is not end-to-end latency or necessarily the earliest usable prefix.',
    '',
    blindCases
      ? `Blind review prepared: ${blindCases} paired viewports. Visual quality remains unscored.`
      : 'Visual quality is unscored. Use --blind with both browser reports to prepare a reviewer package.',
    '',
  )
  await writeFile(path.join(out, 'authoring-comparison.md'), lines.join('\n'))
  console.log(path.join(out, 'authoring-comparison.md'))
}

main().catch(function reportError(error) {
  console.error(error.message)
  process.exitCode = 2
})
