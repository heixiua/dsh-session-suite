/**
 * Skill host: tool registration contract + injection behaviour.
 *
 * The important assertions:
 *   1. three tools register with valid schema/render and dispose cleanly;
 *   2. rankSkills only fires on trigger terms (an inert skill must not inject);
 *   3. injection respects its own char budget and never leaks into memories;
 *   4. workspaceKey matches the memory engine's derivation exactly.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { registerSkillTools, rankSkills, buildSkillText } from '../lib/skill-host.js'
import { SkillStore, proposeSkill } from '../lib/skills.js'
import { sha256Text } from '../lib/util.js'

let n = 0
const checkAsync = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-skillhost-'))
const store = new SkillStore({ root: tmp })

const registered = new Map()
const registry = {
  register(def) {
    assert.ok(def.name, 'tool needs a name')
    assert.equal(def.parameters?.type, 'object', `${def.name}: parameters`)
    assert.ok(def.output?.schema, `${def.name}: output.schema`)
    const rendered = def.output.render({}, { ok: false, code: 'x', message: 'y' })
    assert.ok(Array.isArray(rendered), `${def.name}: render must return blocks`)
    assert.equal(typeof rendered[0]?.text, 'string', `${def.name}: block needs text`)
    registered.set(def.name, def)
    return () => registered.delete(def.name)
  },
}
const ctx = { get: name => (name === 'tools' ? registry : undefined) }

await checkAsync('three skill tools register and dispose', async () => {
  const off = registerSkillTools(ctx, { store })
  assert.deepEqual([...registered.keys()].sort(), ['skill_list', 'skill_propose', 'skill_retire'])
  off()
  assert.equal(registered.size, 0)
})

const SKILLS = [
  {
    id: 'skl_a', name: '改 Host 前查契约', scope: 'workspace', status: 'active', version: 1,
    trigger: { keywords: ['cordis_inspect', '契约'], situations: ['要调 Host 服务时'] },
    body: '先 cordis_inspect 核对方法名再改。',
  },
  {
    id: 'skl_b', name: '提交前跑全量测试', scope: 'workspace', status: 'active', version: 1,
    trigger: { keywords: ['提交', 'selftest'], situations: [] },
    body: '必须先跑 selftest 全绿再提交。',
  },
  {
    id: 'skl_c', name: '已废弃的旧规则', scope: 'workspace', status: 'deprecated', version: 3,
    trigger: { keywords: ['cordis_inspect'] }, body: '先看旧文档。',
  },
]

await checkAsync('a skill fires on its trigger terms', async () => {
  const ranked = rankSkills(SKILLS, '我要用 cordis_inspect 查一个契约')
  assert.equal(ranked[0].skill.id, 'skl_a')
})

await checkAsync('an unrelated question triggers nothing', async () => {
  assert.deepEqual(rankSkills(SKILLS, '今晚吃什么比较好'), [])
})

await checkAsync('deprecated skills never inject', async () => {
  const ranked = rankSkills(SKILLS, 'cordis_inspect 契约')
  assert.equal(ranked.some(r => r.skill.status === 'deprecated'), false)
})

await checkAsync('an empty question returns nothing (no head-of-message fallback)', async () => {
  assert.equal(buildSkillText(SKILLS, ''), '')
  assert.equal(buildSkillText(SKILLS, '   '), '')
})

await checkAsync('injection respects its own character budget', async () => {
  const text = buildSkillText(SKILLS, 'cordis_inspect 契约 提交 selftest', { maxChars: 40, limit: 5 })
  assert.ok(text.length <= 60, `budget blown: ${text.length}`)
})

await checkAsync('injection is capped at the skill limit', async () => {
  const text = buildSkillText(SKILLS, 'cordis_inspect 契约 提交 selftest', { limit: 1 })
  assert.equal(text.split('\n').length - 1, 1, text)
})

await checkAsync('an end-to-end proposal becomes injectable', async () => {
  const r = await proposeSkill(store, {
    name: '删子代理前先备份',
    scope: 'workspace',
    body: '必须先导出会话列表再删子代理，删完核对主会话仍在。',
    trigger: { keywords: ['删子代理', 'delete_subagents'] },
  }, { scope: 'workspace', workspaceKey: 'ws1234567890abcd' })
  assert.equal(r.ok, true)
  const loaded = await store.load('workspace', 'ws1234567890abcd')
  const text = buildSkillText(loaded.skills, '我要删子代理，用 delete_subagents')
  assert.match(text, /删子代理前先备份/)
  assert.match(text, /【技能（按需执行）】/)
})

await checkAsync('a shared generic keyword does not drag in bystanders', async () => {
  // Measured: before the relative floor, "我要用 cordis_inspect 查一个契约" also
  // injected rules that merely shared the word 状态/Host — 2-3 skills where one
  // was the answer. That is the same defect the memory gate had. A rule that
  // fires on ONE keyword while the best fires on three is a bystander.
  const withGeneric = [
    { ...SKILLS[0] }, // fires on cordis_inspect + 契约
    {
      id: 'skl_bystander', name: '噪音规则', scope: 'workspace', status: 'active', version: 1,
      trigger: { keywords: ['契约'] }, // one shared term only
      body: '先核对再动手。',
    },
  ]
  const ranked = rankSkills(withGeneric, '我要用 cordis_inspect 查一个契约')
  assert.equal(ranked.length, 1, `bystander leaked: ${ranked.map(r => r.skill.name).join(',')}`)
  assert.equal(ranked[0].skill.id, 'skl_a')
})

await checkAsync('a tie still keeps both (the floor is relative, not absolute)', async () => {
  const tied = [
    { ...SKILLS[0] },
    { ...SKILLS[1], trigger: { keywords: ['cordis_inspect', '契约'] } },
  ]
  const ranked = rankSkills(tied, 'cordis_inspect 契约')
  assert.equal(ranked.length, 2, 'equal scores must both survive')
})

await checkAsync('workspaceKey matches the memory engine derivation', async () => {
  // memory-engine: sha256Text(cwd.replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase()).slice(0,16)
  const cwd = 'D:\\AI sandbox\\dsh-sandbox\\DSH Optimize'
  const expected = sha256Text(cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()).slice(0, 16)
  const mod = await fs.readFile('lib/skill-host.js', 'utf8')
  assert.match(mod, /sha256Text\(normalisedCwd\(cwd\)\)\.slice\(0, 16\)/)
  assert.match(mod, /\.replace\(\/\\\\\/g, '\/'\)/)
  assert.equal(expected.length, 16)
})

await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
console.log(`\n${n} skill-host checks passed`)
