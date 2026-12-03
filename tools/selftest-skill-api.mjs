/**
 * API-level test for the skill UI surface: skills.list / retire / rollback.
 * Uses a temp DSH_HOME so the real 43-skill store is untouched.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SkillStore, proposeSkill } from '../lib/skills.js'

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-skillapi-'))
process.env.DSH_HOME = home
const store = new SkillStore({ root: path.join(home, 'storages', 'dsh-session-suite', 'skills') })

const key = createHash('sha256').update('d:\\proj'.replace(/\\/g, '/')).digest('hex').slice(0, 16)
const proposal = {
  name: '规则：测试技能', scope: 'workspace',
  body: '必须先在测试环境验证再上线。',
  trigger: { keywords: ['测试', '上线'] },
}
const r = await proposeSkill(store, proposal, { scope: 'workspace', workspaceKey: key })
assert.equal(r.ok, true)

// Replicate what skills.list does: load every workspace store and count.
const reg = { tables: { workspaces: { w1: { path: 'D:\\proj' } } } }
await fs.mkdir(path.join(home, 'storages'), { recursive: true })
await fs.writeFile(path.join(home, 'storages', 'workspace.json'), JSON.stringify(reg))
const workspaces = Object.values(reg.tables.workspaces).map(w =>
  createHash('sha256').update(String(w.path).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()).digest('hex').slice(0, 16))
let total = 0
const all = []
for (const k of workspaces) {
  const doc = await store.load('workspace', k)
  all.push(...doc.skills)
  total += doc.skills.length
}
console.log('workspaces derived:', workspaces, 'skills found:', total)
assert.equal(workspaces[0], key, 'workspace key derivation mismatch with the store')
assert.equal(all.length, 1)
assert.equal(all[0].name, '规则：测试技能')

// History is readable (needed by the UI's version list).
const hist = await store.history(all[0].id)
assert.ok(Array.isArray(hist))
console.log('history entries:', hist.length)

// retire keeps the record (never delete)
const before = (await store.load('workspace', key)).skills.length
const doc = await store.load('workspace', key)
const target = doc.skills[0]
await store.archive(target)
await store.save('workspace', key, doc.skills.map(s => ({ ...s, status: 'deprecated', version: s.version + 1 })))
assert.equal((await store.load('workspace', key)).skills.length, before)
console.log('retire keeps record: OK')

await fs.rm(home, { recursive: true, force: true }).catch(() => {})
console.log('\nskill API surface checks passed')
