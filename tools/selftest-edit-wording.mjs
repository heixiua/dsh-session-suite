/**
 * The edit/rewind wording must describe what the code actually does.
 *
 * This bundle has shipped "the message says X but the code does Y" defects
 * before (a delete toast claiming a rewind, an edit dialog promising a branch
 * when it only appended to the current session). Now the two flows are distinct:
 * `resendTurn` appends in the same session (0.2.x fallback), while `editTurn`
 * branches before the edited user prompt. Both sides of the contract are pinned
 * here, together with the default conversation-only rewind guarantee.
 *
 * Usage: node tools/selftest-edit-wording.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync('client.js', 'utf8')
const service = fs.readFileSync('lib/service.js', 'utf8')
const checks = []

/** @param {string} key dictionary key @returns {string[]} every body text */
function bodiesFor(key) {
  const out = []
  const re = new RegExp(`'${key}':\\s*\\n?\\s*'((?:[^'\\\\]|\\\\.)*)'`, 'g')
  let match
  while ((match = re.exec(source)) !== null) out.push(match[1])
  return out
}

const editBodies = bodiesFor('message.editBody')
const legacyBodies = bodiesFor('message.editLegacyBody')
const convBodies = bodiesFor('message.rewindConversationBody')
const fileBodies = bodiesFor('message.rewindFilesBody')
for (const [key, bodies] of [
  ['message.editBody', editBodies],
  ['message.editLegacyBody', legacyBodies],
  ['message.rewindConversationBody', convBodies],
  ['message.rewindFilesBody', fileBodies],
]) {
  assert.equal(bodies.length, 2, `expected an en and a zh body for ${key}, found ${bodies.length}`)
}

// 1. Both resendTurn and editTurn cut the active surface IN PLACE in the same
//    session. Neither may fork or archive. The legacy wording must not promise
//    a branch.
const resendStart = service.indexOf('async resendTurn(')
const resendEnd = service.indexOf('\n  async ', resendStart + 10)
const resendBody = service.slice(resendStart, resendEnd === -1 ? undefined : resendEnd)
const editStart = service.indexOf('async editTurn(')
const editEnd = service.indexOf('\n  async ', editStart + 10)
const editBodyCode = service.slice(editStart, editEnd === -1 ? undefined : editEnd)
for (const [name, body] of [['resendTurn', resendBody], ['editTurn', editBodyCode]]) {
  assert.equal(/#applySurfaceRewind\(/.test(body), true, `${name} must cut via surfaceOp replace`)
  assert.equal(/controller\.(fork|create)\(/.test(body), false, `${name} must not fork/create a session`)
  assert.equal(/#promptInSession\(\s*sessionId/.test(body), true, `${name} must prompt the current session`)
  assert.equal(/archiveSession|#archive\(/.test(body), false, `${name} must not archive the source session`)
}
for (const text of [...legacyBodies, ...bodiesFor('message.resendDone')]) {
  for (const word of ['分支', 'branch']) {
    assert.equal(text.includes(word), false, `legacy resend must not promise a branch: ${text.slice(0, 60)}`)
  }
}
checks.push('resendTurn and editTurn cut in place in the same session and never promise a branch')

// 2. The primary edit wording must match editTurn: in-place cut, same session,
//    append-only log, files untouched, memory cleared after the turn.
for (const [pattern, language] of [[/只追加/, 'zh'], [/append-only/, 'en']]) {
  assert.equal(editBodies.some(body => pattern.test(body)), true, `${language} editBody must mention append-only`)
}
for (const [pattern, language] of [[/工作区文件不会有任何改动/, 'zh'], [/workspace files are (?:never|not) touched/i, 'en']]) {
  assert.equal(editBodies.some(body => pattern.test(body)), true, `${language} editBody must state the file guarantee`)
}
for (const [pattern, language] of [[/当前会话内.*原地截断/, 'zh'], [/cut this conversation in place/i, 'en']]) {
  assert.equal(editBodies.some(body => pattern.test(body)), true, `${language} editBody must describe the in-place cut`)
}
for (const [pattern, language] of [[/不会新建会话/, 'zh'], [/no new session/i, 'en']]) {
  assert.equal(editBodies.some(body => pattern.test(body)), true, `${language} editBody must state no new session is created`)
}
for (const [pattern, language] of [[/会话记忆会被清掉/, 'zh'], [/memory recorded after this turn is cleared/i, 'en']]) {
  assert.equal(editBodies.some(body => pattern.test(body)), true, `${language} editBody must mention memory being cleared`)
}
checks.push('both editBody translations describe the real in-place cut, append-only log, file guarantee, and memory')

// 3. The legacy wording still states the file guarantee and append-only log.
for (const bodies of [legacyBodies]) {
  for (const [pattern, language] of [[/只追加/, 'zh'], [/append-only/, 'en']]) {
    assert.equal(bodies.some(body => pattern.test(body)), true, `${language} legacy body must mention append-only`)
  }
  for (const [pattern, language] of [[/工作区文件不会有任何改动/, 'zh'], [/workspace files are not touched/, 'en']]) {
    assert.equal(bodies.some(body => pattern.test(body)), true, `${language} legacy body must state the file guarantee`)
  }
}
checks.push('legacy resend wording keeps its append-only and file guarantees')

// 4. Rewind wording separates the default (conversation only) from the explicit
//    file-restore option, so the default never silently promises file restore.
for (const [pattern, language] of [[/文件不动/, 'zh'], [/Workspace files are NOT touched/, 'en']]) {
  assert.equal(convBodies.some(body => pattern.test(body)), true, `${language} conversation rewind must state files are untouched`)
}
for (const [pattern, language] of [[/快照恢复.*文件/, 'zh'], [/restores workspace files/, 'en']]) {
  assert.equal(fileBodies.some(body => pattern.test(body)), true, `${language} file rewind must state files are restored`)
}
checks.push('default rewind promises no file changes; explicit file rewind says so')

console.log(checks.map((line, index) => `  ${index + 1}. ${line}`).join('\n'))
console.log(`\n${checks.length}/${checks.length} checks passed`)
