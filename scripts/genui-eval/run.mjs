#!/usr/bin/env node
/**
 * GenUI eval runner.
 *
 * Sends every prompt in prompts.json to an OpenAI-compatible
 * `/chat/completions` endpoint, using the real Kairos system prompt read from
 * `internal/server/genui_catalog_prompt.txt`, and records the raw answer plus
 * timings and token usage. `--replay` re-records an existing directory of
 * recordings with no network at all, so the whole pipeline runs offline.
 *
 * Node standard library only.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import {
  CATALOG_PROMPT_PATH,
  EXIT_GATE_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  PROMPTS_PATH,
  SCHEMA_RUN,
  EVAL_DIR,
  REPO_ROOT,
  fail,
  isDirectory,
  isJsonFile,
  listFilesRecursive,
  listFlag,
  modelSlug,
  note,
  parseCliArgs,
  pathExists,
  readJsonFile,
  relativeTo,
  sha256,
  timestampSlug,
} from './lib/common.mjs'

const DEFAULT_CONCURRENCY = 1
const DEFAULT_TEMPERATURE = 0.7
const DEFAULT_TIMEOUT_MS = 180_000
const SPEC_FENCE = '```spec'

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2))
  if (flags.help === true) {
    printUsage()
    process.exit(EXIT_OK)
  }

  const promptsFile =
    typeof flags.prompts === 'string' ? flags.prompts : PROMPTS_PATH
  const { prompts, sha: promptsSha } = await loadPrompts(promptsFile)
  const selected = selectPrompts(prompts, flags)
  if (selected.length === 0) {
    fail(
      `no prompts matched (categories: ${listFlag(flags.category).join(', ') || 'all'}, only: ${
        listFlag(flags.only).join(', ') || 'none'
      })`,
    )
  }

  const outRoot = path.resolve(
    typeof flags.out === 'string' ? flags.out : path.join(EVAL_DIR, 'results'),
  )

  if (typeof flags.replay === 'string') {
    await replayRun({
      replayDir: path.resolve(flags.replay),
      outRoot,
      prompts,
      promptsSha,
      promptsFile,
      selected,
    })
    return
  }

  await liveRun({ outRoot, selected, promptsSha, promptsFile, flags })
}

/** prompts.json is the contract for both the runner and the scorer. */
async function loadPrompts(promptsFile) {
  let parsed
  try {
    parsed = await readJsonFile(promptsFile)
  } catch (error) {
    fail(
      `cannot read prompts from ${promptsFile}: ${error.message}\n` +
        'Pass --prompts <file> or check that scripts/genui-eval/prompts.json exists.',
    )
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    fail(
      `${promptsFile} must contain a non-empty array of { id, category, prompt }`,
    )
  }
  const problems = []
  const seen = new Set()
  parsed.forEach(function validate(entry, index) {
    if (!entry || typeof entry !== 'object') {
      problems.push(`entry ${index} is not an object`)
      return
    }
    for (const key of ['id', 'category', 'prompt']) {
      if (typeof entry[key] !== 'string' || entry[key].trim() === '') {
        problems.push(`entry ${index} is missing a non-empty "${key}"`)
      }
    }
    if (typeof entry.id === 'string') {
      if (seen.has(entry.id)) problems.push(`duplicate id "${entry.id}"`)
      seen.add(entry.id)
    }
  })
  if (problems.length > 0) {
    fail(`${promptsFile} is malformed:\n  - ${problems.join('\n  - ')}`)
  }
  const raw = await readFile(promptsFile, 'utf8')
  return { prompts: parsed, sha: sha256(raw) }
}

function selectPrompts(prompts, flags) {
  const categories = new Set(listFlag(flags.category))
  const only = new Set(listFlag(flags.only))
  return prompts.filter(function matches(entry) {
    if (categories.size > 0 && !categories.has(entry.category)) return false
    if (only.size > 0 && !only.has(entry.id)) return false
    return true
  })
}

async function loadSystemPrompt(promptPath) {
  if (!(await pathExists(promptPath))) {
    fail(
      `missing system prompt at ${promptPath}\n` +
        'The harness reads the real prompt from the server so it cannot drift from production.',
    )
  }
  const raw = await readFile(promptPath, 'utf8')
  const prompt = raw.trim()
  if (!prompt) fail(`${promptPath} is empty`)
  return {
    prompt,
    sha: sha256(prompt),
    bytes: Buffer.byteLength(prompt, 'utf8'),
  }
}

function readConfig(flags, { dryRun = false } = {}) {
  const baseUrl = process.env.GENUI_EVAL_BASE_URL
  const apiKey = process.env.GENUI_EVAL_API_KEY
  const model = process.env.GENUI_EVAL_MODEL ?? flags.model
  const missing = []
  if (!baseUrl) missing.push('GENUI_EVAL_BASE_URL')
  if (!model || model === true) missing.push('GENUI_EVAL_MODEL')
  const remoteTarget = baseUrl ? !isLocalEndpoint(baseUrl) : false
  if (!apiKey && remoteTarget) missing.push('GENUI_EVAL_API_KEY')
  if (missing.length > 0 && !dryRun) {
    fail(
      `missing configuration: ${missing.join(', ')}\n` +
        'Export them before a live run:\n' +
        '  export GENUI_EVAL_BASE_URL="https://api.openai.com/v1"\n' +
        '  export GENUI_EVAL_API_KEY="sk-..."\n' +
        '  export GENUI_EVAL_MODEL="gpt-4o-mini"\n' +
        'Or run fully offline with: node scripts/genui-eval/run.mjs --replay fixtures',
    )
  }
  // CI must never spend money or depend on a model being up: replay only.
  if (process.env.CI && process.env.GENUI_EVAL_ALLOW_LIVE !== '1' && !dryRun) {
    fail(
      'refusing to call a live model from CI (CI is set).\n' +
        'CI must use `--replay <fixtures-dir>`; set GENUI_EVAL_ALLOW_LIVE=1 to override deliberately.',
    )
  }
  return {
    baseUrl: baseUrl ?? null,
    apiKey: apiKey ?? null,
    model: model && model !== true ? String(model) : null,
  }
}

function isLocalEndpoint(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0'
    )
  } catch {
    return false
  }
}

function resolveEndpoint(baseUrl) {
  const trimmed = String(baseUrl).replace(/\/+$/, '')
  if (trimmed.endsWith('/chat/completions')) return trimmed
  return `${trimmed}/chat/completions`
}

async function liveRun({ outRoot, selected, promptsSha, promptsFile, flags }) {
  const dryRun = flags['dry-run'] === true
  const config = readConfig(flags, { dryRun })
  const promptPath =
    typeof flags['system-prompt'] === 'string'
      ? path.resolve(flags['system-prompt'])
      : CATALOG_PROMPT_PATH
  const system = await loadSystemPrompt(promptPath)
  const maxTokens = Number(flags['max-tokens'] ?? 8192)
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1)
    fail('--max-tokens must be a positive integer')
  const outputTokenField = flags['token-field'] ?? 'max_tokens'
  if (!['max_tokens', 'max_completion_tokens'].includes(outputTokenField))
    fail('--token-field must be max_tokens or max_completion_tokens')
  const topP = Number(flags['top-p'] ?? 1)
  if (!Number.isFinite(topP) || topP < 0 || topP > 1)
    fail('--top-p must be between 0 and 1')
  const temperature =
    flags.temperature === undefined
      ? DEFAULT_TEMPERATURE
      : Number(flags.temperature)
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)
    fail('--temperature must be between 0 and 2')
  const settings = { temperature, topP, maxTokens, outputTokenField }
  const concurrency = Math.max(
    1,
    Math.trunc(Number(flags.concurrency ?? DEFAULT_CONCURRENCY)) ||
      DEFAULT_CONCURRENCY,
  )
  const timeoutMs = Math.max(1000, Number(flags.timeout ?? DEFAULT_TIMEOUT_MS))
  const stream = flags['no-stream'] !== true
  const endpoint = config.baseUrl
    ? resolveEndpoint(config.baseUrl)
    : '(GENUI_EVAL_BASE_URL unset)'

  if (dryRun) {
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: 'dry-run',
          endpoint: redactEndpoint(endpoint),
          model: config.model ?? '(GENUI_EVAL_MODEL unset)',
          generationSettings: settings,
          concurrency,
          timeoutMs,
          stream,
          systemPrompt: relativeTo(REPO_ROOT, promptPath),
          systemPromptBytes: system.bytes,
          systemPromptSha256: system.sha,
          prompts: selected.map(function summary(entry) {
            return { id: entry.id, category: entry.category }
          }),
        },
        null,
        2,
      )}\n`,
    )
    return
  }

  const startedAt = new Date()
  const runDir = path.join(
    outRoot,
    timestampSlug(startedAt),
    modelSlug(config.model),
  )
  await mkdir(runDir, { recursive: true })

  note(
    `genui-eval: ${selected.length} prompt(s) → ${config.model} at ${redactEndpoint(endpoint)}`,
  )
  note(`genui-eval: writing to ${runDir}`)

  const results = []
  await runPool(selected, concurrency, async function runOne(entry) {
    const record = await runPrompt({
      entry,
      config,
      endpoint,
      system,
      promptPath,
      settings,
      timeoutMs,
      stream,
    })
    await writeFile(
      path.join(runDir, `${entry.id}.json`),
      `${JSON.stringify(record, null, 2)}\n`,
      'utf8',
    )
    results.push(record)
    const label = record.error
      ? `FAILED  ${record.error.message}`
      : `ok      ${record.textLength} chars, ${record.blocksEmitted} fence(s)`
    note(`  ${entry.id} (${entry.category}) ${label}`)
  })

  await writeIndex({ runDir, results })
  await writeRunMeta({
    runDir,
    mode: 'live',
    startedAt,
    finishedAt: new Date(),
    model: config.model,
    endpoint,
    temperature,
    generationSettings: settings,
    stream,
    timeoutMs,
    promptPath,
    concurrency,
    promptsFile,
    promptsSha,
    systemSha: system.sha,
    selected,
    results,
  })

  const failed = results.filter(function isFailed(record) {
    return Boolean(record.error)
  })
  note(
    `genui-eval: done — ${results.length - failed.length} succeeded, ${failed.length} failed`,
  )
  process.exit(failed.length > 0 ? EXIT_GATE_FAILED : EXIT_OK)
}

async function runPool(items, concurrency, worker) {
  const queue = items.slice()
  const workers = []
  const size = Math.min(concurrency, Math.max(queue.length, 1))
  for (let index = 0; index < size; index += 1) {
    workers.push(
      (async function drain() {
        while (queue.length > 0) {
          const item = queue.shift()
          if (item === undefined) return
          await worker(item)
        }
      })(),
    )
  }
  await Promise.all(workers)
}

async function runPrompt({
  entry,
  config,
  endpoint,
  system,
  promptPath,
  settings,
  timeoutMs,
  stream,
}) {
  const startedAt = new Date()
  const record = {
    schema: SCHEMA_RUN,
    id: entry.id,
    category: entry.category,
    prompt: entry.prompt,
    model: config.model,
    endpoint: redactEndpoint(endpoint),
    temperature: settings.temperature,
    generationSettings: settings,
    stream,
    systemPromptPath: relativeTo(REPO_ROOT, promptPath),
    systemPromptSha256: system.sha,
    startedAt: startedAt.toISOString(),
    latencyMs: {},
    usage: null,
    finishReason: null,
    serverModel: null,
    text: '',
    textLength: 0,
    blocksEmitted: 0,
    error: null,
  }

  try {
    const outcome = await callModel({
      endpoint,
      apiKey: config.apiKey,
      model: config.model,
      systemPrompt: system.prompt,
      userPrompt: entry.prompt,
      settings,
      timeoutMs,
      stream,
    })
    record.latencyMs = outcome.latencyMs
    record.usage = outcome.usage
    record.finishReason = outcome.finishReason
    record.serverModel = outcome.serverModel
    record.deltaTimeline = outcome.deltaTimeline ?? null
    record.text = outcome.text
    record.textLength = outcome.text.length
    record.blocksEmitted = countOccurrences(outcome.text, SPEC_FENCE)
    if (outcome.note) record.transportNote = outcome.note
  } catch (error) {
    record.error = {
      message: error.message,
      code: error.code ?? 'request_failed',
    }
    if (error.partialText) {
      record.text = error.partialText
      record.textLength = error.partialText.length
      record.blocksEmitted = countOccurrences(error.partialText, SPEC_FENCE)
    }
    if (error.latencyMs) record.latencyMs = error.latencyMs
  }
  record.finishedAt = new Date().toISOString()
  return record
}

function countOccurrences(text, needle) {
  if (!text) return 0
  let count = 0
  let index = text.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = text.indexOf(needle, index + needle.length)
  }
  return count
}

/**
 * One /chat/completions call. Streaming is the default because the time to the
 * first ```spec byte is only observable while the answer streams; a provider
 * that answers with plain JSON is handled as well and reports that timing as
 * unobservable instead of pretending.
 */
async function callModel({
  endpoint,
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  settings,
  timeoutMs,
  stream,
}) {
  const payload = {
    model,
    temperature: settings.temperature,
    top_p: settings.topP,
    [settings.outputTokenField]: settings.maxTokens,
    stream,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  }
  if (stream) payload.stream_options = { include_usage: true }

  const requestStartedAt = Date.now()
  let response
  try {
    response = await send(payload)
  } catch (error) {
    if (stream && error.retryWithoutStreamOptions) {
      delete payload.stream_options
      const fallback = await send(payload)
      return readResponse(fallback, {
        requestStartedAt,
        note: 'stream_options was rejected',
      })
    }
    throw error
  }
  return readResponse(response, { requestStartedAt })

  async function send(body) {
    const result = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      // Applies while consuming the stream as well as waiting for headers.
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!result.ok) {
      const detail = await result.text().catch(function ignore() {
        return ''
      })
      const error = new Error(
        `HTTP ${result.status} from ${redactEndpoint(endpoint)}`,
      )
      error.code = 'http_error'
      error.retryWithoutStreamOptions =
        body.stream_options !== undefined &&
        /stream_options|include_usage/i.test(detail)
      throw error
    }
    return result
  }
}

async function readResponse(
  response,
  { requestStartedAt, note: transportNote },
) {
  const startedAt = requestStartedAt ?? Date.now()
  const contentType = response.headers.get('content-type') ?? ''
  const usageAccumulator = {
    usage: null,
    finishReason: null,
    serverModel: null,
  }

  if (!/text\/event-stream/i.test(contentType)) {
    // Non-streaming body (or a provider ignoring stream: true).
    const body = await response.json()
    const choice = Array.isArray(body.choices) ? body.choices[0] : null
    const text = extractMessageText(choice)
    return {
      text,
      usage: normalizeUsage(body.usage),
      finishReason: choice?.finish_reason ?? null,
      serverModel: body.model ?? null,
      latencyMs: {
        toFirstByte: null,
        toFirstSpecFence: null,
        firstSpecFenceObservable: false,
        total: Date.now() - startedAt,
      },
      note:
        transportNote ??
        'non-streaming response: time to first spec fence is not observable',
    }
  }

  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  const deltaTimeline = []
  let firstByteAt = null
  let firstSpecFenceAt = null

  for await (const chunk of response.body) {
    if (firstByteAt === null) firstByteAt = Date.now()
    buffer += decoder.decode(chunk, { stream: true })
    let newlineIndex = buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim()
      buffer = buffer.slice(newlineIndex + 1)
      newlineIndex = buffer.indexOf('\n')
      if (!line || line.startsWith(':')) continue
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') continue
      let event
      try {
        event = JSON.parse(payload)
      } catch {
        continue
      }
      if (event.usage) usageAccumulator.usage = normalizeUsage(event.usage)
      if (event.model) usageAccumulator.serverModel = event.model
      const choice = Array.isArray(event.choices) ? event.choices[0] : null
      if (choice?.finish_reason)
        usageAccumulator.finishReason = choice.finish_reason
      const delta = extractDeltaText(choice)
      if (delta) {
        text += delta
        deltaTimeline.push([text.length, Date.now() - startedAt])
        if (firstSpecFenceAt === null && text.includes(SPEC_FENCE)) {
          // Observable at delta granularity: the fence arrived in this chunk.
          firstSpecFenceAt = Date.now()
        }
      }
    }
  }

  return {
    text,
    deltaTimeline,
    usage: usageAccumulator.usage,
    finishReason: usageAccumulator.finishReason,
    serverModel: usageAccumulator.serverModel,
    latencyMs: {
      toFirstByte: firstByteAt === null ? null : firstByteAt - startedAt,
      toFirstSpecFence:
        firstSpecFenceAt === null ? null : firstSpecFenceAt - startedAt,
      firstSpecFenceObservable: true,
      total: Date.now() - startedAt,
    },
    note: transportNote,
  }
}

function extractDeltaText(choice) {
  if (!choice) return ''
  const delta = choice.delta ?? {}
  return contentToText(delta.content)
}

function extractMessageText(choice) {
  if (!choice) return ''
  const message = choice.message ?? {}
  return contentToText(message.content)
}

function contentToText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(function partText(part) {
        if (typeof part === 'string') return part
        if (part && typeof part.text === 'string') return part.text
        return ''
      })
      .join('')
  }
  return ''
}

function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  const promptTokens = usage.prompt_tokens ?? usage.input_tokens ?? null
  const completionTokens =
    usage.completion_tokens ?? usage.output_tokens ?? null
  const totalTokens =
    usage.total_tokens ??
    (typeof promptTokens === 'number' && typeof completionTokens === 'number'
      ? promptTokens + completionTokens
      : null)
  return { promptTokens, completionTokens, totalTokens }
}

/**
 * Re-records an existing tree of recordings into a fresh timestamped run, with
 * no network. This is the path CI uses: `run.mjs --replay fixtures --out /tmp/x`.
 */
async function replayRun({
  replayDir,
  outRoot,
  prompts,
  promptsSha,
  promptsFile,
  selected,
}) {
  if (!(await isDirectory(replayDir))) {
    fail(`--replay directory not found: ${replayDir}`)
  }
  const files = await listFilesRecursive(replayDir, isJsonFile)
  if (files.length === 0) {
    fail(`no *.json recordings found under ${replayDir}`)
  }
  const byId = new Map()
  const problems = []
  for (const file of files) {
    let record
    try {
      record = await readJsonFile(file)
    } catch (error) {
      problems.push(`${relativeTo(replayDir, file)}: ${error.message}`)
      continue
    }
    const id = record?.id ?? path.basename(file, '.json')
    if (typeof record?.text !== 'string') {
      problems.push(
        `${relativeTo(replayDir, file)}: no "text" string to replay`,
      )
      continue
    }
    if (!id) {
      problems.push(`${relativeTo(replayDir, file)}: no "id"`)
      continue
    }
    if (byId.has(id)) {
      problems.push(
        `${relativeTo(replayDir, file)}: duplicate id "${id}" (also ${byId.get(id).from})`,
      )
      continue
    }
    byId.set(id, { record, from: relativeTo(replayDir, file) })
  }
  if (problems.length > 0) {
    fail(`replay input is unusable:\n  - ${problems.join('\n  - ')}`)
  }

  const wanted = new Set(
    selected.map(function id(entry) {
      return entry.id
    }),
  )
  const promptById = new Map(
    prompts.map(function index(entry) {
      return [entry.id, entry]
    }),
  )
  const chosen = []
  for (const [id, entry] of byId) {
    if (!wanted.has(id)) continue
    const prompt = promptById.get(id)
    if (!prompt) {
      fail(
        `recording "${entry.from}" uses id "${id}" which is not in ${path.basename(promptsFile)}.\n` +
          'Fixtures must reference real prompt ids so categories and expectations stay meaningful.',
      )
    }
    chosen.push({ id, prompt, record: entry.record, from: entry.from })
  }
  if (chosen.length === 0) {
    fail(
      `none of the ${byId.size} recording(s) in ${replayDir} matched the --category/--only filters`,
    )
  }
  chosen.sort(function byIdOrder(a, b) {
    return a.id.localeCompare(b.id)
  })

  const startedAt = new Date()
  const model = String(chosen[0].record.model ?? 'replay-fixture')
  const runDir = path.join(outRoot, timestampSlug(startedAt), modelSlug(model))
  await mkdir(runDir, { recursive: true })

  const results = []
  for (const entry of chosen) {
    const record = {
      ...entry.record,
      schema: SCHEMA_RUN,
      id: entry.id,
      category: entry.prompt.category,
      prompt: entry.prompt.prompt,
      model: entry.record.model ?? model,
      replayed: true,
      replayedFrom: relativeTo(replayDir, entry.from),
      recordedAt: entry.record.startedAt ?? null,
      startedAt: new Date().toISOString(),
    }
    await writeFile(
      path.join(runDir, `${entry.id}.json`),
      `${JSON.stringify(record, null, 2)}\n`,
      'utf8',
    )
    results.push(record)
    note(`  replayed ${entry.id} (${entry.prompt.category}) from ${entry.from}`)
  }

  await writeIndex({ runDir, results })
  await writeRunMeta({
    runDir,
    mode: 'replay',
    startedAt,
    finishedAt: new Date(),
    model,
    endpoint: 'replay',
    temperature: null,
    concurrency: 1,
    promptsFile,
    promptsSha,
    systemSha: null,
    selected: chosen.map(function entry(entry) {
      return entry.prompt
    }),
    results,
  })
  note(`genui-eval: replayed ${results.length} recording(s) into ${runDir}`)
  note(`genui-eval: next → node scripts/genui-eval/score.mjs ${runDir}`)
  process.exit(EXIT_OK)
}

async function writeIndex({ runDir, results }) {
  const index = results
    .map(function entry(record) {
      return {
        id: record.id,
        category: record.category,
        file: `${record.id}.json`,
        failed: Boolean(record.error),
        textLength: typeof record.text === 'string' ? record.text.length : 0,
      }
    })
    .sort(function byId(a, b) {
      return a.id.localeCompare(b.id)
    })
  await writeFile(
    path.join(runDir, 'index.json'),
    `${JSON.stringify({ schema: `${SCHEMA_RUN}#index`, model: results[0]?.model ?? null, records: index }, null, 2)}\n`,
    'utf8',
  )
}

async function writeRunMeta({
  runDir,
  mode,
  startedAt,
  finishedAt,
  model,
  endpoint,
  temperature,
  generationSettings,
  stream,
  timeoutMs,
  promptPath = CATALOG_PROMPT_PATH,
  concurrency,
  promptsFile,
  promptsSha,
  systemSha,
  selected,
  results,
}) {
  const meta = {
    schema: `${SCHEMA_RUN}#run`,
    mode,
    model,
    endpoint: redactEndpoint(endpoint),
    temperature,
    generationSettings,
    stream,
    timeoutMs,
    returnedModelIds: [
      ...new Set(results.map((entry) => entry.serverModel).filter(Boolean)),
    ].sort(),
    concurrency,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    promptsFile: relativeTo(REPO_ROOT, path.resolve(promptsFile)),
    promptsSha256: promptsSha,
    systemPromptSha256: systemSha,
    systemPromptPath: relativeTo(REPO_ROOT, promptPath),
    counts: {
      prompts: selected.length,
      recorded: results.length,
      failed: results.filter(function isFailed(record) {
        return Boolean(record.error)
      }).length,
    },
  }
  await writeFile(
    path.join(runDir, 'run.json'),
    `${JSON.stringify(meta, null, 2)}\n`,
    'utf8',
  )
}

function redactEndpoint(endpoint) {
  try {
    const url = new URL(endpoint)
    return `${url.origin}${url.pathname}`
  } catch {
    return '(endpoint unset)'
  }
}

function printUsage() {
  process.stdout.write(
    [
      'Usage: node scripts/genui-eval/run.mjs [options]',
      '',
      'Live run (needs network + credentials):',
      '  GENUI_EVAL_BASE_URL=https://api.openai.com/v1 \\',
      '  GENUI_EVAL_API_KEY=sk-... \\',
      '  GENUI_EVAL_MODEL=gpt-4o-mini \\',
      '  node scripts/genui-eval/run.mjs --concurrency 2 --temperature 0.7',
      '',
      'Offline replay of checked-in recordings (no network, no key):',
      '  node scripts/genui-eval/run.mjs --replay scripts/genui-eval/fixtures --out /tmp/genui',
      '',
      'Options:',
      '  --replay <dir>      re-record recordings from <dir> instead of calling a model',
      '  --out <dir>         results root (default scripts/genui-eval/results)',
      '  --category <list>   comma separated categories to run (repeatable)',
      '  --only <list>       comma separated prompt ids to run (repeatable)',
      '  --concurrency <n>   parallel requests (default 1)',
      '  --temperature <n>   sampling temperature (default 0.7)',
      '  --top-p <n>         nucleus sampling (default 1)',
      '  --max-tokens <n>    output token budget (default 8192)',
      '  --token-field <s>   max_tokens or max_completion_tokens',
      '  --system-prompt <p> override the embedded prompt file for comparisons',
      '  --prompts <file>    prompt corpus (default scripts/genui-eval/prompts.json)',
      '  --timeout <ms>      per-request timeout (default 180000)',
      '  --model <name>      fallback for GENUI_EVAL_MODEL',
      '  --no-stream         disable SSE streaming (loses first-fence latency)',
      '  --dry-run           print the resolved plan without calling the model',
      '',
      'Exit codes: 0 ok, 1 some prompts failed, 2 configuration/usage error.',
    ].join('\n') + '\n',
  )
}

main().catch(function onError(error) {
  process.stderr.write(`genui-eval run: ${error?.stack ?? error}\n`)
  process.exit(EXIT_USAGE)
})
