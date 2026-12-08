import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { PROMPTS_PATH } from './lib/common.mjs'

const patch = [
  '```spec',
  '{"op":"add","path":"/root","value":"root"}',
  '{"op":"add","path":"/elements/root","value":{"type":"Metric","props":{"label":"Count","value":5},"children":[]}}',
  '```',
].join('\n')
const compact = [
  '```genui',
  '<Interface><Metric label="Count" value={2 + 3}/></Interface>',
  '```',
].join('\n')

it('scores both formats with production validation and pairs exactly 46 settings-matched prompts', async function () {
  const root = await mkdtemp(path.join(os.tmpdir(), 'kairos-authoring-test-'))
  try {
    const corpus = JSON.parse(await readFile(PROMPTS_PATH, 'utf8'))
    for (const arm of ['patch', 'compact']) {
      const directory = path.join(root, arm)
      await mkdir(directory)
      await Promise.all(
        corpus.map(async function writeRecording(entry, index) {
          const isCompact = arm === 'compact'
          let text =
            entry.category === 'prose-only'
              ? 'A normal Markdown answer.'
              : isCompact
                ? compact
                : patch
          if (isCompact && index === 0) text = patch
          if (isCompact && index === 1) text = ''
          if (isCompact && index === 2)
            text = compact.replace('2 + 3', 'absent + 3')
          const recording = {
            ...entry,
            model: 'same-mock-model',
            serverModel: 'same-mock-model',
            endpoint: `http://127.0.0.1:${isCompact ? 11342 : 5678}/chat/completions`,
            stream: true,
            generationSettings: {
              temperature: 0,
              topP: 1,
              maxTokens: 8192,
              outputTokenField: 'max_tokens',
            },
            systemPromptSha256: `${arm}-prompt`,
            finishReason: text ? 'stop' : 'length',
            text,
            usage: { completionTokens: isCompact ? 40 : 60 },
            error: null,
          }
          await writeFile(
            path.join(directory, `${entry.id}.json`),
            JSON.stringify(recording),
          )
        }),
      )
    }
    const command = [
      'scripts/genui-eval/compare-authoring.mjs',
      '--patch',
      path.join(root, 'patch'),
      '--compact',
      path.join(root, 'compact'),
      '--out',
      path.join(root, 'report'),
    ]
    const first = spawnSync(process.execPath, command, { encoding: 'utf8' })
    expect(first.status, first.stderr).toBe(0)
    const report = JSON.parse(
      await readFile(
        path.join(root, 'report', 'authoring-comparison.json'),
        'utf8',
      ),
    )
    expect(report.summaries.patch.validFirstPass).toBe(46)
    expect(report.summaries.compact.validFirstPass).toBe(43)
    expect(report.rows.compact[0].check.failures).toContain('wrong_format')
    expect(report.rows.compact[1].check.failures).toContain('empty_response')
    expect(report.rows.compact[2].check.failures).toContain(
      'production_diagnostics',
    )
    expect(report.rows.compact[2].check.diagnostics).not.toHaveLength(0)
    expect(report.paired.length).toBe(46)
    expect(
      report.paired.every(
        ({ completionTokenDelta }) => completionTokenDelta === -20,
      ),
    ).toBe(true)

    const firstRecording = path.join(root, 'compact', `${corpus[0].id}.json`)
    const wrongModel = JSON.parse(await readFile(firstRecording, 'utf8'))
    wrongModel.model = 'different-model'
    await writeFile(firstRecording, JSON.stringify(wrongModel))
    const second = spawnSync(process.execPath, command, { encoding: 'utf8' })
    expect(second.status).toBe(2)
    expect(second.stderr).toContain('settings drift')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
