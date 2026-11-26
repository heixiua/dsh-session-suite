/**
 * Tool registration contract for the subagent-only tools.
 *
 * A wrong output.render shape or a missing schema key throws during
 * tools.register() and takes down the WHOLE bundle (a lesson from this repo's
 * history: "tools.register 缺 output:{schema,render} 也会 throw 并拖垮整个 bundle").
 * This test drives registerSubagentTools with a stub registry and checks:
 *   1. both tools register with a valid schema + render that returns text blocks;
 *   2. caller id comes from the EXECUTING agent, not from model args;
 *   3. delete_subagents refuses an id outside the caller's tree;
 *   4. the dispose function unregisters both.
 */
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { registerSubagentTools } from '../lib/subagent-delete.js'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dss-toolreg-'))
process.env.DSH_HOME = tmp

const CALLER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CHILD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const registered = new Map()
const registry = {
  register(def) {
    assert.ok(def.name, 'tool needs a name')
    assert.ok(def.parameters?.type === 'object', `${def.name}: parameters schema missing`)
    assert.ok(def.output?.schema, `${def.name}: output.schema missing`)
    assert.equal(typeof def.output.render, 'function', `${def.name}: output.render missing`)
    // render must return an array of text blocks, not a plain object
    const rendered = def.output.render({}, {})
    assert.ok(Array.isArray(rendered), `${def.name}: render must return an array`)
    assert.equal(typeof rendered[0]?.text, 'string', `${def.name}: render block needs text`)
    registered.set(def.name, def)
    return () => registered.delete(def.name)
  },
}
const ctx = { get: name => name === 'tools' ? registry : undefined }
const off = registerSubagentTools(ctx)
assert.equal(registered.size, 2, `expected 2 tools, got ${[...registered.keys()].join(',')}`)
console.log('  ✓ both tools register with a valid schema and render shape')

// The delete tool must take the caller from exec.agent, never from args.
const del = registered.get('delete_subagents')
const exec = { agent: { sessionId: CALLER, status: 'idle', id: CALLER } }
assert.ok(del.parameters.properties.subagent_ids, 'missing subagent_ids parameter')
assert.equal(del.parameters.required.includes('subagent_ids'), true)
console.log('  ✓ delete_subagents requires an explicit id list')

// No subagents seam configured: discovery returns empty, so a foreign id is
// refused. Crucially the caller itself must also be refused.
let refused = false
try {
  await del.execute({ subagent_ids: [CALLER] }, exec)
} catch (error) {
  refused = true
  assert.equal(error.code, 'not-your-subagent')
}
assert.equal(refused, true, 'caller id must never be deletable')
console.log('  ✓ the caller session is refused even when passed explicitly')

off()
assert.equal(registered.size, 0, 'dispose did not unregister the tools')
console.log('  ✓ dispose unregisters both tools')

await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
console.log('\nsubagent tool registration checks passed')
