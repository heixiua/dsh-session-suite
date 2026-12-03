/**
 * Deterministic skill evolution: a user correction becomes a gated skill, with
 * no model call and no timer. The critical case is IDEMPOTENCY — the same
 * correction seen on two different turns must update one rule, not create two.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SkillStore } from '../lib/skills.js'
import { correctionToProposal, extractSkills } from '../lib/skill-evolve.js'

let n = 0
const checkAsync = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-evolve-'))
const store = new SkillStore({ root: tmp })
const env = { scope: 'workspace', workspaceKey: 'evolve0000000000' }

const correction = '必须先 cordis_inspect 核对方法名与参数，再改 Host 状态，不要凭记忆写。'

await checkAsync('a user correction produces a valid proposal', async () => {
  const p = correctionToProposal(correction, env)
  assert.ok(p, 'correction was dropped')
  assert.ok(p.trigger.keywords.length >= 2, JSON.stringify(p.trigger))
  assert.ok(p.name.startsWith('规则：'))
  assert.match(p.id, /^skl_[0-9a-f]{16}$/)
})

await checkAsync('a bare complaint is dropped (no actionable rule)', async () => {
  // A tool error is not a user correction; it must not become a rule.
  assert.equal(correctionToProposal('edit error: old_string was not found', env), undefined)
})

await checkAsync('first correction stores one skill', async () => {
  const r = await extractSkills(store, [correction], env)
  assert.equal(r.stored, 1)
  const loaded = await store.load('workspace', env.workspaceKey)
  assert.equal(loaded.skills.length, 1)
})

await checkAsync('the SAME correction on another turn updates to v2, no twin', async () => {
  const r = await extractSkills(store, [correction], env)
  assert.equal(r.stored, 1)
  const loaded = await store.load('workspace', env.workspaceKey)
  assert.equal(loaded.skills.length, 1, 'a near-duplicate twin was created')
  assert.equal(loaded.skills[0].version, 2, 'should have updated, not duplicated')
})

await checkAsync('a different correction produces a separate skill', async () => {
  const r = await extractSkills(store, ['给 profile 装包后必须检查 allowBuilds 占位符。'], env)
  assert.equal(r.stored, 1)
  const loaded = await store.load('workspace', env.workspaceKey)
  assert.equal(loaded.skills.length, 2)
})

await checkAsync('an unfalsifiable correction is refused by the gates', async () => {
  const before = await store.load('workspace', env.workspaceKey)
  const r = await extractSkills(store, ['这个要注意一下，别出问题。'], env)
  const after = await store.load('workspace', env.workspaceKey)
  assert.equal(after.skills.length, before.skills.length)
  // Either the proposer drops it (skipped) or a gate rejects it — both are OK,
  // but it must never be stored.
  assert.ok(r.skipped > 0 || r.rejected.length > 0, 'an empty rule passed silently')
})

await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
console.log(`\n${n} deterministic evolution checks passed`)
