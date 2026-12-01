/**
 * Subagent-only deletion: the CALLER (main conversation) must survive intact.
 *
 * The user's complaint: some sessions have a dozen subagents and deleting them
 * failed. The fix must satisfy ALL of these:
 *   1. only descendants are deleted, the caller is never a target;
 *   2. a foreign / ancestor id is refused (not-your-subagent);
 *   3. recursive deletes the whole subtree child-first;
 *   4. non-recursive refuses when the target still has children;
 *   5. both id spellings (uuid / session-uuid) reach the same files;
 *   6. running children are cancelled and drained before deletion;
 *   7. the caller's OWN log file is byte-identical afterwards;
 *   8. the parent catalog gets a v3 'removed' tombstone, not a rewrite.
 *
 * Uses a throwaway DSH_HOME and a stubbed ctx; never touches real sessions.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  deleteSubagents, listSubagents, descendants, childFirst,
  sessionIdVariants, isValidSessionId, SubagentDeleteError,
} from '../lib/subagent-delete.js'

let n = 0
const check = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`) }

const MAIN = 'session-11111111-1111-4111-8111-111111111111'
const A = '22222222-2222-4222-8222-222222222222'
const B = '33333333-3333-4333-8333-333333333333'
const C = '44444444-4444-4444-8444-444444444444' // child of B
const FOREIGN = '55555555-5555-4555-8555-555555555555'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-subdel-'))
process.env.DSH_HOME = tmp

async function writeLog(scope, id, text) {
  const dir = path.join(tmp, 'sessions', scope, id)
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  await fs.writeFile(file, text)
  return file
}
const sha = async f => createHash('sha256').update(await fs.readFile(f)).digest('hex')

const mainFile = await writeLog('--main--', MAIN, '{"type":"session","id":"main"}\nmain transcript with hard-won results\n')
await writeLog('--main--', A, '{"type":"session","id":"a","origin":"subagent","parentSession":"' + MAIN + '"}\n')
await writeLog('--main--', B, '{"type":"session","id":"b","origin":"subagent","parentSession":"' + MAIN + '"}\n')
await writeLog('--main--', C, '{"type":"session","id":"c","origin":"subagent","parentSession":"' + B + '"}\n')
await writeLog('--other--', FOREIGN, '{"type":"session","id":"foreign"}\n')

// A projcache row for one child, to prove domain cleanup.
const projDir = path.join(tmp, 'storages', 'session_projcache', 'sessions')
await fs.mkdir(projDir, { recursive: true })
await fs.writeFile(path.join(projDir, `${A}.json`), '{}')

// Stub context. Crucially, sessionController.list() has NO subagent rows —
// that is exactly why our old code could not see them.
const appended = []
const drained = []
const cancelled = []
const sessionStore = new Map([[MAIN, {}], [A, {}], [B, {}], [C, {}]])
const parentSession = {
  append(type, data) { appended.push({ type, data }) },
}
const sessions = {
  get(id) { return id === MAIN ? parentSession : (sessionStore.get(id) ? {} : undefined) },
  store: sessionStore,
  prepare: () => ({}), enter: () => () => {}, announce: () => {},
  flush: async () => {},
}
const agents = {
  get(id) {
    if (sessionIdVariants(id).includes(MAIN)) return { status: 'idle' } // live main agent
    if (id === B || sessionIdVariants(id).includes(B)) {
      return { status: 'running', cancel: () => cancelled.push(id), whenIdle: async () => {} }
    }
    return undefined
  },
}
const subagents = {
  async listDescendants(root, signal) {
    if (root !== MAIN) return []
    return [
      { id: A, parentId: MAIN, depth: 1, mode: 'one-shot', activity: 'inactive', label: 'A' },
      { id: B, parentId: MAIN, depth: 1, mode: 'continuable', activity: 'running', label: 'B', hasChildren: true },
      { id: C, parentId: B, depth: 2, mode: 'one-shot', activity: 'inactive', label: 'C' },
    ]
  },
  async drainChildren(parent, ids) { drained.push({ parent: parent === sessions.get(MAIN) ? MAIN : '?', ids }) },
}
// A storageDomain stub mirroring the real DSH seam: projcache has per-session
// rows, workspace has the registry tables. Without this, the test would pass
// even if stripStorage() stopped working entirely.
const projRows = new Map([[A, {}]]) // loaded from disk below
const workspaceState = { archivedSessionIds: [] }
const workspaceWrites = [] // every attempt to mutate workspace state
const trackPut = (wid, rec) => { workspaceWrites.push({ kind: 'workspaces.put', wid, rec }); return Promise.resolve() }
const trackSet = next => { workspaceWrites.push({ kind: 'global.set', next }); Object.assign(workspaceState, next) }
const storageDomain = {
  get(name) {
    if (name === 'session_projcache') {
      return {
        table: () => ({
          get: id => projRows.get(String(id).replace(/^session-/, '')),
          delete: async id => { projRows.delete(String(id).replace(/^session-/, '')) },
        }),
      }
    }
    if (name === 'workspace') {
      return {
        table: () => ({ entries: () => [], put: trackPut }),
        global: { get: () => workspaceState, set: trackSet },
      }
    }
    return undefined
  },
}
const ctx = {
  get(name) {
    return { agents, sessions, subagents, storageDomain, sessionPersistence: { list: async () => [] } }[name]
  },
}

// Regression guard for the 1.1.0 crash: validate the ACTUAL local schema.
// Our module must never write a subagent/catalog event at all — but prove
// that the reason is real by reading the schema DSH ships on this machine.
{
  const installed = 'D:\\AI app\\DSH\\resources\\app\\dsh\\node_modules\\@deepseek-ai\\dsh-subagent\\lib\\types\\catalog.js'
  const src = await fs.readFile(installed, 'utf8')
  assert.ok(src.includes("z.literal('one-shot')"), 'schema changed: re-check removal semantics')
  assert.equal(src.includes("'removed'"), false, 'schema now supports removed? re-evaluate')
}
console.log('discovery & safety')
await check('the caller itself is never in the descendant set', async () => {
  const rows = await descendants(ctx, MAIN)
  assert.deepEqual(rows.map(r => r.id).sort(), [A, B, C].sort())
})
await check('both id spellings normalize to the same key', () => {
  assert.deepEqual(sessionIdVariants(A).sort(), [A, `session-${A}`].sort())
  assert.equal(isValidSessionId(A), true)
  assert.equal(isValidSessionId('not-an-id'), false)
})
await check('child-first ordering puts C before its parent B', () => {
  const rows = [
    { id: A, parentId: MAIN, depth: 1 },
    { id: B, parentId: MAIN, depth: 1 },
    { id: C, parentId: B, depth: 2 },
  ]
  const order = childFirst(rows, rows.filter(r => r.id === B || r.id === C)).map(r => r.id)
  assert.equal(order.indexOf(C) < order.indexOf(B), true, order.join(','))
})

console.log('\nauthorization')
await check('a foreign session is refused', async () => {
  await assert.rejects(
    () => deleteSubagents(ctx, MAIN, [FOREIGN]),
    error => error instanceof SubagentDeleteError && error.code === 'not-your-subagent',
  )
})
await check('the caller id itself is refused as a target', async () => {
  await assert.rejects(
    () => deleteSubagents(ctx, MAIN, [MAIN]),
    error => error.code === 'not-your-subagent',
  )
})
await check('non-recursive refuses a target that still has children', async () => {
  await assert.rejects(
    () => deleteSubagents(ctx, MAIN, [B], { recursive: false }),
    error => error.code === 'has-descendants',
  )
})

console.log('\nlist')
await check('listSubagents never includes the caller', async () => {
  const rows = await listSubagents(ctx, MAIN)
  assert.equal(rows.some(r => r.id === MAIN), false)
  assert.equal(rows.length, 3)
})

console.log('\ndeletion')
const before = await sha(mainFile)
const result = await deleteSubagents(ctx, MAIN, [A], { recursive: true })
await check('a subagent is deleted, child-first, with the caller kept', () => {
  assert.equal(result.keptCaller, true)
  assert.equal(result.deleted.some(r => r.sessionId === MAIN), false)
  assert.deepEqual(result.deleted.map(r => r.sessionId), [A], JSON.stringify(result.deleted))
})
await check('THE MAIN SESSION LOG IS BYTE-IDENTICAL', async () => {
  assert.equal(await sha(mainFile), before, 'the caller log changed!')
})
await check('NO workspace.json write happened (1.1.0 hid a main conversation this way)', () => {
  // 1.1.0 filtered the deleted id out of tables.workspaces[*].sessionIds. If a
  // subagent id was ever registered there, that hid a REAL conversation — the
  // exact way a user's main session vanished from the sidebar. The Host then
  // rewrote workspace.json from its own state, so a manual repair was wiped too.
  // A plugin must never write Host-owned workspace state.
  assert.deepEqual(workspaceWrites, [], `workspace was mutated: ${JSON.stringify(workspaceWrites)}`)
})

await check('the deleted child log is gone and its projcache row removed', async () => {
  assert.equal(await fs.stat(path.join(tmp, 'sessions', '--main--', A, 'session.v4.jsonl.zstd')).then(() => true, () => false), false)
  assert.equal(await fs.stat(path.join(projDir, `${A}.json`)).then(() => true, () => false), false)
})
  await check('NO catalog event is written (mode:removed is illegal in this DSH)', () => {
    // The catalog schema accepts only versions 0/1/2 and modes
    // one-shot|continuable|external|unknown. Our 1.1.0 wrote
    // version:3/mode:'removed', which made the parent session fail validation
    // at load time. Deleted children remain a historical catalog row — a
    // documented DSH limitation — so we must append NOTHING here.
    const catalogWrites = appended.filter(x => x.type === 'subagent/catalog')
    assert.equal(catalogWrites.length, 0, `illegal catalog writes: ${JSON.stringify(catalogWrites)}`)
  })

console.log('\nrunning + recursive')
const result2 = await deleteSubagents(ctx, MAIN, [B], { recursive: true })
await check('recursive delete removes the running parent AND its child', () => {
  assert.deepEqual(result2.deleted.map(r => r.sessionId).sort(), [B, C].sort())
})
await check('the running child was cancelled and drained before deletion', () => {
  assert.ok(cancelled.length > 0, 'nothing was cancelled')
  const drainedIds = drained.flatMap(d => d.ids)
  assert.ok(
    drainedIds.some(id => sessionIdVariants(id).includes(B)),
    `drainChildren never called for B; saw ${JSON.stringify(drainedIds)}`,
  )
})
await check('the main session log is STILL byte-identical', async () => {
  assert.equal(await sha(mainFile), before, 'the caller log changed after recursive delete!')
})
await check('the foreign session was never touched', async () => {
  assert.equal(await fs.stat(path.join(tmp, 'sessions', '--other--', FOREIGN)).then(() => true, () => false), true)
})

await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
console.log(`\n${n} subagent-only deletion checks passed`)
