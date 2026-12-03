/**
 * Skill layer for dsh-session-suite.
 *
 * A skill is DATA, never code: a JSON record whose body is plain text. This
 * module never imports, evaluates, or hot-mounts anything. That is the whole
 * safety story — the model can propose text, and only text, gets stored.
 *
 * Design position (mirrors ZK-Andy/dsh-continual-evolve, and our own T1 rule):
 *   **the model proposes, the code is the only writer.**
 * Every proposal passes an independent gate inside one atomic write. No safety
 * property here depends on model self-discipline, and nothing reaches disk that
 * failed a gate.
 *
 * Storage layout (all under ~/.dsh/storages/dsh-session-suite/skills/):
 *   <scopeKey>.json           current state, one file per scope
 *   history/<id>@<ver>.json   every superseded version, never deleted
 *
 * A skill is never hard-deleted: `status: 'deprecated'` plus `supersededBy`
 * keeps the audit trail, and rollback needs the old record to still exist.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'

// --- constants ---------------------------------------------------------------

/** Body ceiling. Hermes uses 15KB for a whole SKILL.md; ours is text guidance. */
export const MAX_BODY = 2000
export const MAX_TRIGGER_ITEMS = 20
export const MAX_NAME = 60
export const NEAR_DUPLICATE_RATIO = 0.85
export const MIN_OCCURRENCES_FOR_REVIEW = 2

export const SCOPES = ['workspace', 'global']
export const SOURCES = ['incident', 'review', 'user']
export const STATUSES = ['active', 'deprecated']

/**
 * Words that make a rule unfalsifiable. A skill saying "just be careful" cannot
 * be followed, so it must never become a stored rule — it only adds noise to
 * every future prompt that injects it.
 */
export const VAGUE_PATTERNS = [
  /凭记忆/, /凭经验/, /应该没问题/, /大概/, /可能是吧/,
  /注意一下/, /小心一点/, /尽量/, /最好还是/, /差不多就行/,
]

/** Actionable rules name an order or an obligation. */
export const ACTION_MARKERS = [
  /先/, /再/, /然后/, /必须/, /禁止/, /不要/, /一律/, /应当/, /需要/, /之前/, /之后/,
]

// --- ids & paths -------------------------------------------------------------

export function scopeKeyOf(scope, workspaceKey) {
  return scope === 'global' ? 'global' : `ws-${String(workspaceKey ?? '').slice(0, 16)}`
}

/**
 * Deterministic id: the model may NOT choose it. Binding id to name+scope makes
 * a rename impossible to sneak in as "a new skill", and makes a re-proposal of
 * the same name collide on purpose (which G3 then turns into an update).
 */
export function skillId(name, scope, workspaceKey) {
  const seed = `${scope}\u0000${scope === 'global' ? '' : String(workspaceKey ?? '')}\u0000${String(name ?? '').trim()}`
  return 'skl_' + createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 16)
}

export function skillsRoot(home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  return path.join(home, 'storages', 'dsh-session-suite', 'skills')
}

// --- text helpers ------------------------------------------------------------

const normalise = s => String(s ?? '').replace(/\s+/g, ' ').trim()

/** Character bigrams, which work for Chinese without a word segmenter. */
function bigrams(text) {
  const t = normalise(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const out = new Map()
  for (let i = 0; i < t.length - 1; i += 1) {
    const g = t.slice(i, i + 2)
    out.set(g, (out.get(g) ?? 0) + 1)
  }
  return out
}

/** Jaccard over bigram sets: cheap, deterministic, no model call. */
export function similarity(a, b) {
  const A = bigrams(a)
  const B = bigrams(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const g of A.keys()) if (B.has(g)) inter += 1
  return inter / (A.size + B.size - inter)
}

// --- storage -----------------------------------------------------------------

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw new Error(`skill store unreadable at ${file}: ${error.message}`)
  }
}

/** Atomic replace: write a temp file in the same dir, then rename over. */
async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmp, Buffer.from(JSON.stringify(value, null, 2), 'utf8'))
  await fs.rename(tmp, file)
}

export class SkillStore {
  /**
   * @param {{ root?: string, log?: (m: string, e?: unknown) => void }} [options]
   */
  constructor(options = {}) {
    this.root = options.root ?? skillsRoot()
    this.log = options.log ?? (() => {})
  }

  fileFor(scope, workspaceKey) {
    return path.join(this.root, `${scopeKeyOf(scope, workspaceKey)}.json`)
  }

  /** @returns {Promise<{ scopeKey: string, skills: any[] }>} */
  async load(scope, workspaceKey) {
    const file = this.fileFor(scope, workspaceKey)
    const doc = await readJson(file)
    return {
      scopeKey: scopeKeyOf(scope, workspaceKey),
      skills: Array.isArray(doc?.skills) ? doc.skills : [],
    }
  }

  async save(scope, workspaceKey, skills) {
    const file = this.fileFor(scope, workspaceKey)
    await writeJsonAtomic(file, {
      scopeKey: scopeKeyOf(scope, workspaceKey),
      updatedAt: Date.now(),
      skills,
    })
  }

  /** Every version that is about to be replaced is archived first. */
  async archive(skill) {
    const dir = path.join(this.root, 'history')
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, `${skill.id}@${skill.version}.json`)
    await writeJsonAtomic(file, skill)
  }

  /** Oldest-first list of archived versions for one skill id. */
  async history(id) {
    const dir = path.join(this.root, 'history')
    let names = []
    try { names = await fs.readdir(dir) } catch { return [] }
    const mine = names
      .filter(n => n.startsWith(`${id}@`) && n.endsWith('.json'))
      .sort((a, b) => {
        const va = Number(a.split('@')[1].replace('.json', ''))
        const vb = Number(b.split('@')[1].replace('.json', ''))
        return va - vb
      })
    const out = []
    for (const n of mine) {
      const rec = await readJson(path.join(dir, n))
      if (rec) out.push(rec)
    }
    return out
  }
}

// --- gates -------------------------------------------------------------------

/**
 * G1-G10. Each returns a failure code or undefined.
 * Order matters: cheap structural checks run before expensive text analysis,
 * and the model gets the FIRST concrete reason so it can fix one thing.
 *
 * @param {any} proposal raw proposal from the model
 * @param {{ existing: any[], scope: string, workspaceKey?: string }} env
 * @returns {{ code: string, message: string } | undefined}
 */
export function checkProposal(proposal, env) {
  const fail = (code, message) => ({ code, message })

  // G1 schema
  if (!proposal || typeof proposal !== 'object') return fail('invalid-schema', 'proposal must be an object')
  const name = normalise(proposal.name)
  if (!name) return fail('invalid-schema', 'name is required')
  if (name.length > MAX_NAME) return fail('invalid-schema', `name exceeds ${MAX_NAME} characters`)
  const body = normalise(proposal.body)
  if (!body) return fail('invalid-schema', 'body is required')
  if (body.length > MAX_BODY) return fail('invalid-schema', `body exceeds ${MAX_BODY} characters (${body.length})`)
  if (!SCOPES.includes(proposal.scope)) return fail('invalid-schema', `scope must be one of ${SCOPES.join('|')}`)

  const trigger = proposal.trigger
  if (!trigger || typeof trigger !== 'object') return fail('invalid-schema', 'trigger is required')

  // G2 idempotent id — a model-supplied id that disagrees is a hard error,
  // because accepting it would let a rename masquerade as a new skill.
  const expectedId = skillId(name, proposal.scope, env.workspaceKey)
  if (proposal.id !== undefined && proposal.id !== expectedId) {
    return fail('id-mismatch', `id must be "${expectedId}" for this name+scope, or omitted`)
  }

  const existing = Array.isArray(env.existing) ? env.existing : []
  const sameName = existing.find(s => normalise(s.name) === name)
  const others = existing.filter(s => s !== sameName)

  // G3 duplicate name in the same scope means UPDATE, not create. We let it
  // through but mark intent so the caller records a version bump, never a twin.
  // (An explicit create with a taken name is refused; the caller decides.)
  if (proposal.intent === 'create' && sameName) {
    return fail('duplicate-name', `a skill named "${name}" already exists; propose intent=update to change it`)
  }

  // G4 near-duplicate body against a DIFFERENT name — two names for one rule is
  // exactly the drift that makes an index useless after a few months.
  for (const other of others) {
    const ratio = similarity(body, other.body)
    if (ratio >= NEAR_DUPLICATE_RATIO) {
      return fail('near-duplicate', `body is ${(ratio * 100).toFixed(0)}% similar to "${other.name}"; merge into it instead`)
    }
  }

  // G5 scope leak: a body naming a concrete repo path or a credential is
  // workspace-specific, so promoting it to global would inject a stranger's
  // facts into every project.
  const leak = detectScopeLeak(body)
  if (leak && proposal.scope === 'global') {
    return fail('scope-leak', `body mentions ${leak}, which is workspace-specific; use scope=workspace`)
  }

  // G6 trigger must be able to fire. A skill with no trigger can only be found
  // by accident, which means it will not be found.
  const keywords = Array.isArray(trigger.keywords) ? trigger.keywords.map(normalise).filter(Boolean) : []
  if (keywords.length < 2) return fail('no-trigger', 'trigger.keywords needs at least 2 entries')
  if (keywords.length > MAX_TRIGGER_ITEMS) return fail('no-trigger', `trigger.keywords exceeds ${MAX_TRIGGER_ITEMS} entries`)

  // G7 evidence: a rule distilled by review needs to have actually recurred.
  const source = proposal.evidence?.source
  if (source !== undefined && !SOURCES.includes(source)) {
    return fail('invalid-schema', `evidence.source must be one of ${SOURCES.join('|')}`)
  }
  if (source === 'review') {
    const n = Number(proposal.evidence?.occurrences ?? 0)
    if (!Number.isFinite(n) || n < MIN_OCCURRENCES_FOR_REVIEW) {
      return fail('insufficient-evidence', `source=review needs occurrences >= ${MIN_OCCURRENCES_FOR_REVIEW}`)
    }
  }

  // G8 actionable: a description cannot be followed, so it earns no slot.
  if (!ACTION_MARKERS.some(re => re.test(body))) {
    return fail('not-actionable', 'body must state an order or an obligation (先/再/必须/禁止/之前/之后 …)')
  }

  // G9 optimistic concurrency: without this, two proposals computed from the
  // same baseline silently overwrite each other.
  if (proposal.expectedVersion !== undefined && sameName) {
    if (Number(proposal.expectedVersion) !== Number(sameName.version)) {
      return fail('stale-version', `expectedVersion ${proposal.expectedVersion} but "${name}" is at version ${sameName.version}`)
    }
  }

  // G10 vague wording: unfalsifiable rules are noise — UNLESS the rule is
  // forbidding that exact behaviour. "凭记忆写" alone is noise; "不要凭记忆写"
  // is a concrete prohibition, and rejecting it would reject the most useful
  // class of correction a user can give.
  const prohibition = /(不要|禁止|别|不能|不可|切勿|不许|严禁)/.test(body)
  for (const re of VAGUE_PATTERNS) {
    if (!re.test(body)) continue
    if (prohibition) {
      // Only clear the match when a negation sits immediately before the vague
      // term; a vague term elsewhere in the sentence is still noise.
      const before = body.slice(Math.max(0, body.search(re) - 6), body.search(re) + re.source.length)
      if (/(不要|禁止|别|不能|不可|切勿|不许|严禁)/.test(before)) continue
    }
    return fail('vague-wording', `body contains a vague phrase (${re.source}); state a concrete action instead`)
  }

  return undefined
}

/** Concrete markers that a body belongs to one workspace, not to everyone. */
export function detectScopeLeak(body) {
  const text = String(body ?? '')
  const drive = text.match(/\b[A-Za-z]:[\\/][^\s,。；;]+/)
  if (drive) return `a local path (${drive[0]})`
  if (/\\\\[A-Za-z0-9._-]+\\/.test(text)) return 'a UNC path'
  if (/\b(api[_-]?key|token|password|secret)\s*[:=]/i.test(text)) return 'a credential'
  if (/\b(https?:\/\/)?(localhost|127\.0\.0\.1):\d+/.test(text)) return 'a local endpoint'
  return undefined
}

// --- write path --------------------------------------------------------------

/**
 * Validate then persist in one step. The store is the only writer.
 *
 * @returns {Promise<{ ok: true, skill: any, action: 'create'|'update' } | { ok: false, code: string, message: string }>}
 */
export async function proposeSkill(store, proposal, env) {
  const { scope, workspaceKey } = env
  const loaded = await store.load(scope, workspaceKey)
  const failure = checkProposal(proposal, { existing: loaded.skills, scope, workspaceKey })
  if (failure) return { ok: false, ...failure }

  const name = normalise(proposal.name)
  const existing = loaded.skills.find(s => normalise(s.name) === name)
  const now = Date.now()
  const triggerKeywords = proposal.trigger.keywords.map(normalise).filter(Boolean)
  const triggerSituations = Array.isArray(proposal.trigger.situations)
    ? proposal.trigger.situations.map(normalise).filter(Boolean).slice(0, MAX_TRIGGER_ITEMS)
    : []

  const record = {
    id: skillId(name, scope, workspaceKey),
    name,
    scope,
    ...(scope === 'workspace' ? { workspaceKey: String(workspaceKey ?? '') } : {}),
    trigger: { keywords: triggerKeywords, situations: triggerSituations },
    body: normalise(proposal.body),
    evidence: {
      source: proposal.evidence?.source ?? 'user',
      entryIds: Array.isArray(proposal.evidence?.entryIds) ? proposal.evidence.entryIds.slice(0, 20) : [],
      occurrences: Number(proposal.evidence?.occurrences ?? 1) || 1,
    },
    version: existing ? existing.version + 1 : 1,
    status: 'active',
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }

  // Archive BEFORE replacing so a failed write never loses the old version.
  if (existing) await store.archive(existing)
  const next = existing
    ? loaded.skills.map(s => (normalise(s.name) === name ? record : s))
    : [...loaded.skills, record]
  await store.save(scope, workspaceKey, next)

  return { ok: true, skill: record, action: existing ? 'update' : 'create' }
}

/** Mark deprecated (never delete): the audit trail and rollback both need it. */
export async function retireSkill(store, scope, workspaceKey, name, supersededBy) {
  const loaded = await store.load(scope, workspaceKey)
  const target = loaded.skills.find(s => normalise(s.name) === normalise(name))
  if (!target) return { ok: false, code: 'not-found', message: `no skill named "${name}"` }
  await store.archive(target)
  const next = loaded.skills.map(s => (s === target
    ? { ...s, status: 'deprecated', supersededBy: supersededBy ?? null, version: s.version + 1, updatedAt: Date.now() }
    : s))
  await store.save(scope, workspaceKey, next)
  return { ok: true, skill: next.find(s => s.id === target.id) }
}

/** Restore a specific archived version as the current one. */
export async function rollbackSkill(store, scope, workspaceKey, name, version) {
  const loaded = await store.load(scope, workspaceKey)
  const target = loaded.skills.find(s => normalise(s.name) === normalise(name))
  const id = target ? target.id : skillId(name, scope, workspaceKey)
  const archived = await store.history(id)
  const wanted = archived.find(s => Number(s.version) === Number(version))
  if (!wanted) return { ok: false, code: 'not-found', message: `no archived version ${version} for "${name}"` }
  if (target) await store.archive(target)
  const restored = { ...wanted, version: (target?.version ?? wanted.version) + 1, updatedAt: Date.now(), status: 'active', supersededBy: null }
  const next = target ? loaded.skills.map(s => (s === target ? restored : s)) : [...loaded.skills, restored]
  await store.save(scope, workspaceKey, next)
  return { ok: true, skill: restored }
}
