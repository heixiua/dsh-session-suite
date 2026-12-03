/**
 * NOTE (2026-12-03 audit): the existing library's 49 tags are ALL accepted by
 * the current vocabulary and a dry run reports 0 changes. The real defect was
 * NEW writes bypassing normalizeTags, fixed at MemoryEngine.remember(). This
 * migration is kept only as a safety net / future escape hatch — do not run it
 * expecting a cleanup; verify with a dry run first.
 */
/**
 * One-shot tag migration: canonicalise EXISTING tags using the controlled
 * vocabulary, WITHOUT touching entry text or any other field.
 *
 * Dry run by default. Writes ONLY our own memory store (global + workspaces),
 * never Host state. Keeps a .bak of each file before rewriting.
 *
 * History note: direct data edits caused two incidents in this project. This
 * script therefore (a) dry-runs by default, (b) changes ONE field only, (c)
 * verifies entry count + text digests are byte-identical before/after, and
 * (d) keeps a backup next to each file.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { normalizeTag } from '../lib/tags.js'

const apply = await fs.access(path.resolve('.tagmig-apply')).then(() => true, () => false)
const root = path.join(os.homedir(), '.dsh', 'storages', 'dsh-session-suite', 'memory')
const files = [path.join(root, 'global.json')]
for (const f of await fs.readdir(path.join(root, 'workspaces'))) {
  if (f.endsWith('.json')) files.push(path.join(root, 'workspaces', f))
}

const digest = s => createHash('sha256').update(s).digest('hex').slice(0, 12)
let changedEntries = 0
let removedTags = 0
let foldedTags = 0

for (const file of files) {
  const raw = await fs.readFile(file, 'utf8')
  const doc = JSON.parse(raw)
  const beforeText = (doc.entries ?? []).map(e => digest(String(e.text ?? ''))).join('|')
  const beforeCount = (doc.entries ?? []).length
  for (const e of doc.entries ?? []) {
    const oldTags = Array.isArray(e.tags) ? e.tags : []
    const next = []
    const seen = new Set()
    for (const t of oldTags) {
      const canonical = normalizeTag(t)
      if (canonical === null) { removedTags += 1; continue }
      if (seen.has(canonical.toLowerCase())) { foldedTags += 1; continue }
      seen.add(canonical.toLowerCase())
      next.push(canonical)
      if (canonical !== t) foldedTags += 1
    }
    if (JSON.stringify(next) !== JSON.stringify(oldTags)) {
      e.tags = next
      changedEntries += 1
    }
  }
  const afterText = (doc.entries ?? []).map(e => digest(String(e.text ?? ''))).join('|')
  if (beforeText !== afterText || (doc.entries ?? []).length !== beforeCount) {
    throw new Error(`REFUSE: entry text/count changed in ${file}`)
  }
  console.log(`${path.basename(file)}: ${beforeCount} entries, would rewrite ${changedEntries} so far`)
  if (apply) {
    await fs.copyFile(file, `${file}.bak-tagmig-${Date.now()}`)
    await fs.writeFile(file, Buffer.from(JSON.stringify(doc, null, 2), 'utf8'))
  }
}

console.log(`\nmode: ${apply ? 'APPLY' : 'dry run'}`)
console.log(`entries with changed tags: ${changedEntries}`)
console.log(`tags folded to canonical:  ${foldedTags}`)
console.log(`stopword/invalid removed:  ${removedTags}`)
