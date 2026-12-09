import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { createServer } from 'vite'
import {
  EVAL_DIR,
  FIXTURES_DIR,
  listFilesRecursive,
  listFlag,
  parseCliArgs,
  readJsonFile,
} from './lib/common.mjs'
import {
  afterText,
  beforeText,
  fallbackStages,
  interactivePrefix,
  oracleRegressionCases,
  streamedState,
  timingStages,
} from './browser/smoke.mjs'
import { assessBehavior } from './browser/oracles.mjs'

const require = createRequire(import.meta.url)
const { flags, positional } = parseCliArgs(process.argv.slice(2))
const output = path.resolve(
  String(flags.out ?? 'scripts/genui-eval/results/browser'),
)
const profiles = [
  { name: 'desktop', viewport: { width: 1280, height: 900 } },
  {
    name: 'mobile',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
]

function providerChunks(candidate) {
  if (!Array.isArray(candidate.deltaTimeline)) return []
  let previous = 0
  let previousMs = 0
  const chunks = []
  for (const [end, at] of candidate.deltaTimeline) {
    if (
      !Number.isSafeInteger(end) ||
      end <= previous ||
      end > candidate.text.length ||
      !Number.isFinite(at) ||
      at < previousMs
    )
      return []
    chunks.push({ text: candidate.text.slice(previous, end), at })
    previous = end
    previousMs = at
  }
  return previous === candidate.text.length ? chunks : []
}

function capturedPrefixTime(candidate, chars) {
  if (
    !Number.isSafeInteger(chars) ||
    chars < 1 ||
    chars > candidate.text.length
  )
    return null
  // Validate that the complete trace uses the same UTF-16 offsets. Paint can
  // lag behind incoming text, so this is a prefix availability estimate only.
  if (!providerChunks(candidate).length) return null
  return candidate.deltaTimeline.find(([end]) => end >= chars)?.[1] ?? null
}

function split(text, profile) {
  const characters = Array.from(text)
  if (profile === 'char') return characters
  if (profile === 'one') return [text]
  let offset = 0
  let seed = 0x51ed270b
  const chunks = []
  while (offset < characters.length) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const size = (seed % 29) + 1
    chunks.push(characters.slice(offset, offset + size).join(''))
    offset += size
  }
  return chunks
}

async function browserModule() {
  try {
    return require(process.env.GENUI_PLAYWRIGHT_MODULE ?? 'playwright')
  } catch {
    throw new Error(
      'Playwright is missing. Install playwright in this workspace or set GENUI_PLAYWRIGHT_MODULE to its installed module directory.',
    )
  }
}

async function recordings() {
  const files = []
  for (const directory of positional.length ? positional : [FIXTURES_DIR]) {
    files.push(
      ...(await listFilesRecursive(directory, function json(file) {
        return file.endsWith('.json')
      })),
    )
  }
  const records = []
  const only = new Set(listFlag(flags.only))
  for (const file of files) {
    const record = await readJsonFile(file)
    if (
      record.id &&
      (!only.size || only.has(record.id)) &&
      !record.error &&
      typeof record.text === 'string'
    )
      records.push(record)
  }
  if (only.size && !records.length)
    throw new Error('No eligible recordings match --only')
  return records
}

async function openPage(browser, url, profile) {
  const { name: _name, ...options } = profile
  const context = await browser.newContext(options)
  // Evaluation never fetches model-provided remote resources.
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === new URL(url).origin
      ? route.continue()
      : route.abort(),
  )
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && process.env.GENUI_EVAL_DEBUG)
      console.error(message.text())
  })
  await page.goto(url)
  await page.waitForFunction(() => Boolean(window.genuiEval))
  return { context, page, errors }
}

async function replay(
  page,
  chunks,
  finish = true,
  waitUntilMs,
  streamParts = false,
) {
  await page.evaluate(
    async ({ chunks, finish, waitUntilMs, streamParts }) => {
      window.genuiEval.start()
      const start = performance.now()
      let previous = start
      async function waitUntil(ms) {
        const remaining = ms - (performance.now() - start)
        if (remaining > 0)
          await new Promise((resolve) => setTimeout(resolve, remaining))
      }
      for (const [index, chunk] of chunks.entries()) {
        if (typeof chunk !== 'string') await waitUntil(chunk.at)
        // Mix token appends with new provider metadata/content parts. Part
        // boundaries aren't logical line or Markdown boundaries.
        window.genuiEval.push(
          typeof chunk === 'string' ? chunk : chunk.text,
          streamParts && index % 7 === 3,
        )
        // Simulate streaming without hundreds of cross-process round trips.
        if (performance.now() - previous > 6) {
          await new Promise((resolve) => setTimeout(resolve, 0))
          previous = performance.now()
        }
      }
      if (Number.isFinite(waitUntilMs)) await waitUntil(waitUntilMs)
      if (finish) window.genuiEval.finish()
    },
    { chunks, finish, waitUntilMs, streamParts },
  )
}

async function snapshot(page) {
  await page.evaluate(() => window.genuiEval.ensureMarkup())
  // Loading the module isn't the same as React committing the Suspense
  // subtree. In particular an overflowed block can finish without waiting
  // for a renderer, so wait for the actual settled prose on both paths.
  await page.waitForFunction(
    () => !document.querySelector('[data-markdown-loading]'),
    undefined,
    { timeout: 10_000 },
  )
  return page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    )
    const root = document.querySelector('#root')
    const widgets = [...root.querySelectorAll('[data-genui-root]')]
    const controls = [
      ...root.querySelectorAll(
        'input, select, textarea, [role="slider"], [role="switch"]',
      ),
    ]
    const charts = [...root.querySelectorAll('.recharts-wrapper')].map(
      (chart) => ({
        axisLabels: [
          ...chart.querySelectorAll('.recharts-cartesian-axis-tick-value'),
        ].map((tick) => tick.textContent),
        dataMarks: chart.querySelectorAll(
          '.recharts-bar-rectangle path, .recharts-line-curve, .recharts-area-area, .recharts-pie-sector path',
        ).length,
      }),
    )
    return {
      charts,
      blockOutcomes: window.genuiEval.blockOutcomes(),
      text: root.innerText.replace(/\s+/g, ' ').trim(),
      widgetCount: widgets.length,
      controls: controls.map((node) => [
        node.getAttribute('aria-label'),
        node.value ?? node.getAttribute('aria-valuenow'),
      ]),
      overflowPx: Math.max(
        0,
        document.documentElement.scrollWidth - innerWidth,
      ),
      stats: window.genuiEval.stats(),
      pending: Boolean(
        root.querySelector('[data-genui-root] > .animate-pulse'),
      ),
    }
  })
}

async function namedSnapshot(page, path) {
  await page.waitForFunction(
    () => !document.querySelector('[data-genui-root] > .animate-pulse'),
    undefined,
    { timeout: 10_000 },
  )
  // Recharts animates via JavaScript, which screenshot({animations:'disabled'})
  // does not finish. Observe first paint separately, then let charts settle for
  // review artifacts rather than grading an intermediate animation frame.
  if (await page.locator('.recharts-responsive-container').count()) {
    await page.evaluate(
      () => new Promise((resolve) => setTimeout(resolve, 1600)),
    )
  }
  const report = await snapshot(page)
  if (path)
    await page.screenshot({ path, fullPage: true, animations: 'disabled' })
  return report
}

async function smoke(browser, url, profile) {
  const { context, page, errors } = await openPage(browser, url, profile)
  try {
    // Interrupt arbitrary character boundaries, including within both fences.
    await replay(page, split(interactivePrefix, 'char'), false)
    const principal = page.getByRole('slider', { name: 'Principal' })
    const multiplier = page.getByRole('slider', { name: 'Multiplier' })
    await principal.waitFor({ timeout: 10000 })
    const metric = page
      .getByText('Projected total', { exact: true })
      .locator('..')
    async function assertTotal(expected) {
      await metric
        .getByText(String(expected), { exact: true })
        .waitFor({ timeout: 5000 })
    }
    await assertTotal(60)
    await principal.press('ArrowRight')
    await assertTotal(80)
    await page.waitForFunction(
      () => window.genuiEval.stats().firstUsableInteractionMs !== null,
    )
    const footerPrefix = afterText.slice(0, 26)
    await page.evaluate(
      (chunks) => {
        for (const chunk of chunks) window.genuiEval.push(chunk)
      },
      split(streamedState.split(afterText)[0] + footerPrefix, 'char'),
    )
    await page.waitForFunction(
      (prefix) =>
        document.querySelector('#root').innerText.includes(prefix.trimEnd()),
      footerPrefix,
      { timeout: 5_000 },
    )
    await assertTotal(120)
    assert.equal(
      await principal.inputValue(),
      '40',
      'stream must not overwrite the edited principal',
    )
    assert.equal(
      await multiplier.inputValue(),
      '3',
      'untouched multiplier should accept server update',
    )
    await multiplier.press('ArrowRight')
    await assertTotal(160)
    await page.evaluate((rest) => {
      window.genuiEval.push(rest)
      window.genuiEval.finish()
    }, afterText.slice(footerPrefix.length))
    const screenshot = path.join(output, `smoke-${profile.name}.png`)
    const result = await namedSnapshot(page, screenshot)
    assert.ok(
      result.text.includes(beforeText) && result.text.includes(afterText),
    )
    for (const milestone of [
      'firstRenderedComponentMs',
      'firstMeaningfulVisualizationMs',
      'firstUsableInteractionMs',
    ]) {
      assert.ok(
        result.stats[milestone] !== null &&
          result.stats[milestone] < result.stats.streamEndedMs,
        `${milestone} must precede EOS in the staged fixture`,
      )
    }
    assert.equal(result.widgetCount, 1)
    assert.equal(result.overflowPx, 0)
    assert.deepEqual(errors, [])
    return {
      ...result,
      verifiedTotals: [60, 80, 120, 160],
      screenshot: path.basename(screenshot),
    }
  } catch (error) {
    if (process.env.GENUI_EVAL_DEBUG)
      console.error(await page.locator('#root').innerText(), errors)
    throw error
  } finally {
    await context.close()
  }
}

async function timingSmoke(browser, url, profile) {
  const { context, page, errors } = await openPage(browser, url, profile)
  async function append(text) {
    return page.evaluate(async (delta) => {
      window.genuiEval.push(delta)
      await new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
      )
      return window.genuiEval.stats()
    }, text)
  }
  try {
    await page.evaluate(() => window.genuiEval.start())
    const refused = await append(timingStages.refused)
    assert.equal(refused.firstMeaningfulVisualizationMs, null)
    assert.equal(refused.firstUsableInteractionMs, null)
    await append(timingStages.heading)
    await page
      .getByRole('heading', { name: 'Staged timing probe' })
      .waitFor({ timeout: 5000 })
    await page.waitForFunction(
      () => window.genuiEval.stats().firstRenderedComponentMs !== null,
    )
    const heading = await append('')
    assert.equal(heading.firstMeaningfulVisualizationMs, null)
    assert.equal(heading.firstMeaningfulPrefixChars, null)
    assert.equal(heading.firstUsableInteractionMs, null)
    const data = await append(timingStages.data)
    assert.ok(
      data.firstMeaningfulVisualizationMs > heading.firstRenderedComponentMs,
    )
    assert.ok(data.firstMeaningfulPrefixChars > 0)
    assert.equal(data.firstUsableInteractionMs, null)
    const enabled = await append(timingStages.enabled)
    assert.ok(
      enabled.firstUsableInteractionMs > data.firstMeaningfulVisualizationMs,
    )
    await page.evaluate(() => window.genuiEval.finish())
    assert.deepEqual(errors, [])
    const stats = await page.evaluate(() => window.genuiEval.stats())
    return stats
  } finally {
    await context.close()
  }
}

async function fallbackSmoke(browser, url, profile) {
  const liveUrl = new URL(url)
  liveUrl.searchParams.set('live', '')
  const { context, page, errors } = await openPage(
    browser,
    liveUrl.href,
    profile,
  )
  try {
    await replay(page, split(fallbackStages.failed, 'one'), false)
    const fallback = await namedSnapshot(page)
    assert.deepEqual(fallback.blockOutcomes, [
      {
        status: 'fallback',
        interactive: false,
        recoveredTable: false,
        recoveredText: true,
      },
      {
        status: 'fallback',
        interactive: false,
        recoveredTable: false,
        recoveredText: false,
      },
    ])
    assert.equal(fallback.stats.firstRenderedComponentMs, null)
    assert.equal(fallback.stats.firstMeaningfulVisualizationMs, null)
    assert.equal(fallback.stats.firstUsableInteractionMs, null)

    await page.evaluate(async (delta) => {
      window.genuiEval.push(delta)
      window.genuiEval.finish()
    }, fallbackStages.committed)
    await page.waitForFunction(
      () => window.genuiEval.stats().firstUsableInteractionMs !== null,
      undefined,
      { timeout: 5000 },
    )
    const committed = await namedSnapshot(page)
    assert.deepEqual(
      committed.blockOutcomes.slice(0, 2),
      fallback.blockOutcomes,
    )
    assert.deepEqual(committed.blockOutcomes[2], {
      status: 'committed',
      interactive: true,
      recoveredTable: false,
      recoveredText: false,
    })
    assert.notEqual(committed.stats.firstMeaningfulVisualizationMs, null)
    assert.notEqual(committed.stats.firstUsableInteractionMs, null)
    assert.deepEqual(errors, [])
    return committed.blockOutcomes
  } finally {
    await context.close()
  }
}

function fixtureNumericAudit(candidate, text) {
  // These assertions know the fixture's expected content and labeling; arbitrary
  // live answers need a prompt-specific oracle or human reviewer.
  if (candidate.model !== 'fixture-v1') return null
  if (candidate.id === 'calc-compound-interest') {
    const expected = [10, 25].map((years) =>
      Math.round(5000 * (1 + 0.07 / 12) ** (12 * years)),
    )
    const observedMetric = text.match(/Balance after term ([\d,]+)/)?.[1]
    const observedRows =
      text.match(/Year Balance 10 ([\d,]+) 25 ([\d,]+)/)?.slice(1) ?? []
    const numeric = (value) =>
      value ? Number(value.replaceAll(',', '')) : null
    const observed = {
      metric: numeric(observedMetric),
      milestones: observedRows.map(numeric),
    }
    return {
      expected,
      observed,
      pass:
        observed.metric === expected[0] &&
        expected.every((value, index) => observed.milestones[index] === value),
    }
  }
  if (candidate.id === 'calc-tip-split') {
    const expected = Number(((186 * 1.18) / 4).toFixed(2))
    const raw = text.match(/Each pays ([\d.]+)/)?.[1]
    const observed = raw ? Number(raw) : null
    return { expected, observed, pass: observed === expected }
  }
  return null
}

async function assessRecording(browser, url, profile, candidate, blindId) {
  const available = [
    { kind: 'random', chunks: split(candidate.text, 'random') },
    { kind: 'one', chunks: split(candidate.text, 'one') },
  ]
  const recorded = flags['recorded-timing'] ? providerChunks(candidate) : []
  if (recorded.length) available.push({ kind: 'recorded', chunks: recorded })
  const results = {}
  for (const replayPlan of available) {
    const { context, page, errors } = await openPage(browser, url, profile)
    try {
      await replay(
        page,
        replayPlan.chunks,
        true,
        replayPlan.kind === 'recorded' ? candidate.latencyMs?.total : undefined,
        replayPlan.kind === 'random',
      )
      const image = `${blindId}-${profile.name}.png`
      const result = await namedSnapshot(
        page,
        replayPlan.kind === 'random'
          ? path.join(output, 'blind', image)
          : undefined,
      )
      const behaviorAudit =
        replayPlan.kind === 'random'
          ? await assessBehavior(page, candidate)
          : null
      results[replayPlan.kind] = {
        ...result,
        ...(behaviorAudit ? { behaviorAudit } : {}),
        errors,
        ...(replayPlan.kind === 'random' ? { screenshot: image } : {}),
      }
    } finally {
      await context.close()
    }
  }
  const { text, widgetCount, controls, charts } = results.random
  const comparisonFields = {
    text,
    widgetCount,
    controls,
    charts,
    blockOutcomes: results.random.blockOutcomes,
  }
  const differences = Object.entries(comparisonFields).flatMap(
    function compare([field, streamed]) {
      const oneShot = results.one[field]
      return JSON.stringify(streamed) === JSON.stringify(oneShot)
        ? []
        : [{ field, streamed, oneShot }]
    },
  )
  return {
    ...results.random,
    firstMeaningfulProviderPrefixMs: capturedPrefixTime(
      candidate,
      results.random.stats.firstMeaningfulPrefixChars,
    ),
    sameAsOneShot: differences.length === 0,
    ...(differences.length ? { differences } : {}),
    fixtureNumericAudit: fixtureNumericAudit(candidate, text),
    fixtureChartAudit:
      candidate.model === 'fixture-v1' &&
      candidate.id === 'dash-support-tickets'
        ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].every((day) =>
            charts.some(
              (chart) =>
                chart.axisLabels.includes(day) && chart.dataMarks === 5,
            ),
          )
        : null,
    recordedPace: results.recorded
      ? { ...results.recorded.stats, errors: results.recorded.errors }
      : null,
  }
}

async function oracleRegressionSmoke(browser, url, profile) {
  const report = []
  for (const candidate of oracleRegressionCases) {
    const { context, page, errors } = await openPage(browser, url, profile)
    try {
      await replay(page, split(candidate.text, 'random'), true)
      await namedSnapshot(page)
      const audit = await assessBehavior(page, candidate)
      const failed = audit.checks.filter((check) => !check.pass)
      assert.deepEqual(
        failed.map((check) => check.name),
        candidate.expectedFailures ?? [],
        `${candidate.name}: ${JSON.stringify(failed)}`,
      )
      assert.equal(audit.pass, !candidate.expectedFailures?.length)
      assert.deepEqual(errors, [])
      report.push({ name: candidate.name, behavior: audit.pass })
    } finally {
      await context.close()
    }
  }
  return report
}

async function main() {
  if (flags.help) {
    console.log(
      'Usage: node scripts/genui-eval/browser.mjs [recording-directory ...] [--out directory] [--only id,id] [--smoke-only] [--oracle-regressions] [--recorded-timing] [--require-behavior]',
    )
    return
  }
  const { chromium } = await browserModule()
  await mkdir(path.join(output, 'blind'), { recursive: true })
  const cases = flags['smoke-only'] ? [] : await recordings()
  const server = await createServer({
    configFile: path.join(EVAL_DIR, 'browser', 'vite.config.mjs'),
    server: { host: '127.0.0.1', port: 47391, strictPort: false },
  })
  let browser
  try {
    await server.listen()
    const url = new URL(
      '/scripts/genui-eval/browser/',
      server.resolvedUrls.local[0],
    ).href
    browser = await chromium.launch({
      executablePath: process.env.GENUI_CHROMIUM_PATH || undefined,
      headless: true,
    })
    const smokeResults = {}
    for (const profile of profiles) {
      smokeResults[profile.name] = {
        ...(await smoke(browser, url, profile)),
        milestoneTransitions: await timingSmoke(browser, url, profile),
        fallbackTransitions: await fallbackSmoke(browser, url, profile),
        ...(flags['oracle-regressions']
          ? {
              oracleRegressions: await oracleRegressionSmoke(
                browser,
                url,
                profile,
              ),
            }
          : {}),
      }
    }
    const randomized = cases
      .map((candidate) => ({ id: randomUUID().slice(0, 12), candidate }))
      .sort((a, b) => a.id.localeCompare(b.id))
    const manifest = []
    const key = {}
    const results = []
    for (const { id, candidate } of randomized) {
      const inputSha256 = createHash('sha256')
        .update(
          JSON.stringify([
            candidate.systemPromptSha256 ?? null,
            candidate.text,
          ]),
        )
        .digest('hex')
      const report = { id, promptId: candidate.id, inputSha256, viewports: {} }
      for (const profile of profiles)
        report.viewports[profile.name] = await assessRecording(
          browser,
          url,
          profile,
          candidate,
          id,
        )
      results.push(report)
      manifest.push({
        id,
        prompt: candidate.prompt,
        screenshots: profiles.map(
          (profile) => report.viewports[profile.name].screenshot,
        ),
      })
      key[id] = {
        promptId: candidate.id,
        model: candidate.serverModel ?? candidate.model ?? null,
        promptRevision: candidate.systemPromptSha256 ?? null,
      }
    }
    await writeFile(
      path.join(output, 'blind', 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    )
    await writeFile(
      path.join(output, 'blind-key.json'),
      JSON.stringify(key, null, 2) + '\n',
    )
    await writeFile(
      path.join(output, 'browser-report.json'),
      JSON.stringify(
        {
          timing: 'Local render replay, not provider end-to-end latency',
          browser: browser.version(),
          smoke: smokeResults,
          recordings: results,
        },
        null,
        2,
      ) + '\n',
    )
    const mismatches = results.filter((caseResult) =>
      Object.values(caseResult.viewports).some(
        (result) =>
          !result.sameAsOneShot ||
          result.errors.length ||
          result.fixtureChartAudit === false,
      ),
    )
    const audited = results
      .flatMap((record) => Object.values(record.viewports))
      .map((viewport) => viewport.behaviorAudit)
      .filter(Boolean)
    const behaviorFailures = audited.filter((audit) => !audit.pass).length
    console.log(
      `Chromium: synthetic interaction, arithmetic, pre-EOS paint, state preservation and viewport checks passed on ${profiles.length} viewports; ${results.length} recordings replayed; ${mismatches.length} boundary or browser errors; ${audited.length - behaviorFailures}/${audited.length} generated viewport behavior audits passed. Artifacts: ${output}`,
    )
    if (mismatches.length || (flags['require-behavior'] && behaviorFailures))
      process.exitCode = 1
  } finally {
    await browser?.close()
    await server.close()
  }
}

main().catch(function onError(error) {
  console.error(error)
  process.exitCode = 1
})
