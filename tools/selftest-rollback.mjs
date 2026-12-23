/**
 * Integration test for the session operations (rollback, undo, delete, share)
 * after moving to IN-PLACE surfaceOp replaces.
 *
 * The Host services are replaced by small fakes with the same public shape
 * (`sessionController.list/inspect`, live `sessions.get` + `Session.append`,
 * `workspaceController.archiveSession/unarchiveSession`), so the orchestration —
 * surface cut, snapshot restore, memory trim, file undo bundle, on-disk
 * deletion — runs for real against a throwaway DSH home and workspace.
 *
 * Run with: node tools/selftest-rollback.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CheckpointStore } from '../lib/checkpoints.js'
import { MemoryLedger } from '../lib/memory.js'
import { SessionSuiteService } from '../lib/service.js'
import { renderMarkdown, renderText } from '../lib/share.js'
import { blocksToHtml, inlineRuns, parseMarkdown } from '../lib/markdown.js'
import { visibleEvents } from '../lib/util.js'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-rollback-'))
const home = path.join(root, 'home')
const data = path.join(root, 'data')
const workspace = path.join(root, 'workspace')
process.env.DSH_HOME = home

const exists = async target => {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}
const sessionId = 'session-1111-2222'
const sessionDir = path.join(home, 'sessions', '--tmp--', sessionId)
await fs.mkdir(sessionDir, { recursive: true })
await fs.writeFile(path.join(sessionDir, 'session.v4.jsonl.zstd'), 'log')
await fs.mkdir(path.join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true })
await fs.writeFile(path.join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), '{}')
await fs.mkdir(workspace, { recursive: true })
await fs.writeFile(path.join(workspace, 'a.txt'), 'v1\n')

// A log whose shapes match a real DSH session log, including the harness
// plumbing that must never reach an export.
const pngPath = path.join(root, 'shot.png')
await fs.writeFile(
  pngPath,
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
)
const baseEvents = [
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  {
    type: 'user/message',
    seq: 2,
    surfaceOp: 'append',
    data: {
      id: 'msg-user-1',
      role: 'user',
      content: [
        { type: 'text', text: 'first question with **bold**' },
        { type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', width: 1, height: 1, name: 'shot.png' } },
      ],
      source: { kind: 'user' },
    },
  },
  { type: 'assistant/message', seq: 3, surfaceOp: 'append', data: { turn: 1, step: 1, message: { id: 'msg-narration', role: 'assistant', content: [{ type: 'text', text: 'let me check the files first' }] } } },
  { type: 'assistant/message', seq: 4, surfaceOp: 'append', data: { turn: 1, step: 2, message: { id: 'msg-assistant-1', role: 'assistant', content: [{ type: 'text', text: 'first answer' }] } } },
  { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  { type: 'turn/start', seq: 6, data: { turn: 2 } },
  { type: 'user/message', seq: 7, surfaceOp: 'append', data: { id: 'msg-user-2', role: 'user', content: [{ type: 'text', text: 'second question' }], source: { kind: 'user' } } },
  { type: 'assistant/message', seq: 8, surfaceOp: 'append', data: { turn: 2, step: 1, message: { id: 'msg-assistant-2', role: 'assistant', content: [{ type: 'text', text: 'second answer' }] } } },
  { type: 'session/title', seq: 9, data: { title: 'Demo conversation' } },
  { type: 'turn/end', seq: 10, data: { turn: 2, reason: { kind: 'completed' } } },
  {
    type: 'user/message',
    seq: 11,
    data: {
      id: 'msg-time',
      role: 'user',
      content: [{ type: 'text', text: 'Time sampled while preparing turn 1, step 1: 2026-10-31T21:43:02' }],
      source: { kind: 'time-context', form: 'snapshot' },
    },
  },
  { type: 'user/message', seq: 12, data: { id: 'msg-runtime', role: 'user', content: [{ type: 'text', text: 'runtime context' }], source: { kind: 'runtime-context' } } },
  {
    type: 'user/message',
    seq: 13,
    data: {
      id: 'msg-settled',
      role: 'user',
      content: [{ type: 'text', text: 'Background subagent finished' }],
      source: { kind: 'subagent-settled', form: 'notice' },
    },
  },
]

const events = structuredClone(baseEvents)
const nodes = [2, 3, 4, 7, 8]
let nextSeq = 14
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
      .map(event => event.type === 'assistant/message'
        ? { id: event.data?.message?.id, role: 'assistant', content: event.data?.message?.content ?? [] }
        : { id: event.data?.id, role: 'user', content: event.data?.content ?? [] })
  },
}
const liveAgent = {
  session: liveSession,
  phase: { kind: 'idle' },
  requestHeaderLogged: true,
  requestSurfaceGeneration: 1,
  frozenMessages: new Set(['cached']),
}

const forked = []
const created = []
const archived = []
const unarchived = []
const attached = []
const controller = {
  list: async () => ({ items: [{ sessionId, running: false, updatedAt: Date.now(), cwd: workspace }] }),
  inspect: async () => ({ meta: { id: sessionId, cwd: workspace }, inheritedEventCount: 0, events }),
  fork: async ({ sessionId: source, atSeq }) => {
    forked.push({ source, atSeq })
    return { sessionId: 'session-child-3333' }
  },
  create: async () => {
    created.push(true)
    return { sessionId: 'session-empty-4444' }
  },
}
const fakeCtx = {
  get(name) {
    if (name === 'sessionController') return controller
    if (name === 'sessions') return { get: id => (id === sessionId ? liveSession : undefined) }
    if (name === 'agents') return { get: id => (id === sessionId ? liveAgent : undefined) }
    if (name === 'workspaceController') {
      return {
        archiveSession: async (id, options) => {
          archived.push({ id, options })
        },
        unarchiveSession: async id => {
          unarchived.push(id)
        },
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
    if (name === 'attachments') {
      return { imageHostPath: () => pngPath }
    }
    return undefined
  },
}

const logs = []
const store = new CheckpointStore({ root: data, log: message => logs.push(message) })
const memory = new MemoryLedger({ root: data })
const service = new SessionSuiteService({ ctx: fakeCtx, root: data, store, memory, log: message => logs.push(message), config: { keep: 10 } })

// Snapshots are taken after a turn finishes: baseline (turn 0), after turn 1,
// after turn 2 — the same points the Host captures at `turn/end`.
await store.capture({ sessionId, cwd: workspace, seq: 1, turn: 0, kind: 'auto', label: 'baseline' })
await fs.writeFile(path.join(workspace, 'a.txt'), 'v2\n')
await fs.writeFile(path.join(workspace, 'b.txt'), 'created in turn 1\n')
await store.capture({ sessionId, cwd: workspace, seq: 5, turn: 1, kind: 'auto', label: 'after turn 1' })
await fs.writeFile(path.join(workspace, 'a.txt'), 'v3\n')
await fs.writeFile(path.join(workspace, 'c.txt'), 'created in turn 2\n')
await store.capture({ sessionId, cwd: workspace, seq: 10, turn: 2, kind: 'auto', label: 'after turn 2' })

const resetMemory = async () => {
  await memory.restore(sessionId, { version: 1, scope: sessionId, entries: [
    { text: 'kept fact', seq: 2 },
    { text: 'later fact', seq: 7 },
  ] })
}
const resetWorld = async ({ files = true } = {}) => {
  events.length = 0
  events.push(...structuredClone(baseEvents))
  nodes.length = 0
  nodes.push(2, 3, 4, 7, 8)
  nextSeq = 14
  liveAgent.phase = { kind: 'idle' }
  liveAgent.requestHeaderLogged = true
  liveAgent.requestSurfaceGeneration = 1
  liveAgent.frozenMessages = new Set(['cached'])
  liveSession.derived = ['stale']
  liveSession.derivedNodes = 99
  liveSession.derivedGeneration = 7
  if (files) {
    await fs.writeFile(path.join(workspace, 'a.txt'), 'v3\n')
    await fs.writeFile(path.join(workspace, 'b.txt'), 'created in turn 1\n')
    await fs.writeFile(path.join(workspace, 'c.txt'), 'created in turn 2\n')
  }
  await resetMemory()
}

// --- default rollback: conversation + memory only, IN PLACE, files untouched -
await resetWorld()
const result = await service.rollback({ sessionId, messageId: 'msg-assistant-1' })
assert.equal(forked.length, 0, 'in-place rollback must not fork')
assert.equal(created.length, 0, 'in-place rollback must not create another session')
assert.equal(result.childId, undefined)
assert.equal(result.revertedInPlace, true)
assert.equal(result.archived, false)
assert.equal(result.turn, 1)
assert.equal(result.restoreFiles, false)
assert.equal(result.filesUntouched, true)
assert.equal(result.undoId, null, 'conversation-only rollback leaves no undo junk')
assert.deepEqual(result.surfaceCut.shadowed, [7, 8], 'assistant target keeps itself and drops the later turn')
assert.deepEqual(liveSession.surface.nodes.map(seq => seq >= 14), [false, false, false, true], 'only turn 1 + the marker are active')
const marker = events.at(-1)
assert.equal(marker.type, 'user/message')
assert.ok(marker.data.id.startsWith('rewind-'))
assert.deepEqual(marker.data.content, [])
assert.equal(marker.surfaceOp.op, 'replace')
assert.equal(marker.surfaceOp.startSeq, 7)
assert.equal(marker.surfaceOp.endSeq, 8)
assert.deepEqual(marker.sourceEventSeqs, [7, 8])
assert.equal(liveAgent.requestHeaderLogged, false, 'request series is reset')
assert.equal(liveAgent.frozenMessages.size, 0, 'frozen messages are cleared')
assert.equal(liveSession.derivedGeneration, -1)
assert.deepEqual(liveSession.deriveMessages().map(m => m.id), ['msg-user-1', 'msg-narration', 'msg-assistant-1'], 'the empty rewind marker is filtered from derived model history')
assert.equal(await fs.readFile(path.join(workspace, 'a.txt'), 'utf8'), 'v3\n', 'default rollback must not restore files')
assert.equal(await fs.readFile(path.join(workspace, 'b.txt'), 'utf8'), 'created in turn 1\n')
assert.equal(await exists(path.join(workspace, 'c.txt')), true, 'files created in a later turn stay on disk')
assert.deepEqual((await memory.list(sessionId)).map(entry => entry.text), ['kept fact'], 'memory after the rewind point is dropped')
assert.deepEqual(archived.map(entry => entry.id), [], 'no session is archived')
assert.equal(visibleEvents(events).some(event => event.seq === 7 || event.seq === 8), false, 'folded visible events drop the shadowed turn')
assert.equal((await service.outline(sessionId)).turns.length, 1, 'outline only lists the active turn')
const sharedAfterRewind = await service.share({ sessionId, format: 'md' })
assert.ok(sharedAfterRewind.body.includes('first question'))
assert.equal(sharedAfterRewind.body.includes('second answer'), false, 'share hides the shadowed turn')

// --- explicit restoreFiles: true keeps a 10-minute FILE + MEMORY undo --------
// Conversation cutting by surface replace is intentionally not undoable.
await resetWorld()
const full = await service.rollback({ sessionId, messageId: 'msg-assistant-1', restoreFiles: true })
assert.equal(forked.length, 0)
assert.equal(full.restoreFiles, true)
assert.equal(full.revertedInPlace, true)
assert.equal(await fs.readFile(path.join(workspace, 'a.txt'), 'utf8'), 'v2\n', 'the targeted turn keeps its own edits')
assert.equal(await fs.readFile(path.join(workspace, 'b.txt'), 'utf8'), 'created in turn 1\n', 'files from the targeted turn stay')
assert.equal(await exists(path.join(workspace, 'c.txt')), false, 'files from a later turn are removed')
const quietPreview = await store.checkpointChanges(sessionId, full.checkpoint.id)
assert.equal(quietPreview.count, 0, 'preview lists nothing once the tree already matches the snapshot')
assert.deepEqual(quietPreview.paths, [])
assert.deepEqual((await memory.list(sessionId)).map(entry => entry.text), ['kept fact'])
assert.ok(full.undoId.startsWith('undo_'))
const fullUndo = (await service.listUndos(sessionId))[0]
assert.equal(fullUndo.mode, 'in-session')
assert.ok(fullUndo.checkpointId, 'a file restore keeps a pre-rollback file checkpoint for undo')
assert.equal(fullUndo.childId, undefined, 'in-place rollback has no child session')
const undoneFull = await service.undo(full.undoId)
assert.equal(await fs.readFile(path.join(workspace, 'a.txt'), 'utf8'), 'v3\n', 'undo restores the pre-rollback files')
assert.equal(await fs.readFile(path.join(workspace, 'c.txt'), 'utf8'), 'created in turn 2\n', 'undo restores the removed file')
assert.deepEqual((await memory.list(sessionId)).map(entry => entry.text), ['kept fact', 'later fact'])
assert.equal(undoneFull.restore?.deleted >= 0, true)
assert.equal(liveSession.surface.nodes.some(seq => seq === 7 || seq === 8), false, 'undo restores files + memory, not the conversation cut')
assert.equal((await service.listUndos(sessionId)).length, 0, 'a consumed undo bundle is not offered again')

// --- previewRollback names the exact snapshot and paths before any restore --
await resetWorld()
const preview = await service.previewRollback({ sessionId, messageId: 'msg-assistant-1' })
assert.equal(preview.targetRole, 'assistant')
assert.equal(preview.boundarySeq, 4)
assert.equal(preview.checkpoint?.turn, 1, 'the snapshot after turn 1 is the restore candidate')
assert.equal(preview.checkpoint?.kind, 'auto', 'a temporary pre-rollback snapshot is never offered as a restore target')
assert.deepEqual(preview.paths, ['a.txt', 'c.txt'], 'only files whose current contents differ from the snapshot are listed')
assert.deepEqual(preview.filesToWrite, ['a.txt'])
assert.deepEqual(preview.filesToDelete, ['c.txt'])
assert.equal(preview.pathCount, 2)
assert.equal(preview.memoryToRemove, 1)
assert.equal(await fs.readFile(path.join(workspace, 'a.txt'), 'utf8'), 'v3\n', 'preview is read-only')

// --- rolling back to a USER message means "before this turn" ----------------
await resetWorld()
const toUser = await service.rollback({ sessionId, messageId: 'msg-user-2', restoreFiles: false })
assert.equal(toUser.targetRole, 'user')
assert.equal(toUser.boundarySeq, 4, 'that turn\'s prompt, reply, and memory are all dropped')
assert.deepEqual(toUser.surfaceCut.shadowed, [7, 8], 'the turn-2 prompt and its reply are shadowed')
assert.equal(await fs.readFile(path.join(workspace, 'a.txt'), 'utf8'), 'v3\n', 'files untouched by default')
assert.equal(forked.length, 0)

// Rolling back to the very first user prompt empties the conversation in place.
await resetWorld()
const toFirstUser = await service.rollback({ sessionId, messageId: 'msg-user-1', restoreFiles: false })
assert.equal(toFirstUser.targetRole, 'user')
assert.equal(toFirstUser.boundarySeq, -1)
assert.equal(created.length, 0, 'no empty child session is created')
assert.deepEqual(toFirstUser.surfaceCut.shadowed, [2, 3, 4, 7, 8], 'every conversation node is shadowed')
assert.equal(liveSession.surface.nodes.length, 1, 'one empty rewind marker remains')
assert.deepEqual((await memory.list(sessionId)).map(entry => entry.text), [], 'all session memory after the first prompt is trimmed')
assert.equal(forked.length, 0)

// --- deleting a message removes its whole turn, never the files ------------
await resetWorld()
await fs.writeFile(path.join(workspace, 'a.txt'), 'v3 after turn 2\n')
const deleted = await service.deleteMessage({ sessionId, messageId: 'msg-assistant-2' })
assert.equal(deleted.deletedSession, false)
assert.equal(deleted.filesUntouched, true)
assert.equal(deleted.revertedInPlace, true)
assert.deepEqual(deleted.surfaceCut.shadowed, [7, 8], 'deleting a reply also removes its prompt and narration')
assert.equal(
  await fs.readFile(path.join(workspace, 'a.txt'), 'utf8'),
  'v3 after turn 2\n',
  'deleting conversation must not restore workspace files',
)
assert.equal(deleted.memory.copied, 0, 'memory is trimmed in place, never copied to a child')
assert.equal(deleted.undoId, undefined, 'a delete leaves nothing to undo — files were never touched')
assert.equal(forked.length, 0)
assert.deepEqual(archived, [])

// Deleting the first turn empties the session in place instead of failing.
const firstTurn = await service.deleteMessage({ sessionId, messageId: 'msg-assistant-1' })
assert.equal(firstTurn.revertedInPlace, true)
assert.equal(firstTurn.childId, undefined, 'an emptied conversation stays the same session')
assert.equal(liveSession.surface.nodes.length, 1, 'all conversation nodes were replaced by one marker')

// --- deleting a selected segment cuts at the turn before it -----------------
await resetWorld()
const segment = await service.deleteSegment({ sessionId, startSeq: 6 })
assert.deepEqual(segment.surfaceCut.shadowed, [7, 8], 'a segment delete keeps everything before its first turn')
assert.equal(segment.filesUntouched, true)
assert.equal(forked.length, 0)

// --- undo of the legacy archived bundle still restores the session ---------
// (kept for old bundles written before the in-place migration)
await resetWorld()
const legacyUndo = { id: 'undo_legacy', sessionId, seq: 4, turn: 1, createdAt: Date.now(), expiresAt: Date.now() + 60000, memory: await memory.snapshot(sessionId), checkpointId: null, cwd: workspace, status: 'done', restoreFiles: false, childId: 'session-child-old' }
await fs.writeFile(path.join(data, 'undo', `${legacyUndo.id}.json`), JSON.stringify(legacyUndo))
const legacyResult = await service.undo(legacyUndo.id)
assert.equal(legacyResult.childId, 'session-child-old')
assert.ok(unarchived.includes(sessionId))

// --- outline lists active turns with previews for share/delete dialogs -----
await resetWorld()
const outline = await service.outline(sessionId)
assert.equal(outline.turns.length, 2)
assert.equal(outline.turns[0].preview, 'first question with bold')
assert.equal(outline.turns[1].answerPreview, 'second answer')
assert.ok(outline.turns[0].startSeq < outline.turns[0].endSeq)

// --- share renders the durable log, skipping harness plumbing --------------
const markdown = renderMarkdown({ sessionId, title: 'Demo conversation', events })
assert.ok(markdown.includes('# Demo conversation'))
assert.ok(markdown.includes('first question') && markdown.includes('second answer'))
assert.ok(markdown.includes('### User') && markdown.includes('### Assistant'))
assert.equal(markdown.includes('runtime context'), false, 'injected runtime context stays out of a share')
assert.equal(markdown.includes('Time sampled'), false, 'a time-context event is not something the user said')
assert.equal(markdown.includes('Background subagent'), false, 'settlement notices stay out of the export')
assert.ok(renderText({ sessionId, events }).includes('Assistant (turn 2, step 1):'))

// Curation: the default export keeps one reply per turn and drops narration.
const curated = JSON.parse((await service.share({ sessionId, format: 'json' })).body)
assert.equal(curated.messages.length, 4, 'default mode exports prompt + closing reply only')
assert.equal(JSON.stringify(curated).includes('let me check the files first'), false, 'narration is not part of the export')
const everything = JSON.parse((await service.share({ sessionId, format: 'json', mode: 'all' })).body)
assert.equal(everything.messages.length, 5, 'mode=all keeps every assistant step')

// --- a selected range exports only those turns ------------------------------
const onlyTurnTwo = await service.share({ sessionId, format: 'md', ranges: [outline.turns[1]] })
assert.ok(onlyTurnTwo.body.includes('second question'))
assert.equal(onlyTurnTwo.body.includes('first question'), false, 'unselected turns stay out of the export')

const html = await service.share({ sessionId, format: 'html' })
assert.ok(html.body.startsWith('<!doctype html>'))
assert.ok(html.body.includes('first question') && html.body.includes('second answer'))
assert.ok(html.body.includes('<style>'), 'the HTML export is self-contained')
assert.equal(/<script[^>]*\ssrc=/i.test(html.body), false, 'a shared page never loads an external script')

// --- Markdown survives the trip into HTML and into the image blocks --------
const md = parseMarkdown('# Heading\n\nHello **bold** and `code`.\n\n- one\n- two\n\n> quoted\n\n```js\nconst a = 1\n```')
assert.deepEqual(md.map(block => block.type), ['heading', 'paragraph', 'list', 'quote', 'code'])
const rendered = blocksToHtml(md)
assert.ok(rendered.includes('<h2>Heading</h2>'), 'a heading keeps its level (offset below the page h1)')
assert.ok(rendered.includes('<strong>bold</strong>') && rendered.includes('<code>code</code>'))
assert.ok(rendered.includes('<ul>') && rendered.includes('<li'))
assert.ok(rendered.includes('<blockquote>') && rendered.includes('<pre><code>const a = 1</code></pre>'))
assert.deepEqual(inlineRuns('a **b** c'), [{ text: 'a ' }, { text: 'b', bold: true }, { text: ' c' }])

const blocks = await service.share({ sessionId, format: 'blocks' })
const blockDoc = JSON.parse(blocks.body)
assert.equal(blockDoc.messages.length, 4, 'one entry per real message, assistant steps without prose dropped')
assert.equal(blockDoc.messages[0].role, 'user')
assert.ok(Array.isArray(blockDoc.messages[0].blocks[0].runs), 'inline runs are pre-parsed for the canvas renderer')

// --- screenshots travel with the export as inline data URLs ----------------
assert.ok(html.body.includes('data:image/png;base64,'), 'the shared page embeds the screenshot')
assert.ok(html.body.includes('class="shot-btn"'), 'a screenshot is clickable so it can be viewed full size')
assert.ok(html.body.includes('showModal'), 'the page opens screenshots in a built-in viewer')
assert.ok(blockDoc.messages[0].images[0].dataUrl.startsWith('data:image/png;base64,'), 'the canvas renderer gets the image too')
assert.equal(html.body.includes('［图片］'), false, 'no attachment placeholder survives once the image is inlined')

// --- permanent deletion removes the log, the cache, and the snapshots ------
const removed = await service.deleteSession(sessionId)
assert.equal(await exists(sessionDir), false, 'the session directory is gone')
assert.equal(await exists(path.join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)), false)
assert.equal(removed.checkpoints, true)
assert.deepEqual(await store.list(sessionId), [])
assert.deepEqual(await memory.list(sessionId), [])

await fs.rm(root, { recursive: true, force: true })
console.log(JSON.stringify({ ok: true, forks: forked.length, archived: archived.length, logs: logs.length }, null, 2))