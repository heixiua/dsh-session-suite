/**
 * Tests for the in-place surface fold and the unchanged-tree snapshot skip.
 *
 * Run with: node tools/selftest-inplace-surface.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CheckpointStore } from '../lib/checkpoints.js'
import { buildOutline } from '../lib/share.js'
import { foldActiveSurface, isSurfaceShadow, visibleEvents, wrapSessionDeriveMessages } from '../lib/util.js'

const checks = []
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-inplace-'))

// --- 1. Surface fold: append, replace, nested replace, shadow ranges ---------
const events = [
  { seq: 1, type: 'turn/start', data: { turn: 1 } },
  { seq: 2, type: 'user/message', surfaceOp: 'append', data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q1' }] } },
  { seq: 3, type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'r1' }] } } },
  { seq: 4, type: 'turn/end', data: { turn: 1 } },
  { seq: 5, type: 'turn/start', data: { turn: 2 } },
  { seq: 6, type: 'user/message', surfaceOp: 'append', data: { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q2' }] } },
  { seq: 7, type: 'assistant/message', surfaceOp: 'append', data: { turn: 2, message: { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'r2' }] } } },
  { seq: 8, type: 'turn/end', data: { turn: 2 } },
  {
    seq: 9,
    type: 'user/message',
    surfaceOp: { op: 'replace', startSeq: 6, endSeq: 7 },
    sourceEventSeqs: [6, 7],
    data: { id: 'rewind-first', role: 'user', source: { kind: 'user' }, content: [] },
  },
  { seq: 10, type: 'turn/start', data: { turn: 3 } },
  { seq: 11, type: 'user/message', surfaceOp: 'append', data: { id: 'u3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q3' }] } },
  { seq: 12, type: 'assistant/message', surfaceOp: 'append', data: { turn: 3, message: { id: 'a3', role: 'assistant', content: [{ type: 'text', text: 'r3' }] } } },
  { seq: 13, type: 'turn/end', data: { turn: 3 } },
  // Nested cut: starts at the previous marker (seq 9, inserted before 11/12 in
  // surface order) and shadows [9, 11, 12] even though 11/12 have higher seqs.
  {
    seq: 14,
    type: 'user/message',
    surfaceOp: { op: 'replace', startSeq: 9, endSeq: 12 },
    sourceEventSeqs: [9, 11, 12],
    data: { id: 'rewind-second', role: 'user', source: { kind: 'user' }, content: [] },
  },
  { seq: 15, type: 'turn/start', data: { turn: 4 } },
  { seq: 16, type: 'user/message', surfaceOp: 'append', data: { id: 'u4', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'q4' }] } },
  { seq: 17, type: 'assistant/message', surfaceOp: 'append', data: { turn: 4, message: { id: 'a4', role: 'assistant', content: [{ type: 'text', text: 'r4' }] } } },
]
const folded = foldActiveSurface(events)
assert.deepEqual(folded.nodes, [2, 3, 14, 16, 17], 'nested replace removes the marker + newer nodes by position')
assert.deepEqual(folded.active.map(event => event.seq), [2, 3, 14, 16, 17])
assert.equal(folded.hidden.has(6) && folded.hidden.has(7), true, 'first cut range is hidden')
assert.equal(folded.hidden.has(9) && folded.hidden.has(11) && folded.hidden.has(12), true, 'nested cut hides old marker and newer nodes')
assert.equal(folded.hidden.has(1), false, 'events before the cut are not hidden')
const visible = visibleEvents(events)
assert.equal(visible.some(event => event.seq === 1 || event.seq === 2 || event.seq === 3), true)
assert.equal(visible.some(event => event.seq === 6 || event.seq === 7 || event.seq === 9 || event.seq === 11 || event.seq === 12), false)
assert.equal(visible.some(event => event.seq === 14 || event.seq === 16 || event.seq === 17), true)
assert.equal(visible.some(isSurfaceShadow), false, 'marker nodes are never visible conversation events')
const outline = buildOutline(events)
assert.deepEqual(outline.map(turn => turn.preview), ['q1', 'q4'], 'outline only lists turns in the active surface')
checks.push('surface fold handles append, replace, nested replace, and hidden ranges')

// --- 2. deriveMessages wrapper filters only the empty rewind markers --------
const session = {
  deriveMessages() {
    return [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'q1' }] },
      { id: 'rewind-abc', role: 'user', content: [] },
      { id: 'a4', role: 'assistant', content: [{ type: 'text', text: 'r4' }] },
    ]
  },
}
wrapSessionDeriveMessages(session)
wrapSessionDeriveMessages(session)
assert.deepEqual(session.deriveMessages().map(message => message.id), ['u1', 'a4'])
assert.equal(wrapSessionDeriveMessages(null), null)
checks.push('deriveMessages wrapper removes empty rewind markers and is idempotent')

// --- 3. Unchanged auto snapshots are skipped --------------------------------
const data = path.join(root, 'data')
const workspace = path.join(root, 'workspace')
await fs.mkdir(workspace, { recursive: true })
await fs.writeFile(path.join(workspace, 'a.txt'), 'v1\n')
const store = new CheckpointStore({ root: data, log: () => {} })
const sessionId = 'session-unchanged'
const baseline = await store.capture({ sessionId, cwd: workspace, seq: 1, turn: 0, kind: 'auto', label: 'baseline' })
assert.equal(baseline.unchanged, false)
const same = await store.capture({ sessionId, cwd: workspace, seq: 2, turn: 1, kind: 'auto', label: 'after turn 1' })
assert.equal(same.unchanged, true, 'same tree must not create a new auto snapshot')
assert.equal(same.checkpoint.id, baseline.checkpoint.id, 'unchanged capture returns the previous checkpoint')
assert.equal((await store.list(sessionId)).length, 1, 'index still has only the baseline')
await fs.writeFile(path.join(workspace, 'a.txt'), 'v2\n')
const changed = await store.capture({ sessionId, cwd: workspace, seq: 3, turn: 2, kind: 'auto', label: 'after turn 2' })
assert.equal(changed.unchanged, false, 'a changed tree creates a new auto snapshot')
assert.notEqual(changed.checkpoint.id, baseline.checkpoint.id)
assert.equal((await store.list(sessionId)).length, 2)
await fs.writeFile(path.join(workspace, 'a.txt'), 'v3\n')
const manual = await store.capture({ sessionId, cwd: workspace, seq: 4, turn: 3, kind: 'manual', label: 'manual' })
assert.equal(manual.unchanged, false, 'manual captures are always recorded')
assert.equal((await store.list(sessionId)).length, 3)
const forced = await store.capture({ sessionId, cwd: workspace, seq: 5, turn: 4, kind: 'auto', label: 'forced', skipIfUnchanged: false })
assert.equal(forced.unchanged, false, 'caller can opt out of skip')
assert.equal((await store.list(sessionId)).length, 4)
checks.push('auto snapshots skip byte-identical trees while changes/manual/forced captures still record')

await fs.rm(root, { recursive: true, force: true })
console.log(checks.map((line, index) => `  ${index + 1}. ${line}`).join('\n'))
console.log(`\n${checks.length}/${checks.length} checks passed`)