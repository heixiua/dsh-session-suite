/**
 * One-shot backfill: turn existing rule-shaped memories into skills.
 *
 * Why: 1.2.0's skill store was empty because nothing seeded it. The library
 * already holds 68 actionable rules; leaving them as plain memories means the
 * skill layer looks broken for weeks. This is NOT a model call and NOT a new
 * capability — it reuses correctionToProposal() + proposeSkill() so every row
 * still clears the same ten gates.
 *
 * Dry run by default; create `.backfill-apply` to write. Global scope only:
 * workspace rules are workspace-specific and must be proposed per workspace.
 *
 * IMPORTANT: this writes ONLY our own skill store. It never touches Host state
 * (workspace.json, sessions/), the lesson that cost us a conversation.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { SkillStore, proposeSkill } from '../lib/skills.js'
import { correctionToProposal } from '../lib/skill-evolve.js'

const apply = await fs.access(path.resolve('.backfill-apply')).then(() => true, () => false)
const home = path.join(os.homedir(), '.dsh')
const memRoot = path.join(home, 'storages', 'dsh-session-suite', 'memory')
const store = new SkillStore({ root: path.join(home, 'storages', 'dsh-session-suite', 'skills') })
const env = { scope: 'global', workspaceKey: '' }

const all = []
const add = j => { for (const e of (j?.entries ?? [])) all.push(e) }
add(JSON.parse(await fs.readFile(path.join(memRoot, 'global.json'), 'utf8')))
for (const f of await fs.readdir(path.join(memRoot, 'workspaces'))) {
  if (f.endsWith('.json')) add(JSON.parse(await fs.readFile(path.join(memRoot, 'workspaces', f), 'utf8')))
}

const stats = { total: all.length, proposed: 0, stored: 0, skipped: 0, rejected: {}, storedNames: [] }
const ACTION = /(先|必须|禁止|不要|一律|应当|需要|之前|之后)/
for (const e of all) {
  if (e.tier !== 'base') { stats.skipped += 1; continue }
  const text = String(e.text ?? '').replace(/\s+/g, ' ').trim()
  if (!ACTION.test(text)) { stats.skipped += 1; continue }
  const proposal = correctionToProposal(text, { ...env, topic: e.topic })
  if (!proposal) { stats.skipped += 1; continue }
  stats.proposed += 1
  if (!apply) { stats.stored += 1; stats.storedNames.push(proposal.name); continue }
  const r = await proposeSkill(store, proposal, env)
  if (r.ok) { stats.stored += 1; stats.storedNames.push(proposal.name) }
  else stats.rejected[r.code] = (stats.rejected[r.code] ?? 0) + 1
}

console.log(`mode: ${apply ? 'APPLY' : 'dry run'}`)
console.log(`memories: ${stats.total}`)
console.log(`proposed: ${stats.proposed}  skipped: ${stats.skipped}`)
console.log(`would store / stored: ${stats.stored}`)
console.log('rejected by gate:', JSON.stringify(stats.rejected))
console.log('\nfirst 12 names:')
for (const name of stats.storedNames.slice(0, 12)) console.log('  -', name)
if (stats.storedNames.length > 12) console.log(`  ... and ${stats.storedNames.length - 12} more`)
