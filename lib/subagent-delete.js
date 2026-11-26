/**
 * Subagent-only deletion for dsh-session-suite.
 *
 * Scope is deliberately narrow: remove subagent descendants of a CALLER while
 * leaving the caller (the main conversation) completely intact. A "delete the
 * main conversation and everything under it" path already exists in
 * SessionSuiteService.deleteSession({cascade:true}); this module never calls it.
 *
 * What the built-in Host surface lacks (and why a file-only delete looked like
 * "删不掉" when a session had a dozen children):
 *   1. official descendant discovery via `ctx.subagents.listDescendants(root)`,
 *      which reads parent catalogs instead of the filtered session list;
 *   2. releasing a RESIDENT child through `ctx.subagents.drainChildren(parent,
 *      ids)` before touching its files — otherwise the live Activation keeps
 *      the row alive in the UI;
 *   3. stopping a running child with cancel/whenIdle, bounded so no timer leaks;
 *   4. retiring the parent's append-only `subagent/catalog` row with a v3
 *      `mode:'removed'` tombstone so the lineage dropdown stops offering it;
 *   5. a transient marker session that makes open web clients refresh their
 *      session list and the parent's projections;
 *   6. Team-roster retirement for members that are still listed after deletion.
 *
 * Everything is best-effort except the file removal: a failure to release or
 * refresh must not turn a successful permanent delete into a reported failure.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const SESSION_ID_RE = /^(session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IDLE_TIMEOUT_MS = 15_000

export class SubagentDeleteError extends Error {
  constructor(message, code = 'delete-failed') {
    super(message)
    this.code = code
  }
}

/** Both on-disk spellings of a session id: `uuid` and `session-uuid`. */
export function sessionIdVariants(sessionId) {
  const id = String(sessionId ?? '')
  const out = new Set([id])
  if (id.startsWith('session-')) out.add(id.slice('session-'.length))
  else if (SESSION_ID_RE.test(id)) out.add(`session-${id}`)
  return [...out]
}

export function isValidSessionId(sessionId) {
  return SESSION_ID_RE.test(String(sessionId ?? ''))
}

function h() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** All session directories on disk, for both id spellings and every scope. */
async function findSessionDirs(sessionId) {
  const root = path.join(h(), 'sessions')
  const found = []
  let scopes = []
  try { scopes = await fs.readdir(root, { withFileTypes: true }) } catch { return found }
  for (const scope of scopes) {
    if (!scope.isDirectory()) continue
    for (const variant of sessionIdVariants(sessionId)) {
      const dir = path.join(root, scope.name, variant)
      if (await fs.stat(dir).then(s => s.isDirectory(), () => false)) found.push(dir)
    }
  }
  return found
}

async function removeSessionDirs(sessionId) {
  const dirs = await findSessionDirs(sessionId)
  for (const dir of dirs) {
    try { await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch {}
  }
  return dirs
}

function withTimeout(promise, ms = IDLE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new SubagentDeleteError('teardown timed out', 'teardown-timeout')), ms)
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}

function agentFor(ctx, sessionId) {
  const agents = ctx.get?.('agents')
  if (!agents || typeof agents.get !== 'function') return undefined
  for (const variant of sessionIdVariants(sessionId)) {
    const agent = agents.get(variant)
    if (agent !== undefined) return agent
  }
  return undefined
}

/** Normalize one listDescendants row (child or diagnostic) into a tree node. */
function normalizeRow(row) {
  const diagnostic = row?.kind === 'diagnostic'
  return {
    id: String(row?.id ?? ''),
    parentId: row?.parentId === undefined ? undefined : String(row.parentId),
    depth: typeof row?.depth === 'number' ? row.depth : 1,
    mode: typeof row?.mode === 'string' ? row.mode : (diagnostic ? 'unknown' : 'unknown'),
    activity: row?.activity === 'running' ? 'running' : 'inactive',
    label: typeof row?.label === 'string' && row.label ? row.label : String(row?.id ?? ''),
    hasChildren: row?.hasChildren === true,
    ...(diagnostic ? { unreadable: row.reason } : {}),
  }
}

/**
 * Discover CALLER's descendants. root itself is NEVER included, which is the
 * single most important safety property of this module.
 *
 * Falls back to a persisted-header lineage walk when the official projection
 * is unavailable; that path also never includes rootId.
 */
async function descendants(ctx, rootId, signal) {
  const subagents = ctx.get?.('subagents')
  if (subagents && typeof subagents.listDescendants === 'function') {
    try {
      const rows = await subagents.listDescendants(rootId, signal)
      return rows.map(normalizeRow).filter(row => row.id && row.id !== rootId)
    } catch (error) {
      if (signal?.aborted === true || error?.code === 'CANCELLED') throw error
      // fall through
    }
  }
  const persistence = ctx.get?.('sessionPersistence')
  if (!persistence || typeof persistence.list !== 'function') return []
  const snapshots = await persistence.list(signal)
  const headers = new Map()
  for (const snap of snapshots ?? []) {
    const header = snap && typeof snap === 'object' ? (snap.header ?? snap) : undefined
    if (header?.id !== undefined) headers.set(String(header.id), header)
  }
  const out = []
  for (const [id, header] of headers) {
    if (id === rootId || header.origin !== 'subagent') continue
    // Walk parent links up to root; include only genuine descendants.
    let cursor = header
    let depth = 0
    let onPath = false
    for (let guard = 0; guard < 64; guard += 1) {
      const parent = cursor?.parentSession
      if (parent === undefined) break
      depth += 1
      if (String(parent) === rootId) { onPath = true; break }
      cursor = headers.get(String(parent))
      if (!cursor) break
    }
    if (!onPath) continue
    out.push({
      id, parentId: String(header.parentSession ?? rootId), depth,
      mode: 'one-shot',
      activity: agentFor(ctx, id) ? 'running' : 'inactive',
      label: String(header.label ?? id),
      hasChildren: false,
    })
  }
  return out
}

export { descendants }

/** Only ids inside the caller's descendant set may be deleted. */
async function authorize(ctx, rootId, requested, signal) {
  if (!isValidSessionId(rootId)) throw new SubagentDeleteError(`invalid caller session id: ${rootId}`, 'invalid-session-id')
  const rows = await descendants(ctx, rootId, signal)
  const byId = new Map(rows.map(row => [row.id, row]))
  // Accept both spellings of the requested id and of discovered ids.
  const key = id => sessionIdVariants(id).sort().join('|')
  const wanted = Array.isArray(requested) ? requested : [requested]
  const targets = []
  for (const raw of wanted) {
    const id = String(raw ?? '')
    if (!isValidSessionId(id)) throw new SubagentDeleteError(`invalid subagent id: ${id}`, 'invalid-session-id')
    const row = rows.find(r => sessionIdVariants(r.id).some(v => sessionIdVariants(id).includes(v)))
    if (!row) throw new SubagentDeleteError(`subagent ${id} is not a descendant of session ${rootId}`, 'not-your-subagent')
    targets.push(row)
  }
  return { rows, byId, targets, key }
}

/** Children-first ordering; root is never in this list. */
function childFirst(rows, targets) {
  const ids = new Set(targets.map(t => t.id))
  const parentOf = new Map(rows.map(r => [r.id, r.parentId]))
  const picked = new Set()
  for (const target of targets) {
    // include target's own descendants (when recursive) — but ONLY descendants,
    // never ancestors and never the caller root.
    for (const row of rows) {
      let cursor = row.id
      for (let guard = 0; guard < 128; guard += 1) {
        if (ids.has(cursor) || picked.has(row.id)) { picked.add(row.id); break }
        const parent = parentOf.get(cursor)
        if (!parent) break
        cursor = parent
      }
    }
  }
  return [...picked]
    .map(id => rows.find(r => r.id === id) ?? { id, depth: 1 })
    .sort((a, b) => (b.depth ?? 0) - (a.depth ?? 0) || a.id.localeCompare(b.id))
}

export { childFirst }

async function release(ctx, sessionId, parentSessionId) {
  const subagents = ctx.get?.('subagents')
  const parentAgent = agentFor(ctx, parentSessionId)
  let drained = false
  if (subagents && parentAgent) {
    const drain = typeof subagents.drainChildren === 'function'
      ? subagents.drainChildren.bind(subagents)
      : typeof subagents.drainContinuableChildren === 'function'
        ? subagents.drainContinuableChildren.bind(subagents)
        : undefined
    if (drain) {
      try { await withTimeout(drain(parentAgent, [sessionId])); drained = true } catch {}
    }
  }
  let stopped = false
  const agent = agentFor(ctx, sessionId)
  if (agent?.status === 'running' && typeof agent.cancel === 'function') {
    try { agent.cancel({ kind: 'user' }); stopped = true } catch {}
  }
  if (typeof agent?.whenIdle === 'function') {
    try { await withTimeout(agent.whenIdle()) } catch {}
  }
  const sessions = ctx.get?.('sessions')
  if (sessions && typeof sessions.get === 'function') {
    for (const variant of sessionIdVariants(sessionId)) {
      const session = sessions.get(variant)
      if (!session) continue
      if (typeof sessions.flush === 'function') { try { await sessions.flush(session) } catch {} }
      const store = sessions.store
      if (store && typeof store.get === 'function' && typeof store.delete === 'function') {
        try { if (store.get(variant) !== undefined) store.delete(variant) } catch {}
      }
    }
  }
  return { drained, stopped }
}

/** Retire the deleted child on its parent's append-only catalog (v3 tombstone). */
function retireCatalog(ctx, parentSessionId, childId) {
  const sessions = ctx.get?.('sessions')
  const parent = sessions && typeof sessions.get === 'function' ? sessions.get(parentSessionId) : undefined
  if (!parent || typeof parent.append !== 'function') return false
  try {
    parent.append('subagent/catalog', { version: 3, childId, childCreatedAt: Date.now(), mode: 'removed' })
    if (typeof sessions.flush === 'function') void sessions.flush(parent).catch(() => {})
    return true
  } catch { return false }
}

/** Remove the child's row from storage domains and workspace accounting. */
async function stripStorage(ctx, sessionId) {
  const out = { projRemoved: false, workspaceRemoved: false }
  // Direct file removal first: the storageDomain seam is optional and its
  // in-memory table may not flush this session's row. DSH itself keeps the
  // projection cache as <home>/storages/session_projcache/sessions/<id>.json.
  for (const variant of sessionIdVariants(sessionId)) {
    const file = path.join(h(), 'storages', 'session_projcache', 'sessions', `${variant}.json`)
    try {
      await fs.rm(file, { force: true })
      out.projRemoved = true
    } catch {}
  }
  const sd = ctx.get?.('storageDomain')
  if (!sd || typeof sd.get !== 'function') return out
  const variants = sessionIdVariants(sessionId)
  const proj = sd.get('session_projcache')
  if (proj && typeof proj.table === 'function') {
    try {
      const sessions = proj.table('sessions')
      for (const v of variants) {
        if (sessions.get(v) !== undefined) { await sessions.delete(v); out.projRemoved = true }
      }
    } catch {}
  }
  const ws = sd.get('workspace')
  if (ws && typeof ws.table === 'function') {
    try {
      const workspaces = ws.table('workspaces')
      for (const [wid, rec] of workspaces.entries()) {
        if (rec && Array.isArray(rec.sessionIds) && variants.some(v => rec.sessionIds.includes(v))) {
          await workspaces.put(wid, { ...rec, sessionIds: rec.sessionIds.filter(x => !variants.includes(x)) })
          out.workspaceRemoved = true
        }
      }
    } catch {}
    try {
      const g = ws.global
      if (g && typeof g.get === 'function' && typeof g.set === 'function') {
        const state = g.get()
        if (state && Array.isArray(state.archivedSessionIds) && variants.some(v => state.archivedSessionIds.includes(v))) {
          await g.set({ ...state, archivedSessionIds: state.archivedSessionIds.filter(x => !variants.includes(x)) })
          out.workspaceRemoved = true
        }
      }
    } catch {}
  }
  return out
}

/** Ask open web clients to refresh, without keeping any marker artifact. */
async function emitRefreshMarker(ctx, parentSessionId) {
  const sessions = ctx.get?.('sessions')
  if (!sessions || typeof sessions.prepare !== 'function') return false
  const markerId = `session-${randomUUID()}`
  let detach
  try {
    const marker = sessions.prepare(markerId, { meta: { parentSession: parentSessionId } })
    detach = sessions.enter(marker)
    sessions.announce(marker)
    if (typeof sessions.flush === 'function') await sessions.flush(marker)
    await new Promise(r => setTimeout(r, 250))
    return true
  } catch { return false } finally {
    try { detach?.() } catch {}
    // sweep every spelling, every scope
    for (let i = 0; i < 20; i += 1) {
      await removeSessionDirs(markerId)
      if ((await findSessionDirs(markerId)).length === 0) break
      await new Promise(r => setTimeout(r, 20))
    }
  }
}

/**
 * Delete ONLY subagents of `callerSessionId`. The caller is never a target.
 * @param {any} ctx plugin context
 * @param {string} callerSessionId main conversation to keep intact
 * @param {string|string[]} subagentIds descendant(s) to remove
 * @param {{recursive?: boolean, signal?: AbortSignal}} [options]
 * @returns {Promise<object>} per-target report
 */
export async function deleteSubagents(ctx, callerSessionId, subagentIds, options = {}) {
  const { rows, targets } = await authorize(ctx, callerSessionId, subagentIds, options.signal)

  // Non-recursive is strict: a target that still has descendants is refused
  // BEFORE anything is released or deleted. Check this on the discovered tree,
  // not on the picked list, so a hidden child cannot slip through.
  if (options.recursive !== true) {
    const parentOf = new Map(rows.map(r => [r.id, r.parentId]))
    for (const target of targets) {
      const descendantCount = rows.filter(row => {
        let cursor = row.id
        for (let guard = 0; guard < 128; guard += 1) {
          if (sessionIdVariants(cursor).some(v => sessionIdVariants(target.id).includes(v))) return true
          const parent = parentOf.get(cursor)
          if (!parent) return false
          cursor = parent
        }
        return false
      }).length
      if (descendantCount > 0) {
        throw new SubagentDeleteError(
          `subagent ${target.id} has ${descendantCount} descendant(s); pass recursive: true to delete the subtree`,
          'has-descendants',
        )
      }
    }
  }

  const all = childFirst(rows, targets)
  const ordered = options.recursive === true
    ? all
    : all.filter(entry => targets.some(t => sessionIdVariants(t.id).includes(entry.id)))
  const results = []
  for (const entry of ordered) {
    const id = entry.id
    const parent = entry.parentId ?? callerSessionId
    const releaseInfo = await release(ctx, id, parent)
    const dirs = await removeSessionDirs(id)
    const storage = await stripStorage(ctx, id)
    const catalogRetired = retireCatalog(ctx, parent, id)
    const live = agentFor(ctx, id) !== undefined
    results.push({
      sessionId: id,
      parentSessionId: parent,
      deleted: dirs.length > 0 || storage.projRemoved || storage.workspaceRemoved || live,
      dirsRemoved: dirs.length,
      catalogRetired,
      ...storage,
      ...releaseInfo,
    })
  }
  const refreshPulse = results.some(r => r.deleted)
    ? await emitRefreshMarker(ctx, callerSessionId)
    : false
  return { callerSessionId, keptCaller: true, deleted: results, refreshPulse }
}

/**
 * List the caller's subagents without touching the main conversation.
 */
export async function listSubagents(ctx, callerSessionId, options = {}) {
  const { rows } = await authorize(ctx, callerSessionId, [], options.signal)
  return rows.map(row => {
    const dirs = findSessionDirs(row.id)
    return { ...row, present: dirs.length > 0 }
  })
}

export { stripStorage, retireCatalog, emitRefreshMarker }

/**
 * Register the two model-facing tools.
 *
 * `delete_subagents` takes a LIST so a session with a dozen leftover children
 * is one call, not twelve. `recursive` is explicit: without it a target that
 * still has children is refused, matching the reference plugin's safety rule.
 *
 * The caller session comes from the *executing agent*, never from the model:
 * a model cannot pass someone else's root and delete that conversation's tree.
 */
export function registerSubagentTools(ctx, { tools } = {}) {
  const registry = tools ?? ctx.get?.('tools')
  if (!registry || typeof registry.register !== 'function') return () => {}

  const callerFrom = exec => {
    const agent = exec?.agent
    return agent?.sessionId ?? agent?.session?.id ?? agent?.id
  }

  const offList = registry.register({
    name: 'list_subagents',
    description:
      'List the subagents belonging to the CURRENT conversation (the caller), including finished one-shot children. '
      + 'Never touches or deletes anything. Use this before delete_subagents to see which ids exist.',
    parameters: {
      type: 'object',
      properties: {
        activity: { type: 'string', enum: ['running', 'inactive'], description: 'optional filter' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          subagents: { type: 'array', items: { type: 'object' } },
        },
        required: ['subagents'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `subagents: ${value?.subagents?.length ?? 0}`,
        },
      ],
    },
    async execute(args, exec) {
      const caller = callerFrom(exec)
      if (!caller) throw new SubagentDeleteError('no caller session in tool context', 'no-caller')
      const rows = await listSubagents(ctx, caller)
      const filtered = args?.activity ? rows.filter(r => r.activity === args.activity) : rows
      return { subagents: filtered }
    },
    isConcurrencySafe() { return true },
  })

  const offDelete = registry.register({
    name: 'delete_subagents',
    description:
      'Permanently delete subagent sessions of the CURRENT conversation ONLY. The main conversation is never deleted. '
      + 'Pass one or more ids from list_subagents. By default a target with its own children is refused: '
      + 'set recursive:true to delete its whole subtree, child-first. Running children are stopped and released first. '
      + 'An id outside this conversation is rejected. This cannot be undone.',
    parameters: {
      type: 'object',
      properties: {
        subagent_ids: {
          type: 'array', items: { type: 'string' }, minItems: 1,
          description: 'subagent session ids from list_subagents',
        },
        recursive: { type: 'boolean', description: 'delete the target and its descendants (default false)' },
      },
      required: ['subagent_ids'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          keptCaller: { type: 'boolean' },
          deleted: { type: 'array', items: { type: 'object' } },
          refreshPulse: { type: 'boolean' },
        },
        required: ['keptCaller', 'deleted'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `deleted ${value?.deleted?.length ?? 0} subagent(s); main conversation kept`,
        },
      ],
    },
    async execute(args, exec) {
      const caller = callerFrom(exec)
      if (!caller) throw new SubagentDeleteError('no caller session in tool context', 'no-caller')
      return await deleteSubagents(ctx, caller, args?.subagent_ids ?? [], { recursive: args?.recursive === true })
    },
    isConcurrencySafe() { return false },
  })

  return () => { try { offList?.() } catch {}; try { offDelete?.() } catch {} }
}
