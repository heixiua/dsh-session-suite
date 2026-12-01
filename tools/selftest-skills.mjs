/**
 * Skill layer: schema, ten gates, atomic storage, versioning, rollback.
 *
 * Every gate gets BOTH a failing case (proving it actually blocks) and, where it
 * matters, a passing case. A gate that was never seen to reject something is not
 * a gate — it is a comment.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  SkillStore, checkProposal, proposeSkill, retireSkill, rollbackSkill,
  skillId, similarity, detectScopeLeak, scopeKeyOf,
  MAX_BODY, NEAR_DUPLICATE_RATIO,
} from '../lib/skills.js'

let n = 0
const check = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`) }
const checkAsync = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-skills-'))
const store = new SkillStore({ root: tmp })
const WS = 'abc123def456ghi7'
const env = { scope: 'workspace', workspaceKey: WS }

/** Gate harness: every call gets the same scope context the id is built from. */
const gate = (proposal, existing = []) => checkProposal(proposal, { existing, scope: 'workspace', workspaceKey: WS })

const valid = {
  name: '改 Host 状态前先查契约',
  scope: 'workspace',
  trigger: { keywords: ['契约', 'cordis_inspect', 'Host'], situations: ['要调用未见过的 Host 服务时'] },
  body: '先 cordis_inspect 核对方法名与参数，再改 Host 状态。核对不通过就停下来问。',
  evidence: { source: 'incident', occurrences: 3 },
}

console.log('schema & ids')
check('id is derived from name+scope, deterministically', () => {
  const a = skillId(valid.name, 'workspace', WS)
  const b = skillId(valid.name, 'workspace', WS)
  assert.equal(a, b)
  assert.match(a, /^skl_[0-9a-f]{16}$/)
})
check('same name in another workspace gets a different id', () => {
  assert.notEqual(skillId(valid.name, 'workspace', WS), skillId(valid.name, 'workspace', 'other00000000000'))
})
check('global scope ignores workspaceKey', () => {
  assert.equal(skillId(valid.name, 'global', WS), skillId(valid.name, 'global', undefined))
  assert.equal(scopeKeyOf('global', WS), 'global')
})
check('similarity is 1 for identical text, 0 for disjoint', () => {
  assert.equal(similarity('先查契约再改', '先查契约再改'), 1)
  assert.ok(similarity('先查契约再改', '完全不同的内容') < 0.2)
})

console.log('\nG1 schema')
check('G1 rejects a missing body', () => {
  assert.equal(gate({ ...valid, body: '' }, []).code, 'invalid-schema')
})
check('G1 rejects an oversized body', () => {
  const r = gate({ ...valid, body: '先'.repeat(MAX_BODY + 1) }, [])
  assert.equal(r.code, 'invalid-schema')
  assert.match(r.message, /exceeds/)
})
check('G1 rejects an unknown scope', () => {
  assert.equal(gate({ ...valid, scope: 'everywhere' }, []).code, 'invalid-schema')
})

console.log('\nG2 idempotent id')
check('G2 rejects a model-supplied id that disagrees', () => {
  assert.equal(gate({ ...valid, id: 'skl_deadbeefdeadbeef' }, []).code, 'id-mismatch')
})
check('G2 accepts the correct id', () => {
  assert.equal(gate({ ...valid, id: skillId(valid.name, 'workspace', WS) }, []), undefined)
})

console.log('\nG3 duplicate name')
check('G3 refuses create when the name is taken', () => {
  const existing = [{ ...valid, id: 'skl_x', version: 1 }]
  assert.equal(checkProposal({ ...valid, intent: 'create' }, { existing }).code, 'duplicate-name')
})

console.log('\nG4 near-duplicate')
check('G4 rejects a second name for the same rule', () => {
  const existing = [{ ...valid, id: 'skl_x', version: 1, name: '别的名字' }]
  const r = checkProposal(valid, { existing })
  assert.equal(r.code, 'near-duplicate')
  assert.match(r.message, /similar/)
})
check('G4 allows a genuinely different rule', () => {
  const existing = [{ ...valid, id: 'skl_x', version: 1, name: '别的名字', body: '先跑全量测试再提交，禁止跳过失败用例。' }]
  assert.equal(checkProposal(valid, { existing }), undefined)
})

console.log('\nG5 scope leak')
check('G5 rejects global scope for a body with a local path', () => {
  const r = gate({ ...valid, scope: 'global', body: '先看 D:\\AI sandbox\\x 下的配置再改，禁止跳步。' }, [])
  assert.equal(r.code, 'scope-leak')
  assert.match(r.message, /local path/)
})
check('G5 rejects global scope for a body with a credential', () => {
  const r = gate({ ...valid, scope: 'global', body: '先读 token: abc123 再发请求。' }, [])
  assert.equal(r.code, 'scope-leak')
})
check('G5 allows the same body at workspace scope', () => {
  assert.equal(gate({ ...valid, body: '先看 D:\\AI sandbox\\x 再改，禁止跳步。' }, []), undefined)
})
check('detectScopeLeak names what it found', () => {
  assert.match(detectScopeLeak('访问 http://127.0.0.1:8770/api'), /local endpoint/)
})

console.log('\nG6 trigger')
check('G6 rejects a skill with no usable trigger', () => {
  assert.equal(checkProposal({ ...valid, trigger: { keywords: ['只有一个'] } }, { existing: [] }).code, 'no-trigger')
})
check('G6 rejects an empty trigger object', () => {
  assert.equal(checkProposal({ ...valid, trigger: {} }, { existing: [] }).code, 'no-trigger')
})

console.log('\nG7 evidence')
check('G7 rejects review-sourced rules with only one occurrence', () => {
  const r = checkProposal({ ...valid, evidence: { source: 'review', occurrences: 1 } }, { existing: [] })
  assert.equal(r.code, 'insufficient-evidence')
})
check('G7 accepts review-sourced rules that recurred', () => {
  assert.equal(checkProposal({ ...valid, evidence: { source: 'review', occurrences: 2 } }, { existing: [] }), undefined)
})
check('G7 rejects an unknown evidence source', () => {
  assert.equal(checkProposal({ ...valid, evidence: { source: 'guess' } }, { existing: [] }).code, 'invalid-schema')
})

console.log('\nG8 actionable')
check('G8 rejects a purely descriptive body', () => {
  const r = gate({ ...valid, body: '这个方法有时候会失败。' }, [])
  assert.equal(r.code, 'not-actionable')
})
check('G8 accepts a body with an ordering word', () => {
  assert.equal(gate({ ...valid, body: '先备份再改。' }, []), undefined)
})

console.log('\nG9 optimistic concurrency')
check('G9 rejects a stale expectedVersion', () => {
  const existing = [{ ...valid, id: 'skl_x', version: 3 }]
  const r = checkProposal({ ...valid, expectedVersion: 1 }, { existing })
  assert.equal(r.code, 'stale-version')
})
check('G9 accepts a matching expectedVersion', () => {
  const existing = [{ ...valid, id: 'skl_x', version: 3 }]
  assert.equal(checkProposal({ ...valid, expectedVersion: 3 }, { existing }), undefined)
})

console.log('\nG10 vague wording')
check('G10 rejects unfalsifiable phrasing', () => {
  const r = gate({ ...valid, body: '先凭记忆改，应该没问题。' }, [])
  assert.equal(r.code, 'vague-wording')
})
check('G10 accepts concrete phrasing', () => {
  assert.equal(gate({ ...valid, body: '必须先跑 typecheck 再提交。' }, []), undefined)
})

console.log('\nstorage & versioning')
await checkAsync('a valid proposal is created at version 1', async () => {
  const r = await proposeSkill(store, valid, env)
  assert.equal(r.ok, true)
  assert.equal(r.action, 'create')
  assert.equal(r.skill.version, 1)
  assert.equal(r.skill.status, 'active')
})
await checkAsync('re-proposing the same name updates to version 2 and archives v1', async () => {
  const r = await proposeSkill(store, { ...valid, body: '必须先 cordis_inspect 核对方法名与参数再改 Host 状态，核对不通过就停下来问。' }, env)
  assert.equal(r.ok, true)
  assert.equal(r.action, 'update')
  assert.equal(r.skill.version, 2)
  const hist = await store.history(r.skill.id)
  assert.equal(hist.length, 1, 'the superseded v1 must be archived')
  assert.equal(hist[0].version, 1)
})
await checkAsync('rollback restores an archived version as a new version', async () => {
  const r = await rollbackSkill(store, 'workspace', WS, valid.name, 1)
  assert.equal(r.ok, true)
  assert.equal(r.skill.body, valid.body, 'body must match the archived v1')
  assert.equal(r.skill.version, 3, 'rollback writes forward, never rewrites history')
})
await checkAsync('retire marks deprecated instead of deleting', async () => {
  const r = await retireSkill(store, 'workspace', WS, valid.name)
  assert.equal(r.ok, true)
  assert.equal(r.skill.status, 'deprecated')
  const loaded = await store.load('workspace', WS)
  assert.equal(loaded.skills.length, 1, 'the record must still exist')
})
await checkAsync('a rejected proposal leaves the store untouched', async () => {
  const before = JSON.stringify(await store.load('workspace', WS))
  const r = await proposeSkill(store, { ...valid, name: '坏技能', body: '随便看看' }, env)
  assert.equal(r.ok, false)
  assert.equal(JSON.stringify(await store.load('workspace', WS)), before)
})
await checkAsync('global and workspace scopes are separate files', async () => {
  await proposeSkill(store, { ...valid, name: '全局规则', scope: 'global' }, { scope: 'global', workspaceKey: WS })
  const files = (await fs.readdir(tmp)).filter(f => f.endsWith('.json')).sort()
  assert.equal(files.includes('global.json'), true, files.join(','))
  assert.equal(files.some(f => f.startsWith('ws-')), true, files.join(','))
})

await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
console.log(`\n${n} skill-layer checks passed`)
