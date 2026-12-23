/**
 * Runtime contract for the user-message action row.
 *
 * This loads client.js in a small sandbox with a fake React / slot host, then
 * runs the real `apply(ctx)` registration path. It proves the buttons actually
 * land in `conversation.chat.user-actions` (after the official copy button),
 * that the assistant row keeps only delete, that the 0.2.x fallback works when
 * the user-actions slot is absent, and that running/streaming disables the
 * dangerous actions. Pure source regexes cannot catch a mis-wired slot id.
 *
 * Usage: node tools/selftest-user-actions.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const source = fs.readFileSync('client.js', 'utf8')
const checks = []

/** Minimal hook dispatcher, enough to render one component tree per call. */
function createReactHarness() {
  let hooks = []
  let cursor = 0
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const React = {
    createElement: h,
    Fragment: Symbol('Fragment'),
    useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      const value = hooks[index]
      return [value, next => { hooks[index] = typeof next === 'function' ? next(value) : next }]
    },
    useEffect(fn) {
      const index = cursor++
      hooks[index] = { fn }
      return undefined
    },
    useCallback(fn) { cursor += 1; return fn },
    useMemo(fn) { cursor += 1; return fn() },
    useRef(value) { cursor += 1; return { current: value } },
    useSyncExternalStore(_subscribe, get) { cursor += 1; return get() },
  }
  return {
    React,
    render(component, props) {
      cursor = 0
      return component(props)
    },
    reset() {
      hooks = []
      cursor = 0
    },
    effects() {
      return hooks.filter(item => item && typeof item.fn === 'function').map(item => item.fn)
    },
  }
}

/** Load the real client factory and return a harness for invoking apply(ctx). */
function loadClient({ fetchImpl }) {
  const harness = createReactHarness()
  let loaded = null
  const sandbox = {
    window: { __ModuleLoader__: { load: module => { loaded = module } } },
    document: {
      head: { appendChild() {} },
      createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
    },
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    Blob,
    fetch: fetchImpl,
    Date,
    Math,
    JSON,
    String,
    Number,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    Promise,
    Error,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(loaded?.factory, 'client.js must register a factory')
  return { harness, factory: loaded.factory, React: harness.React }
}

/** @param {any} node tree @param {string} tag element tag to collect @param {any} harness hook dispatcher */
function collect(node, tag, harness) {
  const out = []
  const walk = item => {
    if (item === null || item === undefined || typeof item !== 'object') return
    if (Array.isArray(item)) { item.forEach(walk); return }
    if (typeof item.type === 'function' && harness) {
      walk(harness.render(item.type, item.props))
      return
    }
    if (item.type === tag) out.push(item)
    for (const value of Object.values(item.props ?? {})) walk(value)
    walk(item.children)
  }
  walk(node)
  return out
}

/** Build a fake Cordis client context with a controllable slot table. */
function createContext({ React, declaredSlots, dictSink }) {
  const registrations = []
  const injections = []
  const disposed = new Set()
  const locale = {
    register: (_ns, dict) => { dictSink.en = dict.en; dictSink.zh = dict.zh },
    bind: () => (key, vars) => {
      const text = dictSink.en?.[key] ?? key
      return typeof vars === 'object' && vars
        ? text.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''))
        : text
    },
  }
  const slots = {
    spec: key => declaredSlots.has(key) ? { kind: 'list', scope: 'session' } : undefined,
    inject: (name, callback) => {
      injections.push({ name, callback })
      return () => {}
    },
    register: (options, component) => {
      const entry = { ...options, component, disposed: false }
      registrations.push(entry)
      return () => {
        entry.disposed = true
        disposed.add(options.id)
      }
    },
  }
  const ctx = {
    slots,
    locale,
    effect: fn => { fn(); return () => {} },
    get: () => undefined,
  }
  return { ctx, registrations, injections, disposed }
}

function findEntry(registrations, name, id) {
  return registrations.find(entry => entry.name === name && entry.id === id && !entry.disposed)
}

function textOf(node, harness) {
  if (node === null || node === undefined || typeof node !== 'object') return typeof node === 'string' ? node : ''
  if (Array.isArray(node)) return node.map(item => textOf(item, harness)).join('')
  if (typeof node.type === 'function' && harness) return textOf(harness.render(node.type, node.props), harness)
  return textOf(node.children, harness)
}

function buttonsOf(tree, harness) {
  const items = collect(tree, 'button', harness)
  if (items.some(item => !item?.props)) throw new Error('collect returned a non-element: ' + JSON.stringify(items))
  return items.map(button => ({
    label: button.props['aria-label'] ?? textOf(button.children),
    title: button.props.title,
    disabled: Boolean(button.props.disabled),
    className: button.props.className ?? '',
    onClick: button.props.onClick,
  }))
}

// ---------------------------------------------------------------- 0.3.0-rc.4
{
  const requests = []
  const { harness, factory, React } = loadClient({
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      const data = body.action === 'resendTurn.preview'
        ? { turn: 2, prompt: 'original question' }
        : body.action === 'rollback.preview'
          ? { checkpoint: { id: 'cp_1', label: 'after turn 1', turn: 1 }, paths: ['a.txt', 'b.txt'], pathCount: 2, pathsTruncated: false }
          : { childId: 'session-child', sent: true }
      return { ok: true, text: async () => JSON.stringify({ ok: true, data }) }
    },
  })
  const dictSink = {}
  const { ctx, registrations, injections } = createContext({
    React,
    declaredSlots: new Set([
      'conversation.chat.user-actions',
      'conversation.chat.assistant-actions',
      'conversation.input.dock',
      'sidebar.panellist',
      'main',
      'shell.overlay',
    ]),
    dictSink,
  })
  factory(requireReact).apply(ctx)
  function requireReact(name) { assert.equal(name, 'react'); return React }

  // Simulate the official chat registration pass: user-actions declared first,
  // then assistant-actions.
  for (const name of ['conversation.chat.user-actions', 'conversation.chat.assistant-actions', 'conversation.input.dock']) {
    for (const entry of injections.filter(item => item.name === name)) entry.callback()
  }

  const userEntries = registrations.filter(entry => entry.name === 'conversation.chat.user-actions' && !entry.disposed)
  const assistantEntries = registrations.filter(entry => entry.name === 'conversation.chat.assistant-actions' && !entry.disposed)
  assert.deepEqual(
    userEntries.map(entry => entry.id),
    ['session-suite-edit', 'session-suite-rewind-conversation', 'session-suite-rewind-files'],
    'edit and both rewinds must be registered on user-actions, in order',
  )
  assert.deepEqual(
    assistantEntries.map(entry => entry.id),
    ['session-suite-delete'],
    'assistant-actions must keep only delete — no duplicate edit/rewind',
  )
  assert.equal(
    registrations.some(entry => entry.name === 'conversation.chat.node'),
    false,
    'must never replace the shipped user bubble renderer',
  )
  checks.push('0.3.0-rc.4 registers edit + two rewinds on user-actions and only delete on assistant-actions')

  const t = ctx.locale.bind('session-suite')
  const baseProps = {
    sessionId: 'session-1',
    messageId: 'msg-user-1',
    t,
    useSessionStatus: selector => selector(new Map()),
    useInput: selector => selector({ phase: 'plain', draft: '' }),
    inputActions: { setDraft() {} },
  }
  const userButtons = userEntries.flatMap(entry => buttonsOf(harness.render(entry.component, baseProps), harness))
  assert.equal(userButtons.length, 3)
  for (const button of userButtons) {
    assert.ok(button.label && button.title, 'every user action needs aria-label and title')
    assert.match(button.className, /dss-msg-action/)
    assert.equal(button.disabled, false)
  }
  assert.deepEqual(userButtons.map(button => button.label), [
    dictSink.en['message.edit'],
    dictSink.en['message.rewindConversation'],
    dictSink.en['message.rewindFiles'],
  ])
  assert.equal(buttonsOf(harness.render(assistantEntries[0].component, baseProps), harness)[0].label, dictSink.en['message.delete'])
  checks.push('every action carries title, aria-label, and host-matching icon styling')

  // Running / streaming disables the dangerous actions with an explanation.
  const busyProps = {
    ...baseProps,
    useSessionStatus: selector => selector(new Map([['session-1', { running: true }]])),
    useInput: selector => selector({ phase: 'plain', draft: '' }),
  }
  const statusValue = busyProps.useSessionStatus(map => Boolean(map?.get(busyProps.sessionId)?.running))
  assert.equal(statusValue, true, 'fake status hook must report running')
  const busyButtons = userEntries.flatMap(entry => buttonsOf(harness.render(entry.component, busyProps), harness))
  assert.equal(busyButtons.every(button => button.disabled), true, JSON.stringify(busyButtons.map(b => [b.label, b.disabled])))
  assert.equal(busyButtons.every(button => button.title === dictSink.en['message.busyHint']), true, JSON.stringify(busyButtons.map(b => [b.label, b.title])))
  const streamingProps = { ...baseProps, useInput: selector => selector({ phase: 'sending', draft: '' }) }
  const streamingButtons = userEntries.flatMap(entry => buttonsOf(harness.render(entry.component, streamingProps), harness))
  assert.equal(
    streamingButtons.every(button => button.disabled),
    true,
    JSON.stringify(streamingButtons.map(b => [b.label, b.disabled])),
  )
  checks.push('running or streaming sessions disable actions and reveal the hint')

  // Clicking edit fills the composer (no dialog) and stages the edit confirm bar.
  let drafted = null
  const composerProps = { ...baseProps, inputActions: { setDraft: text => { drafted = text } } }
  await buttonsOf(harness.render(userEntries[0].component, composerProps), harness)[0].onClick()
  assert.equal(drafted, 'original question', 'edit must fill the composer directly')
  assert.equal(requests.some(req => req.action === 'resendTurn.preview'), true)
  await buttonsOf(harness.render(userEntries[1].component, composerProps), harness)[0].onClick()
  await buttonsOf(harness.render(userEntries[2].component, composerProps), harness)[0].onClick()
  const bannerEntry = findEntry(registrations, 'conversation.input.dock', 'session-suite-rewind-banner')
  assert.ok(bannerEntry, 'confirm bar must be registered')
  const bannerProps = { ...baseProps, session: { sessionId: 'session-1' }, openSession() {} }
  textOf(harness.render(bannerEntry.component, bannerProps), harness)
  for (const effect of harness.effects()) await effect()
  await new Promise(resolve => setTimeout(resolve, 0))
  const previewText = textOf(harness.render(bannerEntry.component, bannerProps), harness)
  assert.equal(requests.some(req => req.action === 'rollback.preview'), true, 'files rewind must fetch a read-only preview')
  assert.ok(previewText.includes('a.txt') && previewText.includes('after turn 1'), 'the files confirmation must name the snapshot and paths: ' + previewText)
  const bannerButtons = buttonsOf(harness.render(bannerEntry.component, bannerProps), harness)
  assert.equal(bannerButtons.at(-1)?.label, dictSink.en['message.rewindFilesConfirm'], 'files rewind requires explicit second confirmation')
  await bannerButtons.at(-1).onClick()
  const rollbackRequest = requests.findLast(req => req.action === 'rollback')
  assert.equal(rollbackRequest.restoreFiles, true, 'only the explicit files path passes restoreFiles: true')
  checks.push('edit fills the composer; files rewind previews snapshot/paths and sends restoreFiles only after confirmation')

  // The conversation-only action never passes restoreFiles: true.
  await buttonsOf(harness.render(userEntries[1].component, composerProps), harness)[0].onClick()
  const conversationTree = harness.render(bannerEntry.component, bannerProps)
  assert.equal(buttonsOf(conversationTree, harness).at(-1).label, dictSink.en['message.rewindConversationConfirm'])
  await buttonsOf(conversationTree, harness).at(-1).onClick()
  const conversationRollback = requests.findLast(req => req.action === 'rollback')
  assert.equal(conversationRollback.restoreFiles, false, 'default rewind must not touch files')
  checks.push('default rewind is conversation-only and requires no file confirmation')

  // Confirming an edit sends `editTurn` with the live composer draft.
  await buttonsOf(harness.render(userEntries[0].component, composerProps), harness)[0].onClick()
  const editBannerProps = {
    ...bannerProps,
    useInput: selector => selector({ phase: 'plain', draft: 'edited question' }),
  }
  const editBannerButtons = buttonsOf(harness.render(bannerEntry.component, editBannerProps), harness)
  assert.equal(editBannerButtons.at(-1)?.label, dictSink.en['message.editConfirm'])
  await editBannerButtons.at(-1).onClick()
  const editRequest = requests.findLast(req => req.action === 'editTurn')
  assert.equal(editRequest.text, 'edited question', 'edit must send the live composer text')
  assert.equal(editRequest.messageId, 'msg-user-1')
  checks.push('edit confirmation sends editTurn with the live composer draft')
}

// -------------------------------------------------------------------- 0.2.x
{
  const { harness, factory, React } = loadClient({ fetchImpl: async () => ({ ok: true, text: async () => '{"ok":true,"data":{}}' }) })
  const dictSink = {}
  const { ctx, registrations, injections } = createContext({
    React,
    declaredSlots: new Set(['conversation.chat.assistant-actions', 'conversation.input.dock']),
    dictSink,
  })
  factory(requireReact).apply(ctx)
  function requireReact(name) { assert.equal(name, 'react'); return React }
  for (const entry of injections.filter(item => item.name === 'conversation.chat.assistant-actions')) entry.callback()
  const entries = registrations.filter(entry => entry.name === 'conversation.chat.assistant-actions' && !entry.disposed)
  assert.deepEqual(entries.map(entry => entry.id), ['session-suite-actions-legacy'])
  const t = ctx.locale.bind('session-suite')
  const buttons = buttonsOf(harness.render(entries[0].component, {
    sessionId: 'session-1', messageId: 'msg-assistant-1', t,
    useSessionStatus: selector => selector(new Map()), useInput: selector => selector({ phase: 'plain', draft: '' }),
  }), harness)
  assert.equal(buttons.length, 4, '0.2.x fallback keeps all four actions on assistant-actions')
  assert.equal(buttons[0].label, dictSink.en['message.edit'])
  assert.equal(buttons[3].label, dictSink.en['message.delete'])
  checks.push('0.2.x falls back to assistant-actions when user-actions is undeclared')
}

console.log(checks.map((line, index) => `  ${index + 1}. ${line}`).join('\n'))
console.log(`\n${checks.length}/${checks.length} checks passed`)
