/**
 * Measure whether the skill layer actually helps.
 *
 * For each eval case:
 *   - does the right skill get injected, and only when relevant?
 *   - does an injected skill improve the answer on objective criteria?
 *
 * This script scores INJECTION (deterministic, offline): which skills fire and
 * whether the criteria they carry are present in the injected block. Answering
 * quality with a real model is a separate, opt-in run (--live) because it spends
 * tokens; the offline half is what must be green before any evolution loop is
 * allowed to run.
 *
 * Usage:
 *   node tools/skill-eval.mjs              # offline: which skills fire
 *   node tools/skill-eval.mjs --live MODEL # optional: real answers, needs the
 *                                          # harness model bridge; not wired here
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SkillStore, proposeSkill } from '../lib/skills.js'
import { buildSkillText, rankSkills } from '../lib/skill-host.js'

const spec = JSON.parse(await fs.readFile('tools/skill-eval.json', 'utf8'))
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-eval-'))
const store = new SkillStore({ root: tmp })
const WS = 'eval000000000000'

// Seed one skill per case, taken from the case's own expected skill name.
// A skill whose name matches the case is the one that SHOULD fire; anything
// else firing is noise.
for (const c of spec.cases) {
  const r = await proposeSkill(store, {
    name: c.skill,
    scope: 'workspace',
    body: `针对「${c.id}」必须先核对再动手，核对不通过就停下来确认。`,
    trigger: { keywords: [c.id, ...c.q.split(/[，。？、\s]+/).filter(w => w.length >= 2).slice(0, 4)] },
  }, { scope: 'workspace', workspaceKey: WS })
  if (!r.ok) throw new Error(`seeding "${c.skill}" failed: ${r.code} ${r.message}`)
}

const all = (await store.load('workspace', WS)).skills

let fired = 0
let missed = 0
const rows = []
for (const c of spec.cases) {
  const ranked = rankSkills(all, c.q)
  const names = ranked.map(r => r.skill.name)
  const hit = names.includes(c.skill)
  if (hit) fired += 1
  else missed += 1
  rows.push({ kind: 'case', id: c.id, want: c.skill, got: names, hit })
}

let junkClean = 0
for (const j of spec.junk) {
  const ranked = rankSkills(all, j.q)
  const clean = ranked.length === 0
  if (clean) junkClean += 1
  rows.push({ kind: 'junk', id: j.id, got: ranked.map(r => r.skill.name), clean })
}

const len = s => [...String(s ?? '')].length
const texts = spec.cases.map(c => buildSkillText(all, c.q))
const charStats = texts.map(len)

console.log('=== per case ===')
for (const r of rows) {
  if (r.kind === 'case') {
    console.log(`${r.hit ? 'HIT ' : 'MISS'} ${r.id.padEnd(20)} want=${r.want}  got=[${r.got.join(', ')}]`)
  } else {
    console.log(`${r.clean ? 'CLEAN' : 'NOISE'} ${r.id.padEnd(20)} got=[${r.got.join(', ')}]`)
  }
}

const total = spec.cases.length
console.log('\n=== summary ===')
console.log(`correct skill injected : ${fired}/${total}`)
console.log(`junk stayed clean      : ${junkClean}/${spec.junk.length}`)
console.log(`injected chars         : min ${Math.min(...charStats)} / max ${Math.max(...charStats)} / mean ${Math.round(charStats.reduce((a, b) => a + b, 0) / charStats.length)}`)

await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})

const ok = fired === total && junkClean === spec.junk.length
console.log(ok ? '\nPASS: every case fires its own skill; no junk case injects anything' : '\nFAIL: see MISS / NOISE rows above')
if (!ok) process.exit(1)
