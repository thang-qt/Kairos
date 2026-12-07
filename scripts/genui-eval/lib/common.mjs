import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * Shared plumbing for the GenUI eval scripts: paths, JSON helpers, CLI parsing
 * and small formatting utilities. Node standard library only — the harness has
 * no dependencies so it runs from a clean checkout with no install step.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const EVAL_DIR = path.resolve(HERE, '..')
export const REPO_ROOT = path.resolve(EVAL_DIR, '..', '..')
/** The one true system prompt: read from the server, never duplicated here. */
export const CATALOG_PROMPT_PATH = path.join(
  REPO_ROOT,
  'internal',
  'server',
  'genui_catalog_prompt.txt',
)
export const PROMPTS_PATH = path.join(EVAL_DIR, 'prompts.json')
export const FIXTURES_DIR = path.join(EVAL_DIR, 'fixtures')
export const SCHEMA_RUN = 'kairos-genui-eval-run/1'
export const SCHEMA_SCORES = 'kairos-genui-eval-scores/1'

/** Categories whose prompts supply real data the model must not invent. */
export const DATA_CATEGORIES = new Set(['data-comparison', 'dashboards'])
export const TEXT_ONLY_CATEGORY = 'prose-only'

/** Exit codes, shared so the three scripts agree on what a failure means. */
export const EXIT_OK = 0
export const EXIT_GATE_FAILED = 1
export const EXIT_USAGE = 2

export function fail(message, code = EXIT_USAGE) {
  process.stderr.write(`error: ${message}\n`)
  process.exit(code)
}

export function note(message) {
  process.stderr.write(`${message}\n`)
}

/**
 * Minimal argv parser: `--key value`, `--key=value`, `--flag`, repeatable keys
 * become arrays under the same name.
 */
export function parseCliArgs(argv) {
  const flags = Object.create(null)
  const positional = []
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) {
      positional.push(token)
      continue
    }
    const body = token.slice(2)
    let key = body
    let value
    const eq = body.indexOf('=')
    if (eq >= 0) {
      key = body.slice(0, eq)
      value = body.slice(eq + 1)
    } else {
      const next = argv[index + 1]
      if (next !== undefined && !next.startsWith('--')) {
        value = next
        index += 1
      } else {
        value = true
      }
    }
    const existing = flags[key]
    if (existing === undefined) {
      flags[key] = value
    } else if (Array.isArray(existing)) {
      existing.push(value)
    } else {
      flags[key] = [existing, value]
    }
  }
  return { flags, positional }
}

/** A repeatable flag as a flat list of non-empty strings. */
export function listFlag(value) {
  if (value === undefined || value === true || value === null) return []
  const raw = Array.isArray(value) ? value : [value]
  return raw
    .flatMap(function split(entry) {
      return String(entry).split(',')
    })
    .map(function trim(entry) {
      return entry.trim()
    })
    .filter(Boolean)
}

export function numberFlag(value, fallback) {
  if (value === undefined || value === true || value === null) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return parsed
}

export async function readJsonFile(filePath) {
  const raw = await readFile(filePath, 'utf8')
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new Error(`${filePath} is not valid JSON: ${error.message}`)
  }
}

export async function readTextFile(filePath) {
  return readFile(filePath, 'utf8')
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

export async function pathExists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

export async function isDirectory(target) {
  try {
    const info = await stat(target)
    return info.isDirectory()
  } catch {
    return false
  }
}

/** Recursively collected file paths matching `predicate`, sorted for stability. */
export async function listFilesRecursive(dir, predicate) {
  const found = []
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true })
    entries.sort(function byName(a, b) {
      return a.name.localeCompare(b.name)
    })
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (entry.isFile() && predicate(full)) found.push(full)
    }
  }
  await walk(dir)
  return found
}

export function isJsonFile(filePath) {
  return filePath.endsWith('.json') && !isGeneratedArtifact(filePath)
}

/** Files the harness writes itself; never mistaken for recordings. */
export function isGeneratedArtifact(filePath) {
  const base = path.basename(filePath)
  return base === 'index.json' || base === 'run.json' || base === 'scores.json'
}

/** Filesystem-safe, sortable folder name for a run: 2025-01-31T09-15-02Z. */
export function timestampSlug(date = new Date()) {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/:/g, '-')
}

export function modelSlug(model) {
  const slug = String(model ?? 'unknown-model')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'unknown-model'
}

export function relativeTo(root, target) {
  const relative = path.relative(root, target)
  // Paths outside the repo (a /tmp run, a CI workspace) read better absolute.
  if (!relative) return '.'
  const normalized = relative.split(path.sep).join('/')
  if (normalized.startsWith('..')) return target.split(path.sep).join('/')
  return normalized
}

export function formatMs(milliseconds) {
  if (!Number.isFinite(milliseconds)) return '—'
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`
  return `${(milliseconds / 1000).toFixed(2)} s`
}

export function formatRatio(value) {
  return `${(value * 100).toFixed(0)}%`
}

/** Nine-month-average friendly mean that ignores missing values. */
export function mean(values) {
  const usable = values.filter(function isFiniteNumber(value) {
    return Number.isFinite(value)
  })
  if (usable.length === 0) return null
  const total = usable.reduce(function add(sum, value) {
    return sum + value
  }, 0)
  return total / usable.length
}

export function formatMean(value, digits = 1) {
  if (!Number.isFinite(value)) return '—'
  return value.toFixed(digits)
}

export function escapeCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n+/g, ' ')
}
