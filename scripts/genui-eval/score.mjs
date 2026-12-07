#!/usr/bin/env node
/**
 * GenUI eval scorer — fully offline.
 *
 * Reads a recorded run (results/<timestamp>/<model-slug>/) and scores what the
 * model actually produced: whether each ```spec fence parses into a renderable
 * tree under the same rules the Kairos client enforces, whether the answer
 * wasted a fence on a prose question, whether results are derived or hardcoded,
 * and whether the data on screen came from the user.
 *
 * Every failure carries a reason string, never a bare boolean. Exit code 1 when
 * scoring finds errors, so this can gate later steps.
 *
 * Node standard library only.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import {
  DATA_CATEGORIES,
  EVAL_DIR,
  EXIT_GATE_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  PROMPTS_PATH,
  SCHEMA_SCORES,
  TEXT_ONLY_CATEGORY,
  fail,
  isDirectory,
  isGeneratedArtifact,
  listFilesRecursive,
  mean,
  note,
  parseCliArgs,
  pathExists,
  readJsonFile,
  relativeTo,
  REPO_ROOT,
  sha256,
} from './lib/common.mjs'
import {
  LIMITS,
  analyseBlock,
  getByPath,
  parseAnswer,
} from './lib/spec-parser.mjs'
import { compareGrounding } from './lib/grounding.mjs'

/** Categories whose answers should carry a generated interface. */
const INTERACTIVE_CATEGORIES = new Set([
  'calculators',
  'simulations',
  'trig-geometry',
  'converters',
])

async function main() {
  const { flags, positional } = parseCliArgs(process.argv.slice(2))
  if (flags.help === true) {
    printUsage()
    process.exit(EXIT_OK)
  }

  const target = positional[0] ?? path.join(EVAL_DIR, 'results')
  const input = path.resolve(target)
  if (!(await pathExists(input))) {
    fail(
      `nothing to score at ${target}\n` +
        'Record answers first, e.g.\n' +
        '  node scripts/genui-eval/run.mjs --replay scripts/genui-eval/fixtures --out /tmp/genui\n' +
        '  node scripts/genui-eval/score.mjs /tmp/genui',
    )
  }
  const records = await collectRecords(input)
  if (records.length === 0) {
    fail(
      `no recordings found at ${input}\n` +
        'Record some with `node scripts/genui-eval/run.mjs --replay scripts/genui-eval/fixtures --out /tmp/genui` first.',
    )
  }

  const promptsFile =
    typeof flags.prompts === 'string' ? flags.prompts : PROMPTS_PATH
  const promptsRaw = await readJsonFile(promptsFile).catch(
    function onError(error) {
      fail(`cannot read prompts from ${promptsFile}: ${error.message}`)
    },
  )
  const promptById = new Map(
    promptsRaw.map(function index(entry) {
      return [entry.id, entry]
    }),
  )

  const scored = []
  for (const record of records) {
    scored.push(scoreRecord(record, promptById.get(record.value.id)))
  }

  const summary = summarise(scored)
  const payload = {
    schema: SCHEMA_SCORES,
    scoredAt: new Date().toISOString(),
    source: relativeTo(REPO_ROOT, input),
    promptsFile: relativeTo(REPO_ROOT, path.resolve(promptsFile)),
    promptsSha256: sha256(JSON.stringify(promptsRaw)),
    parser: { source: 'src/features/genui/split-spec-text.ts', limits: LIMITS },
    summary,
    records: scored,
  }

  const outPath = resolveOutPath(flags, input)
  await mkdir(path.dirname(outPath), { recursive: true })
  await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')

  printSummary(payload, outPath)
  const errors = scored.reduce(function count(total, record) {
    return total + record.errors.length
  }, 0)
  if (errors > 0 && flags.soft !== true) process.exit(EXIT_GATE_FAILED)
  process.exit(EXIT_OK)
}

/**
 * Records come as one file per prompt. A directory may be a model directory, a
 * timestamp directory of several models, or a fixtures tree.
 */
async function collectRecords(input) {
  const files = []
  if (await isDirectory(input)) {
    const found = await listFilesRecursive(
      input,
      function isCandidate(filePath) {
        return filePath.endsWith('.json') && !isGeneratedArtifact(filePath)
      },
    )
    files.push(...found)
  } else {
    files.push(input)
  }
  const records = []
  const problems = []
  for (const file of files) {
    let value
    try {
      value = await readJsonFile(file)
    } catch (error) {
      problems.push(`${file}: ${error.message}`)
      continue
    }
    if (!value || typeof value !== 'object' || typeof value.id !== 'string') {
      problems.push(`${file}: not a recording (no "id")`)
      continue
    }
    if (typeof value.text !== 'string') {
      problems.push(`${file}: not a recording (no "text" string)`)
      continue
    }
    records.push({ file, value })
  }
  if (problems.length > 0) {
    fail(`cannot score these files:\n  - ${problems.join('\n  - ')}`)
  }
  records.sort(function byId(a, b) {
    return a.value.id.localeCompare(b.value.id)
  })
  return records
}

function resolveOutPath(flags, input) {
  if (typeof flags.out === 'string') return path.resolve(flags.out)
  if (!input.endsWith('.json')) return path.join(input, 'scores.json')
  return path.join(path.dirname(input), 'scores.json')
}

/** One record → one score entry, with reasons for every judgement made. */
function scoreRecord(record, prompt) {
  const value = record.value
  const id = value.id
  if (!prompt) {
    fail(
      `recording ${relativeTo(REPO_ROOT, record.file)} has id "${id}" which is not in prompts.json.\n` +
        'A recording must map to a prompt so the harness knows what was asked and what the answer should be.',
    )
  }
  const category = prompt.category
  const textOnly = category === TEXT_ONLY_CATEGORY
  const dataBearing = DATA_CATEGORIES.has(category)
  const analysis = parseAnswer(value.text)
  const errors = []
  const warnings = []

  if (value.category && value.category !== category) {
    warnings.push({
      severity: 'warning',
      code: 'category_drift',
      message: `recording says category "${value.category}" but prompts.json says "${category}"; scoring used prompts.json`,
    })
  }

  const blocks = analysis.blocks.map(function scoreBlock(block, index) {
    return scoreBlockDetails(block, index, { category, dataBearing })
  })

  // "Surrounded by prose" is judged per block: is there readable text anywhere
  // before it, and anywhere after it? A fence with neither is a wall of JSONL.
  const blockPositions = analysis.segments.reduce(function collect(
    found,
    segment,
    index,
  ) {
    if (segment.kind === 'block') found.push(index)
    return found
  }, [])
  const proseIndexes = analysis.segments.reduce(function collect(
    found,
    segment,
    index,
  ) {
    if (segment.kind === 'text' && segment.text.trim().length > 0)
      found.push(index)
    return found
  }, [])
  blockPositions.forEach(function annotate(position, order) {
    const block = blocks[order]
    if (!block) return
    block.proseBefore = proseIndexes.some(function before(proseIndex) {
      return proseIndex < position
    })
    block.proseAfter = proseIndexes.some(function after(proseIndex) {
      return proseIndex > position
    })
  })

  const totalElements = blocks.reduce(function sum(total, block) {
    return total + block.tree.elementCount
  }, 0)
  const validBlocks = blocks.filter(function isValid(block) {
    return block.valid
  }).length
  const invalidBlocks = blocks.length - validBlocks

  if (value.error) {
    errors.push({
      severity: 'error',
      code: 'run_failed',
      message: `the request never produced an answer: ${value.error.message}`,
    })
  }

  if (analysis.droppedFences > 0) {
    errors.push({
      severity: 'error',
      code: 'block_cap',
      message: `${analysis.droppedFences} fence(s) past the ${LIMITS.maxBlocks}-block cap were dropped by the renderer`,
    })
  }

  if (textOnly) {
    if (blocks.length > 0) {
      errors.push({
        severity: 'error',
        code: 'text_only_violation',
        message: `this prompt wants prose only, but the answer emitted ${blocks.length} \`\`\`spec fence(s)`,
      })
    }
    if (value.text.trim() === '') {
      errors.push({
        severity: 'error',
        code: 'empty_answer',
        message: 'the answer is empty',
      })
    }
  } else {
    if (blocks.length === 0) {
      errors.push({
        severity: 'error',
        code: 'no_fence',
        message: `this ${category} prompt invites an interface, but the answer has no \`\`\`spec fence`,
      })
    }
    if (blocks.length > 0 && !analysis.segments.some(isProse)) {
      warnings.push({
        severity: 'warning',
        code: 'no_prose',
        message: 'the answer is all spec fences and no prose',
      })
    }
  }
  if (analysis.unterminatedFence) {
    warnings.push({
      severity: 'warning',
      code: 'unterminated_fence',
      message:
        'the answer ends inside an open ```spec fence; the block was scored as it stands',
    })
  }

  // Prose must surround each block: the prompt asks for 1-3 sentences, the UI,
  // then any follow-up. A wall of JSON with no words is a quality failure.
  const firstBlockIndex = analysis.segments.findIndex(isBlockSegment)
  const lastBlockIndex = analysis.segments.reduce(function lastIndex(
    found,
    segment,
    index,
  ) {
    return segment.kind === 'block' ? index : found
  }, -1)
  if (firstBlockIndex > -1) {
    const before = analysis.segments
      .slice(0, firstBlockIndex)
      .some(function hasText(segment) {
        return segment.kind === 'text' && segment.text.trim().length > 0
      })
    const after = analysis.segments
      .slice(lastBlockIndex + 1)
      .some(function hasText(segment) {
        return segment.kind === 'text' && segment.text.trim().length > 0
      })
    if (!before) {
      warnings.push({
        severity: 'warning',
        code: 'prose_missing_before',
        message: 'the first spec fence appears with no prose introducing it',
      })
    }
    if (!after) {
      warnings.push({
        severity: 'warning',
        code: 'prose_missing_after',
        message: 'the answer ends on a spec fence with no closing prose',
      })
    }
  }

  // Include block-level reasons at record level so a caller never has to dig.
  for (const block of blocks) {
    for (const reason of block.reasons) {
      const sink = reason.severity === 'error' ? errors : warnings
      sink.push({ ...reason, block: block.index, fenced: block.fenced })
    }
  }

  const stateUsage = blocks[0]?.usage ?? null
  const grounding = dataBearing
    ? compareGrounding(prompt.prompt, mergeStates(analysis.blocks))
    : {
        applicable: false,
        verdict: 'not-applicable',
        reason: 'category does not supply data',
      }

  if (grounding.applicable) {
    const unmatched = grounding.unmatchedSample
      .map(function describe(entry) {
        return `${entry.path}=${entry.value}`
      })
      .join(', ')
    if (grounding.verdict === 'fabricated') {
      errors.push({
        severity: 'error',
        code: 'fabricated_data',
        message:
          `none of the ${grounding.stateNumberCount} numbers in the spec state appear in the prompt ` +
          `(0/${grounding.stateNumberCount} matched). The user supplied data; the interface shows different data.` +
          (unmatched ? ` Unmatched: ${unmatched}.` : ''),
      })
    } else if (grounding.verdict === 'partly-grounded') {
      warnings.push({
        severity: 'warning',
        code: 'ungrounded_data',
        message:
          `${grounding.matchedCount}/${grounding.stateNumberCount} state numbers appear in the prompt` +
          (unmatched ? `; unmatched: ${unmatched}` : ''),
      })
    }
  }

  return {
    id,
    category,
    model: value.model ?? null,
    prompt: prompt.prompt,
    source: relativeTo(REPO_ROOT, record.file),
    expectations: {
      textOnly,
      wantsInterface: !textOnly,
      dataBearing,
    },
    valid: errors.length === 0,
    errors,
    warnings,
    textOnly: {
      expected: textOnly,
      violated: textOnly && blocks.length > 0,
      fencesEmitted: blocks.length,
    },
    prose: {
      segments: analysis.segments.filter(isProse).length,
      hasProse: analysis.segments.some(isProse),
    },
    blocks,
    totals: {
      blocks: blocks.length,
      validBlocks,
      invalidBlocks,
      elements: totalElements,
      maxDepth: blocks.reduce(function max(found, block) {
        return Math.max(found, block.tree.depth)
      }, 0),
      expandedNodes: blocks.reduce(function max(found, block) {
        return Math.max(found, block.tree.expandedNodes)
      }, 0),
      patches: blocks.reduce(function sum(total, block) {
        return total + block.patches
      }, 0),
      droppedPatchLines: blocks.reduce(function sum(total, block) {
        return total + block.droppedLines.length
      }, 0),
    },
    firstBlockUsage: stateUsage,
    grounding,
    run: {
      startedAt: value.startedAt ?? null,
      firstSpecFenceMs: value.latencyMs?.toFirstSpecFence ?? null,
      firstSpecFenceObservable:
        value.latencyMs?.firstSpecFenceObservable ?? false,
      totalLatencyMs: value.latencyMs?.total ?? null,
      usage: value.usage ?? null,
      replayed: value.replayed === true,
    },
  }
}

function isProse(segment) {
  return segment.kind === 'text' && segment.text.trim().length > 0
}

function isBlockSegment(segment) {
  return segment.kind === 'block'
}

/** One block: what the renderer would do with it, and why. */
function scoreBlockDetails(block, index, { category, dataBearing }) {
  const tree = analyseBlock(block)
  const reasons = []
  const spec = block.spec ?? {}
  const state = spec.state && typeof spec.state === 'object' ? spec.state : {}

  if (block.overflow) {
    reasons.push({
      severity: 'error',
      code: block.overflow.reason,
      message: `the renderer would refuse this block entirely: ${block.overflow.detail}`,
    })
  }

  if (block.dropped.length > 0) {
    const sample = block.dropped
      .slice(0, 3)
      .map(function describe(entry) {
        return `line ${entry.line}: ${entry.message}`
      })
      .join(' | ')
    reasons.push({
      severity: 'error',
      code: 'dropped_patch_line',
      message:
        `${block.dropped.length} line(s) in this fence were silently dropped by the parser — ` +
        `everything they added is missing from the UI. ${sample}`,
    })
  }

  if (!tree.rootIsString) {
    reasons.push({
      severity: 'error',
      code: 'no_root',
      message:
        'the fence never sets /root, so the renderer has no element to start from',
    })
  } else if (!tree.rootExists) {
    reasons.push({
      severity: 'error',
      code: 'root_element_missing',
      message: `/root points at "${tree.root}" but /elements has no such key`,
    })
  }

  if (tree.missingChildKeys.length > 0) {
    reasons.push({
      severity: 'error',
      code: 'missing_child_key',
      message:
        `${tree.missingChildKeys.length} child reference(s) point at element keys that do not exist: ` +
        tree.missingChildKeys
          .map(function describe(entry) {
            return `${entry.element} → "${entry.child}"`
          })
          .join(', '),
    })
  }

  if (tree.cyclic) {
    reasons.push({
      severity: 'error',
      code: 'cyclic_children',
      message:
        'child references form a cycle, so the tree would recurse forever',
    })
  }

  if (tree.expandedNodes > LIMITS.maxExpandedNodes) {
    reasons.push({
      severity: 'error',
      code: 'expanded_budget',
      message: `repeat expansion needs ${tree.expandedNodes} nodes, over the ${LIMITS.maxExpandedNodes} cap`,
    })
  }

  if (tree.elementCount > LIMITS.maxElements) {
    reasons.push({
      severity: 'error',
      code: 'element_budget',
      message: `${tree.elementCount} elements, over the ${LIMITS.maxElements} element cap`,
    })
  }

  if (tree.emptyRepeatSources.length > 0) {
    reasons.push({
      severity: 'error',
      code: 'empty_repeat_source',
      message:
        'repeat iterates over empty or missing state, so the list renders zero rows: ' +
        tree.emptyRepeatSources.join(', '),
    })
  }

  const usesState =
    tree.usage.stateRefs > 0 ||
    tree.usage.repeats > 0 ||
    tree.usage.itemRefs > 0
  if (usesState && !tree.stateDefined) {
    reasons.push({
      severity: 'error',
      code: 'state_missing',
      message:
        'elements read from $state/repeat but the fence has no /state patches',
    })
  }

  const dangling = []
  for (const statePath of tree.usage.stateRefPaths) {
    if (getByPath(state, statePath) === undefined) dangling.push(statePath)
  }
  if (dangling.length > 0) {
    reasons.push({
      severity: 'error',
      code: 'dangling_state_ref',
      message: `$state reads that resolve to nothing: ${dangling.join(', ')}`,
    })
  }

  const missingBindings = []
  for (const statePath of tree.usage.bindStatePaths) {
    if (getByPath(state, statePath) === undefined)
      missingBindings.push(statePath)
  }
  if (missingBindings.length > 0) {
    reasons.push({
      severity: 'warning',
      code: 'unseeded_binding',
      message: `bound controls have no initial state value: ${missingBindings.join(', ')}`,
    })
  }

  if (!block.fenced) {
    reasons.push({
      severity: 'warning',
      code: 'unfenced_patch',
      message:
        'patch lines appear outside a ```spec fence; they still render, but only because the parser is lenient',
    })
  }
  if (block.fenced && !block.closed) {
    reasons.push({
      severity: 'warning',
      code: 'unclosed_fence',
      message: 'the ```spec fence is never closed',
    })
  }

  const interactive = tree.usage.bindState > 0 || tree.usage.repeats > 0
  if (interactive && tree.usage.computed === 0 && tree.usage.stateRefs === 0) {
    reasons.push({
      severity: 'warning',
      code: 'no_derived_values',
      message:
        'controls are bound to state but nothing derives from it ($computed/"expr" or $state), ' +
        'so moving a control changes nothing',
    })
  }
  if (
    INTERACTIVE_CATEGORIES.has(category) &&
    !interactive &&
    tree.usage.computed === 0 &&
    tree.usage.stateRefs === 0
  ) {
    reasons.push({
      severity: 'warning',
      code: 'hardcoded_numbers',
      message:
        'nothing is derived ($computed) and nothing reads from state, so every number on screen is a hardcoded literal',
    })
  }
  if (tree.rootExists && tree.elementCount > 0 && tree.expandedNodes === 0) {
    reasons.push({
      severity: 'error',
      code: 'unreachable_tree',
      message: 'no element is reachable from /root',
    })
  }
  if (
    dataBearing &&
    tree.stateArraySizes &&
    Object.keys(tree.stateArraySizes).length === 0
  ) {
    const tableLike = Object.values(tree.elementTypes).some(
      function isChart(type) {
        return /Chart|Table|Metric/.test(type)
      },
    )
    if (tableLike) {
      reasons.push({
        severity: 'warning',
        code: 'no_state_rows',
        message:
          'chart/table components are present but the spec seeds no state array for their rows',
      })
    }
  }

  // One reason per failure code: an overflow already explains a cycle, so the
  // standalone cycle check must not repeat it.
  const unique = []
  const seenCodes = new Set()
  for (const reason of reasons) {
    if (seenCodes.has(reason.code)) continue
    seenCodes.add(reason.code)
    unique.push(reason)
  }

  const errors = unique.filter(function isError(reason) {
    return reason.severity === 'error'
  })
  return {
    index,
    id: block.id,
    fenced: block.fenced,
    closed: block.closed,
    firstLine: block.lineStart,
    patches: block.patchCount,
    applied: block.appliedCount,
    droppedLines: block.dropped.slice(0, 5),
    droppedLineCount: block.dropped.length,
    overflow: block.overflow,
    valid: errors.length === 0,
    reasons: unique,
    tree: {
      root: tree.root,
      rootExists: tree.rootExists,
      elementCount: tree.elementCount,
      elementKeys: tree.elementKeys,
      elementTypes: tree.elementTypes,
      depth: tree.depth,
      expandedNodes: tree.expandedNodes,
      cyclic: tree.cyclic,
      runaway: tree.runaway,
      childRefCount: tree.childRefCount,
      missingChildKeys: tree.missingChildKeys,
      stateKeys: tree.stateKeys,
      stateArraySizes: tree.stateArraySizes,
      emptyRepeatSources: tree.emptyRepeatSources,
    },
    usage: tree.usage,
  }
}

/** Several fences in one answer: their state is what the user was shown. */
function mergeStates(blocks) {
  const merged = {}
  for (const block of blocks) {
    const state = block.spec?.state
    if (state && typeof state === 'object' && !Array.isArray(state)) {
      Object.assign(merged, state)
    }
  }
  return merged
}

function summarise(records) {
  const byCategory = new Map()
  for (const record of records) {
    const bucket = byCategory.get(record.category) ?? {
      prompts: 0,
      recordsValid: 0,
      blocks: 0,
      validBlocks: 0,
      blocksPerRecord: [],
      elementTotals: [],
      textOnlyPrompts: 0,
      textOnlyViolations: 0,
      errors: 0,
      warnings: 0,
    }
    bucket.prompts += 1
    if (record.valid) bucket.recordsValid += 1
    bucket.blocks += record.totals.blocks
    bucket.validBlocks += record.totals.validBlocks
    bucket.blocksPerRecord.push(record.totals.blocks)
    bucket.elementTotals.push(record.totals.elements)
    if (record.textOnly.expected) {
      bucket.textOnlyPrompts += 1
      if (record.textOnly.violated) bucket.textOnlyViolations += 1
    }
    bucket.errors += record.errors.length
    bucket.warnings += record.warnings.length
    byCategory.set(record.category, bucket)
  }

  const categories = {}
  for (const [name, bucket] of byCategory) {
    categories[name] = {
      prompts: bucket.prompts,
      recordsValid: bucket.recordsValid,
      blocks: bucket.blocks,
      validBlocks: bucket.validBlocks,
      validBlockRate:
        bucket.blocks === 0 ? null : bucket.validBlocks / bucket.blocks,
      meanBlocks: mean(bucket.blocksPerRecord),
      meanElements: mean(bucket.elementTotals),
      textOnlyPrompts: bucket.textOnlyPrompts,
      textOnlyViolations: bucket.textOnlyViolations,
      errors: bucket.errors,
      warnings: bucket.warnings,
    }
  }

  const allBlocks = records.reduce(function sum(total, record) {
    return total + record.totals.blocks
  }, 0)
  const validBlockCount = records.reduce(function sum(total, record) {
    return total + record.totals.validBlocks
  }, 0)
  return {
    records: records.length,
    validRecords: records.filter(function isValid(record) {
      return record.valid
    }).length,
    invalidRecords: records.filter(function isInvalid(record) {
      return !record.valid
    }).length,
    blocks: allBlocks,
    validBlocks: validBlockCount,
    invalidBlocks: allBlocks - validBlockCount,
    validBlockRate: allBlocks === 0 ? null : validBlockCount / allBlocks,
    meanBlocks: mean(
      records.map(function blocks(record) {
        return record.totals.blocks
      }),
    ),
    meanElements: mean(
      records.map(function elements(record) {
        return record.totals.elements
      }),
    ),
    textOnlyPrompts: records.filter(function isTextOnly(record) {
      return record.textOnly.expected
    }).length,
    textOnlyViolations: records.filter(function isViolation(record) {
      return record.textOnly.violated
    }).length,
    errors: records.reduce(function sum(total, record) {
      return total + record.errors.length
    }, 0),
    warnings: records.reduce(function sum(total, record) {
      return total + record.warnings.length
    }, 0),
    byCategory: categories,
  }
}

function printSummary(payload, outPath) {
  const { summary } = payload
  const lines = []
  lines.push(
    `genui-eval score: ${summary.records} record(s) from ${payload.source}`,
  )
  lines.push(
    `  records: ${summary.validRecords} pass, ${summary.invalidRecords} fail | ` +
      `blocks: ${summary.validBlocks}/${summary.blocks} valid | ` +
      `text-only violations: ${summary.textOnlyViolations}/${summary.textOnlyPrompts}`,
  )
  for (const record of payload.records) {
    const status = record.valid ? 'PASS' : 'FAIL'
    lines.push(
      `  ${status} ${record.id} [${record.category}] blocks=${record.totals.blocks} ` +
        `valid=${record.totals.validBlocks} elements=${record.totals.elements} ` +
        `depth=${record.totals.maxDepth}`,
    )
    for (const reason of record.errors) {
      lines.push(`         ✗ ${reason.code}: ${reason.message}`)
    }
    for (const reason of record.warnings) {
      lines.push(`         ! ${reason.code}: ${reason.message}`)
    }
  }
  lines.push(`  scores → ${relativeTo(REPO_ROOT, outPath)}`)
  lines.push(
    `  report → node scripts/genui-eval/report.mjs ${relativeTo(REPO_ROOT, outPath)}`,
  )
  process.stdout.write(`${lines.join('\n')}\n`)
  note(
    summary.errors > 0
      ? `genui-eval score: ${summary.errors} error(s) — gate fails`
      : 'genui-eval score: no errors',
  )
}

function printUsage() {
  process.stdout.write(
    [
      'Usage: node scripts/genui-eval/score.mjs [run-dir|recording.json] [options]',
      '',
      'Scores recorded answers offline against the parser rules Kairos uses.',
      '',
      'Options:',
      '  --out <file>       where to write scores.json (default <run-dir>/scores.json)',
      '  --prompts <file>   prompt corpus (default scripts/genui-eval/prompts.json)',
      '  --soft             always exit 0 (report-only mode; the gate is off)',
      '',
      'Exit codes: 0 all blocks valid, 1 scoring found errors, 2 usage error.',
    ].join('\n') + '\n',
  )
}

main().catch(function onError(error) {
  process.stderr.write(`genui-eval score: ${error?.stack ?? error}\n`)
  process.exit(EXIT_USAGE)
})
