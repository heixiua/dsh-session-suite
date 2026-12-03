/**
 * Tags must be canonicalised at the SINGLE write point (MemoryEngine.remember),
 * so every caller — tool, api, pain, clustering, legacy — gets the same
 * vocabulary. This is the regression for 49 spellings growing out of 118
 * memories: normalizeTags existed, but only one path called it.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { MemoryEngine } from '../lib/memory-engine.js'
import { normalizeTags, normalizeTag } from '../lib/tags.js'

let n = 0
const checkAsync = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`) }
const check = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-tags-'))
const engine = new MemoryEngine({ root: tmp, config: {} })
const cwd = 'D:\\proj'

console.log('vocabulary')
check('aliases fold to one canonical label', () => {
  assert.equal(normalizeTag('DSH'), 'dsh')
  assert.equal(normalizeTag('踩坑'), '错误教训')
  assert.equal(normalizeTag('  ＤＳＨ '), normalizeTag('dsh'))
})
check('UI words are refused as tags', () => {
  assert.equal(normalizeTag('快照'), null)
  assert.equal(normalizeTag('全部标签'), null)
  assert.equal(normalizeTag('删除'), null)
})
check('a real new subject is still accepted', () => {
  assert.equal(normalizeTag('量子计算'), '量子计算')
})

console.log('\nwrite point')
await checkAsync('remember() normalises tags from ANY caller', async () => {
  const e = await engine.remember({
    cwd, scope: 'workspace', text: '测试标签归一化的第一条记录。',
    tags: ['踩坑', 'DSH', '快照', '教训', '全部标签'],
  })
  // 踩坑+教训 -> 错误教训; DSH -> dsh; 快照/全部标签 dropped
  assert.deepEqual(e.entry.tags.sort(), ['dsh', '错误教训'])
})

await checkAsync('two alias spellings of one tag do not create two tags', async () => {
  const a = await engine.remember({ cwd, scope: 'workspace', text: '别名 A 的独立事实。', tags: ['错误教训'] })
  const b = await engine.remember({ cwd, scope: 'workspace', text: '别名 B 的独立事实。', tags: ['踩坑'] })
  assert.deepEqual(a.entry.tags, ['错误教训'])
  assert.deepEqual(b.entry.tags, ['错误教训'])
})

await checkAsync('stored library contains no stopword tags', async () => {
  const all = await engine.list({ cwd })
  const bad = all.filter(e => (e.tags ?? []).some(t => normalizeTag(t) === null))
  assert.equal(bad.length, 0, `stopword tags still stored: ${JSON.stringify(bad.map(e => e.tags))}`)
})

await checkAsync('tag vocabulary does not grow with each write', async () => {
  const before = new Set((await engine.list({ cwd })).flatMap(e => e.tags ?? []))
  const variants = [['错误教训'], ['教训'], ['踩坑'], ['DSH'], ['dsh'], ['快照'], ['全部标签']]
  for (let i = 0; i < variants.length; i++) {
    await engine.remember({ cwd, scope: 'workspace', text: `标签收敛第 ${i} 条独立事实。`, tags: variants[i] })
  }
  const after = new Set((await engine.list({ cwd })).flatMap(e => e.tags ?? []))
  // no NEW tag spelling should appear beyond what was already present
  const added = [...after].filter(t => !before.has(t))
  assert.deepEqual(added, [], `new spellings appeared: ${JSON.stringify(added)}`)
})

await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
console.log(`\n${n} tag-governance checks passed`)
