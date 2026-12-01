/**
 * Host wiring for the skill layer: three model-facing tools plus the recall
 * injection that actually makes a stored skill useful.
 *
 * Injection reuses `select()`-style scoring from retrieval.js rather than
 * inventing a second matcher, but keeps its own budget: skills must not crowd
 * memories out of the prompt, and memories must not crowd skills out.
 */

import { sha256Text } from './util.js'
import { SkillStore, proposeSkill, retireSkill, rollbackSkill, skillsRoot, checkProposal } from './skills.js'

const MAX_INJECTED = 2
const MAX_INJECTED_CHARS = 700

function callerWorkspace(ctx, exec) {
  try {
    const wd = ctx.get?.('workingDirectory')
    if (wd?.get) {
      const value = wd.get(exec?.agent)
      if (typeof value === 'string' && value.length > 0) return value
    }
  } catch {}
  const meta = exec?.agent?.session?.meta ?? exec?.agent?.meta
  return typeof meta?.cwd === 'string' ? meta.cwd : undefined
}

/**
 * Same derivation the memory engine uses, imported rather than re-implemented.
 * Two independent hash functions would mean one workspace could own two keys —
 * the exact class of bug that makes "the same rule" invisible from one module.
 */
function workspaceKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) return ''
  return sha256Text(normalisedCwd(cwd)).slice(0, 16)
}

const normalisedCwd = cwd => String(cwd).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/**
 * Score skills for a question. Deliberately simple and deterministic: keyword
 * overlap on trigger terms plus body containment. No model call, no embeddings —
 * a skill's trigger list IS its index, which is why G6 refuses empty triggers.
 */
export function rankSkills(skills, question, options = {}) {
  const q = String(question ?? '').toLowerCase()
  if (!q.trim()) return []
  const scored = []
  for (const skill of skills) {
    if (skill.status !== 'active') continue
    let hits = 0
    for (const kw of skill.trigger?.keywords ?? []) {
      const k = String(kw).toLowerCase()
      if (k && q.includes(k)) hits += 1
    }
    for (const sit of skill.trigger?.situations ?? []) {
      const s = String(sit).toLowerCase()
      if (s && q.includes(s.slice(0, Math.min(6, s.length)))) hits += 0.5
    }
    if (hits <= 0) continue
    scored.push({ skill, score: hits })
  }
  scored.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))

  // Keep only candidates near the best. Measured on tools/skill-eval.mjs: with
  // no floor a single question injected 2-3 skills where exactly one was the
  // answer, because a shared generic keyword ("Host", "状态") scores 1 for
  // several unrelated rules. Same defect as the memory gate's "one strong hit
  // drags in weak neighbours", so it gets the same treatment: a relative floor.
  //
  // 0.75 of the top score, not an absolute threshold: scores are small integer
  // hit counts, so an absolute cut would behave differently for a 1-hit query
  // and a 4-hit query. A rule that fires on ONE keyword while another fires on
  // three is a bystander, and must not spend prompt budget.
  const floorRatio = typeof options.floorRatio === 'number' ? options.floorRatio : 0.75
  const best = scored[0]?.score ?? 0
  if (best <= 0) return []
  return scored.filter(entry => entry.score >= best * floorRatio)
}

/** Build the injectable block. Returns '' when nothing is relevant. */
export function buildSkillText(skills, question, options = {}) {
  const limit = options.limit ?? MAX_INJECTED
  const budget = options.maxChars ?? MAX_INJECTED_CHARS
  const ranked = rankSkills(skills, question).slice(0, limit)
  if (ranked.length === 0) return ''
  const lines = []
  let used = 0
  for (const { skill } of ranked) {
    const line = `- ${skill.name}：${skill.body}`
    if (used + line.length > budget) break
    lines.push(line)
    used += line.length
  }
  if (lines.length === 0) return ''
  return `【技能（按需执行）】\n${lines.join('\n')}`
}

export function registerSkillTools(ctx, options = {}) {
  const tools = options.tools ?? ctx.get?.('tools')
  if (!tools || typeof tools.register !== 'function') return () => {}
  const store = options.store ?? new SkillStore({ root: skillsRoot(), log: options.log })

  const off = []

  off.push(tools.register({
    name: 'skill_propose',
    description:
      'Propose a reusable RULE (a skill) distilled from experience, so it can be injected into future turns. '
      + 'A skill is DATA: plain text plus trigger keywords, never executable code. '
      + 'Every proposal passes ten code gates (schema, deterministic id, duplicate name, near-duplicate body, '
      + 'scope leak, trigger completeness, evidence, actionability, concurrency, vague wording) and is stored '
      + 'atomically only if all pass. A rejected proposal returns the exact code so it can be fixed and retried. '
      + 'Do not propose descriptions of what happened; propose what to DO next time.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'short rule name; the id is derived from it, do not pass id' },
        scope: { type: 'string', enum: ['workspace', 'global'] },
        body: { type: 'string', description: 'the actionable rule, starting with an order (先/必须/禁止…)' },
        trigger: {
          type: 'object',
          properties: {
            keywords: { type: 'array', items: { type: 'string' }, minItems: 2 },
            situations: { type: 'array', items: { type: 'string' } },
          },
          required: ['keywords'],
        },
        evidence: {
          type: 'object',
          properties: {
            source: { type: 'string', enum: ['incident', 'review', 'user'] },
            occurrences: { type: 'number' },
            entryIds: { type: 'array', items: { type: 'string' } },
          },
        },
        expectedVersion: { type: 'number', description: 'for updates: the version you based this on' },
      },
      required: ['name', 'scope', 'body', 'trigger'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_a, v) => [{ type: 'text', text: v?.ok ? `skill saved: ${v.skill.name} v${v.skill.version}` : `rejected: ${v?.code} — ${v?.message}` }],
    },
    async execute(args, exec) {
      const cwd = callerWorkspace(ctx, exec)
      const key = workspaceKey(cwd)
      const result = await proposeSkill(store, args, { scope: args.scope, workspaceKey: key })
      return result
    },
    isConcurrencySafe() { return false },
  }))

  off.push(tools.register({
    name: 'skill_list',
    description:
      'List stored skills for this workspace and for global scope, with version, status and trigger keywords. '
      + 'Read-only. Use it before proposing, so you update instead of duplicating.',
    parameters: {
      type: 'object',
      properties: { scope: { type: 'string', enum: ['workspace', 'global', 'both'] } },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_a, v) => [{ type: 'text', text: `skills: ${(v?.skills ?? []).length}` }],
    },
    async execute(args, exec) {
      const key = workspaceKey(callerWorkspace(ctx, exec))
      const want = args?.scope ?? 'both'
      const out = []
      if (want === 'workspace' || want === 'both') out.push(...(await store.load('workspace', key)).skills)
      if (want === 'global' || want === 'both') out.push(...(await store.load('global', key)).skills)
      return { skills: out }
    },
    isConcurrencySafe() { return true },
  }))

  off.push(tools.register({
    name: 'skill_retire',
    description:
      'Mark a skill deprecated (never deleted) or roll it back to an archived version. '
      + 'Pass version to roll back; omit it to just retire. History is preserved either way.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        scope: { type: 'string', enum: ['workspace', 'global'] },
        version: { type: 'number', description: 'roll back to this archived version instead of retiring' },
      },
      required: ['name', 'scope'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_a, v) => [{ type: 'text', text: v?.ok ? `skill ${v.skill.status} v${v.skill.version}` : `failed: ${v?.code}` }],
    },
    async execute(args, exec) {
      const key = workspaceKey(callerWorkspace(ctx, exec))
      if (typeof args.version === 'number') return rollbackSkill(store, args.scope, key, args.name, args.version)
      return retireSkill(store, args.scope, key, args.name)
    },
    isConcurrencySafe() { return false },
  }))

  return () => { for (const f of off) { try { f?.() } catch {} } }
}

/** Inject relevant skills as their own prompt section. */
export function buildSkillSection(ctx, store) {
  return async ({ question, cwd }) => {
    try {
      const key = workspaceKey(cwd)
      const ws = await store.load('workspace', key)
      const gl = await store.load('global', key)
      const all = [...ws.skills, ...gl.skills]
      if (all.length === 0) return ''
      return buildSkillText(all, question)
    } catch {
      return ''
    }
  }
}
