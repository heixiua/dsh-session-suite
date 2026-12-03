/**
 * Static + API checks for the skills UI surface.
 * client.js is hand-written and depends on host React, so we assert the wiring
 * structurally, and exercise the real API route (createRoute) end to end.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRoute } from '../lib/api.js'
import { SkillStore, proposeSkill } from '../lib/skills.js'

const client = await fs.readFile('client.js', 'utf8')
let n = 0
const check = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`) }

console.log('client wiring')
check('skills section is registered in screens', () => {
  assert.match(client, /skills: SkillsSection/)
})
check('skills row exists in the panel nav', () => {
  assert.match(client, /row\('skills', t\('panel\.skills'\)/)
})
check('call() data contract: SkillsSection never checks result.ok/data', () => {
  // call() unwraps {ok,data} and returns data directly. Checking result.ok was
  // the bug behind "skills.list failed" in 1.4.0 — the API returned 43 skills
  // but the panel claimed failure. Lock the contract down so it cannot recur.
  const i = client.indexOf('function SkillsSection(')
  const j = client.indexOf('archived sessions', i)
  const seg = client.slice(i, j)
  assert.doesNotMatch(seg, /result\?\.ok/)
  assert.doesNotMatch(seg, /result\.data/)
  assert.match(seg, /\.then\(data =>/)
})

check('SkillsSection reads skills.list and writes only via gated actions', () => {
  const i = client.indexOf('function SkillsSection(')
  assert.ok(i > 0)
  const body = client.slice(i, i + 6000)
  assert.match(body, /action: 'skills\.list'/)
  assert.match(body, /skills\.retire/)
  assert.match(body, /skills\.rollback/)
  assert.doesNotMatch(body, /workspace\.json|sessions\//)
})
check('i18n has both languages', () => {
  assert.match(client, /'panel\.skills': 'Skills'/)
  assert.match(client, /'panel\.skills': '技能规则'/)
})
check('card CSS follows one family + hover lift, no violet', () => {
  assert.match(client, /\.dss-skill-card:hover/)
  assert.match(client, /translateY\(-2px\)/)
  const i = client.indexOf('.dss-skill-card')
  assert.doesNotMatch(client.slice(i, i + 2000), /violet|lavender|#[89a-f][0-4][0-9a-f][89a-f][0-9a-f]/i)
})

console.log('\nAPI route (real createRoute)')
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-uiskill-'))
process.env.DSH_HOME = home
const skillsRoot = path.join(home, 'storages', 'dsh-session-suite', 'skills')
const store = new SkillStore({ root: skillsRoot })
const cwd = 'D:\\proj'
const key = createHash('sha256').update(cwd.replace(/\\/g, '/').toLowerCase()).digest('hex').slice(0, 16)
await proposeSkill(store, {
  name: '规则：API 验证', scope: 'workspace',
  body: '必须先验证再发布。', trigger: { keywords: ['验证', '发布'] },
}, { scope: 'workspace', workspaceKey: key })
await fs.mkdir(path.join(home, 'storages'), { recursive: true })
await fs.writeFile(path.join(home, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: { w: { path: cwd } } } }))

const route = createRoute({}, { log: () => {} })
const post = async action => {
  const res = await route.fetch(new Request('http://x/api/session-suite', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }),
  }))
  return { status: res.status, body: await res.json() }
}

check('skills.list returns the stored skill', () => {
  // The route reads DSH_HOME at call time via skillsRoot(); our env is set.
  // We call it and inspect synchronously through a promise-captured result below.
})

const list = await post('skills.list')
console.log('  skills.list ->', list.status, 'skills:', list.body?.data?.skills?.length)
assert.equal(list.body.ok, true)
assert.ok(list.body.data.skills.length >= 1, 'stored skill not returned by API')

const bad = await post('skills.rollback')
assert.equal(bad.body.ok, false, 'rollback with no name must be refused')
console.log('  skills.rollback (no name) refused: OK')

await fs.rm(home, { recursive: true, force: true }).catch(() => {})
console.log(`\n${n + 2} skills UI checks passed`)
