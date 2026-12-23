/**
 * User-message edit-and-resend contract after the in-place surfaceOp move.
 *
 * Editing a user prompt cuts the active surface in the SAME session just
 * before that prompt, clears the memory that turn produced, sends the edited
 * text to the same session, and leaves workspace files alone. No fork, no
 * archived branch, no inherited snapshots, no undo junk. The HTTP route must
 * forward the action contracts too.
 *
 * Usage: node tools/selftest-edit-turn.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CheckpointStore } from '../lib/checkpoints.js'
import { MemoryLedger } from '../lib/memory.js'
import { SessionSuiteService } from '../lib/service.js'
import { createRoute } from '../lib/api.js'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-edit-turn-'))
const home = path.join(root, 'home')
const data = path.join(root, 'data')
const workspace = path.join(root, 'workspace')
process.env.DSH_HOME = home
await fs.mkdir(workspace, { recursive: true })
await fs.writeFile(path.join(workspace, 'a.txt'), 'v1\n')

const sessionId = 'session-1111-2222'
const baseEvents = [
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'user/message', seq: 2, surfaceOp: 'append', data: { id: 'msg-user-1', role: 'user', content: [{ type: 'text', text: 'first question' }], source: { kind: 'user' } } },
  { type: 'assistant/message', seq: 3, surfaceOp: 'append', data: { turn: 1, step: 1, message: { id: 'msg-assistant-1', role: 'assistant', content: [{ type: 'text', text: 'first answer' }] } } },
  { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  { type: 'turn/start', seq: 5, data: { turn: 2 } },
  { type: 'user/message', seq: 6, surfaceOp: 'append', data: { id: 'msg-user-2', role: 'user', content: [{ type: 'text', text: 'second question' }], source: { kind: 'user' } } },
  { type: 'assistant/message', seq: 7, surfaceOp: 'append', data: { turn: 2, step: 1, message: { id: 'msg-assistant-2', role: 'assistant', content: [{ type: 'text', text: 'second answer' }] } } },
  { type: 'turn/end', seq: 8, data: { turn: 2, reason: { kind: 'completed' } } },
]
const events = structuredClone(baseEvents)
const nodes = [2, 3, 6, 7]
let nextSeq = 9
let promptNo = 0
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
      assert.ok(startIdx >= 0 && endIdx >= startIdx, 'replace must name an active inclusive span')
      nodes.splice(startIdx, endIdx - startIdx + 1, seq)
    } else {
      nodes.push(seq)
    }
    return event
  },
  deriveMessages() {
    return nodes
      .map(seq => events.find(event => event.seq === seq))
      .filter(Boolean)
      .map(event => ({ id: event.data?.id, role: event.type === 'assistant/message' ? 'assistant' : 'user', content: event.data?.content ?? [] }))
  },
}
const liveAgent = { session: liveSession, phase: { kind: 'idle' }, requestHeaderLogged: true, requestSurfaceGeneration: 1, frozenMessages: new Set(['x']) }

const forked = []
const created = []
const prompts = []
const archived = []
const unarchived = []
const attached = []
let acceptPrompt = true
const controller = {
  list: async () => ({ items: [{ sessionId, running: false, cwd: workspace }] }),
  inspect: async () => ({ meta: { id: sessionId, cwd: workspace }, inheritedEventCount: 0, events }),
  fork: async ({ sessionId: source, atSeq }) => {
    forked.push({ source, atSeq })
    return { sessionId: 'session-child-3333' }
  },
  create: async opts => {
    created.push(opts)
    return { sessionId: 'session-empty-4444' }
  },
  prompt: async (request, signal) => {
    assert.equal(typeof signal?.throwIfAborted, 'function', 'prompt must receive a real AbortSignal')
    prompts.push(request)
    if (!acceptPrompt) return { accepted: false }
    promptNo += 1
    const textEvent = request.content?.find?.(block => block?.type === 'text')
    liveSession.append('user/message', {
      id: `msg-edited-${promptNo}`,
      role: 'user',
      content: [{ type: 'text', text: textEvent?.text ?? '' }],
      source: { kind: 'user' },
    }, { surfaceOp: 'append' })
    return { accepted: true }
  },
}
const fakeCtx = {
  get(name) {
    if (name === 'sessionController') return controller
    if (name === 'sessions') return { get: id => (id === sessionId ? liveSession : undefined) }
    if (name === 'agents') return { get: id => (id === sessionId ? liveAgent : undefined) }
    if (name === 'workspaceController') {
      return {
        archiveSession: async id => archived.push(id),
        unarchiveSession: async id => unarchived.push(id),
      }
    }
    if (name === 'workspaceRegistry') {
      return {
        list: () => [{
          path: workspace,
          attachSession: async id => {
            attached.push(id)
          },
        }],
      }
    }
    return undefined
  },
}

const store = new CheckpointStore({ root: data, log() {} })
const memory = new MemoryLedger({ root: data })
const service = new SessionSuiteService({ ctx: fakeCtx, root: data, store, memory, log() {}, config: { keep: 10 } })
await store.capture({ sessionId, cwd: workspace, seq: 1, turn: 0, kind: 'auto', label: 'baseline' })
await store.capture({ sessionId, cwd: workspace, seq: 4, turn: 1, kind: 'auto', label: 'after turn 1' })
await fs.writeFile(path.join(workspace, 'a.txt'), 'v2\n')
await store.capture({ sessionId, cwd: workspace, seq: 8, turn: 2, kind: 'auto', label: 'after turn 2' })

const resetWorld = async () => {
  events.length = 0
  events.push(...structuredClone(baseEvents))
  nodes.length = 0
  nodes.push(2, 3, 6, 7)
  nextSeq = 9
  acceptPrompt = true
  liveAgent.phase = { kind: 'idle' }
  liveAgent.requestHeaderLogged = true
  liveAgent.requestSurfaceGeneration = 1
  liveAgent.frozenMessages = new Set(['x'])
  liveSession.derived = ['stale']
  await memory.restore(sessionId, { version: 1, scope: sessionId, entries: [
    { text: 'kept fact', seq: 2 },
    { text: 'later fact', seq: 6 },
  ] })
  forked.length = 0
  created.length = 0
  archived.length = 0
  unarchived.length = 0
  attached.length = 0
  prompts.length = 0
}

const checks = []

// 1. Editing turn 2's prompt cuts the surface before that turn IN PLACE and
//    sends the new text into the SAME session.
await resetWorld()
const result = await service.editTurn({ sessionId, messageId: 'msg-user-2', text: '  revised question  ' })
assert.equal(forked.length, 0, 'edit must not fork')
assert.equal(created.length, 0, 'edit must not create a session')
assert.equal(result.childId, undefined)
assert.equal(result.revertedInPlace, true)
assert.equal(result.prompt, 'revised question')
assert.equal(result.originalPrompt, 'second question')
assert.equal(result.filesUntouched, true)
assert.equal(result.sent, true)
assert.deepEqual(result.surfaceCut.shadowed, [6, 7], 'turn-2 prompt + reply are shadowed')
assert.equal(prompts.length, 1)
assert.equal(prompts[0].sessionId, sessionId, 'the edited prompt goes to the same session')
assert.equal(prompts[0].content[0].text, 'revised question')
assert.equal(await fs.readFile(path.join(workspace, 'a.txt'), 'utf8'), 'v2\n', 'files are never restored or written')
assert.deepEqual((await memory.list(sessionId)).map(e => e.text), ['kept fact'], 'memory after the edited turn is cleared')
assert.deepEqual(archived, [], 'no session is archived')
assert.equal((await service.listUndos(sessionId)).length, 0, 'in-place edit leaves no undo bundle')
const marker = events.find(event => event.data?.id?.startsWith('rewind-'))
assert.ok(marker, 'an empty surfaceOp replace marker was appended')
assert.equal(marker.surfaceOp.op, 'replace')
assert.equal(marker.surfaceOp.startSeq, 6)
assert.equal(marker.surfaceOp.endSeq, 7)
assert.deepEqual(marker.sourceEventSeqs, [6, 7])
assert.deepEqual(marker.data.content, [])
assert.equal(liveSession.surface.nodes[2], marker.seq, 'marker replaces the cut span at the same position')
assert.equal(liveSession.deriveMessages().some(message => message.id?.startsWith('rewind-')), false, 'rewind marker is filtered from model history')
assert.equal(liveSession.deriveMessages().some(message => message.id === 'msg-user-2'), false, 'old prompt is gone from model history')
assert.equal(liveSession.deriveMessages().some(message => message.id === 'msg-edited-1'), true, 'edited prompt is in model history')
checks.push('editTurn cuts in place before the prompt, sends edited text to the same session, and leaves files alone')

// 2. Editing the first user prompt cuts the whole conversation in place.
await resetWorld()
const first = await service.editTurn({ sessionId, messageId: 'msg-user-1' })
assert.equal(created.length, 0)
assert.equal(attached.length, 0)
assert.equal(first.revertedInPlace, true)
assert.equal(first.prompt, 'first question')
assert.deepEqual(first.surfaceCut.shadowed, [2, 3, 6, 7], 'all conversation nodes are shadowed')
assert.equal(prompts[0].sessionId, sessionId)
assert.deepEqual((await memory.list(sessionId)).map(e => e.text), [], 'all memory after the first prompt is cleared')
checks.push('editing the first prompt cuts in place and resends in the same session')

// 3. Only a user prompt may be edited.
await resetWorld()
await assert.rejects(() => service.editTurn({ sessionId, messageId: 'msg-assistant-2' }), /only a user message/)
checks.push('assistant messages are refused as edit targets')

// 4. A rejected prompt leaves the conversation rewound and reports it honestly.
await resetWorld()
acceptPrompt = false
await assert.rejects(
  () => service.editTurn({ sessionId, messageId: 'msg-user-2', text: 'bad' }),
  /conversation was rewound, but the edited prompt was not accepted/,
)
assert.equal(liveSession.surface.nodes.some(seq => seq === 6 || seq === 7), false, 'the cut happened before the send attempt')
assert.deepEqual((await memory.list(sessionId)).map(e => e.text), ['kept fact'], 'memory was trimmed with the cut')
assert.deepEqual(archived, [], 'no session is archived or cleaned up as a failed child')
checks.push('a refused prompt reports that the conversation was already rewound')

// 5. A running session is refused before anything is appended.
await resetWorld()
liveAgent.phase = { kind: 'running' }
const eventCountBefore = events.length
await assert.rejects(() => service.editTurn({ sessionId, messageId: 'msg-user-2' }), /session is running/)
assert.equal(events.length, eventCountBefore, 'busy refusal appends nothing')
liveAgent.phase = { kind: 'idle' }
checks.push('a running session is refused without mutating the log')

// 6. HTTP route forwards the action contracts.
const forwarded = []
const stubService = {
  previewRollback: async input => { forwarded.push(['preview', input]); return { ok: 1 } },
  rollback: async input => { forwarded.push(['rollback', input]); return { ok: 2 } },
  editTurn: async input => { forwarded.push(['edit', input]); return { ok: 3 } },
}
const stubRoute = createRoute(stubService, { log() {} })
for (const body of [
  { action: 'rollback.preview', sessionId, messageId: 'msg-user-2' },
  { action: 'rollback', sessionId, messageId: 'msg-user-2', restoreFiles: true },
  { action: 'editTurn', sessionId, messageId: 'msg-user-2', text: 'edited' },
]) {
  const response = await stubRoute.fetch(new Request('http://localhost/api/session-suite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).ok, true)
}
assert.equal(forwarded[0][0], 'preview')
assert.equal(forwarded[1][1].restoreFiles, true, 'restoreFiles must reach the service')
assert.equal(forwarded[2][1].text, 'edited')
assert.equal(forwarded[2][1].messageId, 'msg-user-2')
checks.push('HTTP route forwards rollback.preview, restoreFiles, and editTurn')

await fs.rm(root, { recursive: true, force: true })
console.log(checks.map((line, index) => `  ${index + 1}. ${line}`).join('\n'))
console.log(`\n${checks.length}/${checks.length} checks passed`)