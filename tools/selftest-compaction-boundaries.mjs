/**
 * Does the plugin's boundary math still work once a session has been compacted?
 *
 * Compaction is append-only: it writes a `compaction/summary` event and then a
 * synthetic `user/message` whose `source.kind` is `compact-checkpoint` and whose
 * `surfaceOp` replaces the summarized range. The raw events stay in the log, so
 * any code that scans raw events must skip both of those nodes — otherwise a
 * summary looks like a user prompt and the cut point lands in the wrong place.
 *
 * This exercises the real helpers through `SessionSuiteService.deleteMessage`,
 * `deleteSegment`, and `previewResend` against a synthetic log containing a
 * compaction, now replays through the active surface fold.
 *
 * Usage: node tools/selftest-compaction-boundaries.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CheckpointStore } from '../lib/checkpoints.js'
import { MemoryLedger } from '../lib/memory.js'
import { SessionSuiteService } from '../lib/service.js'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-compact-'))
const cwd = path.join(root, 'workspace')
await fs.mkdir(cwd, { recursive: true })

/** A four-turn session, compacted after turn 2, with turn 4 after the summary. */
function compactedLog() {
  return [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', surfaceOp: 'append', data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q1' }] } },
    { seq: 3, type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 1, message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'r1' }] } } },
    { seq: 4, type: 'turn/end', data: { turn: 1 } },
    { seq: 5, type: 'turn/start', data: { turn: 2 } },
    { seq: 6, type: 'user/message', surfaceOp: 'append', data: { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q2' }] } },
    { seq: 7, type: 'assistant/message', surfaceOp: 'append', data: { turn: 2, step: 1, message: { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'r2' }] } } },
    { seq: 8, type: 'turn/end', data: { turn: 2 } },
    // --- compaction of turns 1-2: real DSH names the first/last active surface nodes ---
    { seq: 9, type: 'compaction/summary', data: { compactionId: 'c1', summary: 'SUMMARY', shadowedRange: { start: 2, end: 7 }, shadowedSeqs: [2, 3, 6, 7], shadowedTokenCount: 900 } },
    {
      seq: 10,
      type: 'user/message',
      surfaceOp: { op: 'replace', startSeq: 2, endSeq: 7 },
      sourceEventSeqs: [2, 3, 6, 7],
      data: {
        id: 'checkpoint-1',
        role: 'user',
        source: { kind: 'compact-checkpoint', compactionId: 'c1' },
        content: [{ type: 'text', text: 'SUMMARY' }],
      },
    },
    // --- turn 3 continues on the compacted surface ---
    { seq: 11, type: 'turn/start', data: { turn: 3 } },
    { seq: 12, type: 'user/message', surfaceOp: 'append', data: { id: 'u3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q3' }] } },
    { seq: 13, type: 'assistant/message', surfaceOp: 'append', data: { turn: 3, step: 1, message: { id: 'a3', role: 'assistant', content: [{ type: 'text', text: 'r3' }] } } },
    { seq: 14, type: 'turn/end', data: { turn: 3 } },
    // --- turn 4 ---
    { seq: 15, type: 'turn/start', data: { turn: 4 } },
    { seq: 16, type: 'user/message', surfaceOp: 'append', data: { id: 'u4', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q4' }] } },
    { seq: 17, type: 'assistant/message', surfaceOp: 'append', data: { turn: 4, step: 1, message: { id: 'a4', role: 'assistant', content: [{ type: 'text', text: 'r4' }] } } },
    { seq: 18, type: 'turn/end', data: { turn: 4 } },
  ]
}

const events = compactedLog()
// Active surface after replaying append/replace: [10] from compaction, then 12, 13, 16, 17.
const nodes = [10, 12, 13, 16, 17]
let nextSeq = 19
const liveSession = {
  surface: { nodes },
  derived: [],
  derivedNodes: 0,
  derivedGeneration: 1,
  eventAt: seq => events.find(event => event.seq === seq),
  append(type, data, options = {}) {
    const seq = nextSeq
    nextSeq += 1
    const event = { type, seq, data, surfaceOp: options.surfaceOp }
    if (Array.isArray(options.sourceEventSeqs)) event.sourceEventSeqs = [...options.sourceEventSeqs]
    events.push(event)
    const op = options.surfaceOp
    if (op && typeof op === 'object' && op.op === 'replace') {
      const startIdx = nodes.indexOf(op.startSeq)
      const endIdx = nodes.indexOf(op.endSeq, startIdx)
      assert.ok(startIdx >= 0 && endIdx >= startIdx)
      nodes.splice(startIdx, endIdx - startIdx + 1, seq)
    } else {
      nodes.push(seq)
    }
    return event
  },
  deriveMessages: () => [],
}
const liveAgent = { session: liveSession, phase: { kind: 'idle' }, requestHeaderLogged: true, requestSurfaceGeneration: 1, frozenMessages: new Set() }

const forks = []
const service = new SessionSuiteService({
  ctx: {
    get: name => {
      if (name === 'sessionController') {
        return {
          inspect: async () => ({ meta: { id: 's1', cwd }, events, title: 't' }),
          fork: async ({ atSeq }) => {
            forks.push(atSeq)
            return { sessionId: `child-${forks.length}` }
          },
          create: async () => ({ sessionId: 'fresh' }),
          list: async () => ({ items: [] }),
        }
      }
      if (name === 'sessions') return { get: id => (id === 's1' ? liveSession : undefined) }
      if (name === 'agents') return { get: id => (id === 's1' ? liveAgent : undefined) }
      return undefined
    },
  },
  root,
  store: new CheckpointStore({ root, log: () => {} }),
  memory: new MemoryLedger({ root }),
  log: () => {},
  config: {},
})

const checks = []

// 1. The compacted turns are shadowed from the active conversation, and the
//    synthetic checkpoint is never offered as a prompt.
assert.equal((await service.previewResend({ sessionId: 's1' })).turn, 4, 'latest real prompt is turn 4, not the summary')
const outline = await service.outline('s1')
assert.deepEqual(outline.turns.map(turn => turn.preview), ['q3', 'q4'], 'summary node is not a visible turn')
checks.push('outline and previewResend skip the compacted history and synthetic summary')

// 2. A message that was shadowed by compaction is no longer addressable.
await assert.rejects(() => service.deleteMessage({ sessionId: 's1', messageId: 'a2' }), /not part of this session/)
checks.push('a compacted-away message cannot be deleted by stale id')

// 3. Deleting turn 4 keeps the summary and turn 3, cutting just before q4.
const cutForTurn4 = await service.deleteMessage({ sessionId: 's1', messageId: 'a4' })
assert.deepEqual(cutForTurn4.surfaceCut.shadowed, [16, 17], 'turn 4 prompt + reply are shadowed, checkpoint 10 stays')
const marker4 = events.at(-1).seq
assert.deepEqual(nodes, [10, 12, 13, marker4], 'summary + turn 3 survive in front of the marker')
assert.equal(forks.length, 0, 'delete is in place, never a fork')
checks.push('deleting the last turn cuts before q4 (16) while keeping the summary (10) and turn 3')

// 4. A segment delete starting at turn 3 has no earlier visible conversation
//    message, so it clears the summary with the turn instead of misreading the
//    checkpoint as a prompt.
const cutForSegment = await service.deleteSegment({ sessionId: 's1', startSeq: 11 })
assert.deepEqual(cutForSegment.surfaceCut.shadowed, [10, 12, 13, marker4], 'segment starts at q3 and clears the summary untouched-by-prompt-lore')
assert.equal(nodes.length, 1, 'only one fresh marker remains')
checks.push('segment delete from turn 3 skips the synthetic summary as a prompt and resets to one marker')

console.log(JSON.stringify({ ok: true, checks, forks, nodes }, null, 2))