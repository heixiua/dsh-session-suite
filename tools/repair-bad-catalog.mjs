/**
 * Remove ONLY the illegal subagent/catalog events our 1.1.0 wrote.
 *
 * The local schema (dsh-subagent/lib/types/catalog.js) accepts version 0/1 with
 * mode one-shot|continuable|unknown, and version 2 with mode external. Our
 * 1.1.0 appended version:3 / mode:'removed' tombstones, which are REJECTED at
 * load time and make the whole session unopenable.
 *
 * IMPORTANT: leave `subagent/descriptor` version:3 events ALONE. Those are
 * written by DSH itself and are a different event type with a different schema.
 *
 * Rewrites the log in place with zstd recompression, keeping every other event
 * byte-identical. Makes a backup first. Dry run by default.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'

const apply = (await fs.access(path.resolve('.fix-apply')).then(() => true, () => false))
const root = path.join(os.homedir(), '.dsh', 'sessions')
const targets = [] // filled by scan

function scan(dir) {
  return fs.readdir(dir, { withFileTypes: true }).then(async entries => {
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { await scan(p); continue }
      if (!/^session\.v\d+\.jsonl(\.zstd)?$/.test(e.name)) continue
      const buf = await fs.readFile(p)
      let text
      try { text = (e.name.endsWith('.zstd') ? zlib.zstdDecompressSync(buf) : buf).toString('utf8') } catch { continue }
      const lines = text.split('\n')
      const bad = lines.filter(l => {
        if (!l.includes('"type":"subagent/catalog"')) return false
        return l.includes('"mode":"removed"') || l.includes('"version":3')
      })
      if (bad.length) targets.push({ file: p, lines, bad, name: e.name, compressed: e.name.endsWith('.zstd') })
    }
  }).catch(() => {})
}
await scan(root)

console.log(`mode: ${apply ? 'APPLY' : 'dry run'}`)
console.log(`logs containing OUR illegal catalog events: ${targets.length}`)
for (const t of targets) {
  console.log(`\n  ${t.file}`)
  console.log(`    total lines=${t.lines.length} illegal=${t.bad.length}`)
  console.log(`    sample: ${t.bad[0]?.slice(0, 180)}`)
  if (!apply) continue
  const backup = `${t.file}.bak-before-catalog-fix-${Date.now()}`
  await fs.copyFile(t.file, backup)
  const kept = t.lines.filter(l => l !== '' && !t.bad.includes(l))
  const out = kept.join('\n') + '\n'
  const next = apply && t.compressed ? zlib.zstdCompressSync(Buffer.from(out)) : Buffer.from(out)
  const tmp = `${t.file}.tmp-${process.pid}`
  await fs.writeFile(tmp, next)
  await fs.rename(tmp, t.file)
  console.log(`    backup: ${path.basename(backup)}`)
}
console.log(`\n${apply ? 'removed' : 'would remove'} ${targets.reduce((n, t) => n + t.bad.length, 0)} illegal catalog event(s)`)
