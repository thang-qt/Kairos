import { expect, it } from 'vitest'
import { analyseBlock, parseAnswer } from './spec-parser.mjs'

it('resolves state-backed repeat sources in recorded answers', function () {
  const patch = (path, value) => JSON.stringify({ op: 'add', path, value })
  const lines = [
    '```spec',
    patch('/root', 'rows'),
    patch('/elements/rows', {
      type: 'Stack',
      props: {},
      children: ['item'],
      repeat: { statePath: '/list' },
    }),
    patch('/elements/item', {
      type: 'Text',
      props: { content: 'row' },
      children: [],
    }),
    patch('/state/list', ['one']),
    '```',
  ]
  const answer = parseAnswer(lines.join('\n'))
  expect(analyseBlock(answer.blocks[0]).emptyRepeatSources).toEqual([])
  lines.splice(-2, 1)
  const missing = parseAnswer(lines.join('\n'))
  expect(analyseBlock(missing.blocks[0]).emptyRepeatSources).toEqual([
    '/list (missing)',
  ])
})
