/**
 * The turn/end hook must read ONLY real user messages. Internal pipe events
 * (runtime-context, skill-catalog, agent-message, compact-checkpoint) travel as
 * user/message with a source.kind marker; if they leak in, they become "rules"
 * nobody ever gave — permanent noise injected on every future turn.
 */
import assert from 'node:assert/strict'
import { userTextsOfTurn } from '../lib/skill-hook.js'

let n = 0
const check = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`) }

const events = [
  { type: 'turn/start', data: { turn: 3 } },
  { type: 'user/message', data: { turn: 3, text: '必须先查契约再改 Host 状态。' } },
  { type: 'user/message', data: { turn: 3, source: { kind: 'runtime-context' }, text: '当前时间是 2026-12-03' } },
  { type: 'user/message', data: { turn: 3, source: { kind: 'skill-catalog' }, text: '可用技能：反思、设计' } },
  { type: 'user/message', data: { turn: 3, source: { kind: 'agent-message' }, text: '子代理回报：已完成' } },
  { type: 'user/message', data: { turn: 3, source: { kind: 'compact-checkpoint' }, text: '' } },
  { type: 'assistant/message', data: { turn: 3, text: '好的' } },
  { type: 'tool/result', data: { turn: 3, text: 'edit error: old_string was not found' } },
  { type: 'user/message', data: { turn: 2, text: '上一轮的话' } },
  { type: 'user/message', data: { turn: 3, source: { kind: 'user' }, text: '另一个真实纠正' } },
  { type: 'user/message', data: { turn: 3, content: '用 content 字段的用户消息' } },
]

check('only plain user messages survive', () => {
  const got = userTextsOfTurn(events, 3)
  assert.deepEqual(got, ['必须先查契约再改 Host 状态。', '另一个真实纠正', '用 content 字段的用户消息'])
})

check('no internal pipe event becomes a rule', () => {
  const got = userTextsOfTurn(events, 3).join(' ')
  assert.equal(got.includes('runtime-context'), false)
  assert.equal(got.includes('skill-catalog'), false)
  assert.equal(got.includes('子代理回报'), false)
  assert.equal(got.includes('当前时间'), false)
})

check('tool errors never enter', () => {
  assert.equal(userTextsOfTurn(events, 3).join(' ').includes('old_string was not found'), false)
})

check('other turns are excluded', () => {
  assert.equal(userTextsOfTurn(events, 3).includes('上一轮的话'), false)
})

check('empty input is safe', () => {
  assert.deepEqual(userTextsOfTurn(undefined, 3), [])
  assert.deepEqual(userTextsOfTurn([], 3), [])
})

console.log(`\n${n} hook-filter checks passed`)
