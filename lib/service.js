/**
 * The suite's operations, implemented once for both callers (the plugin UI over
 * HTTP and the agent tools that call the same methods).
 *
 * Rollback is the interesting one. DSH's session log is append-only, so
 * "return to this message" cannot delete events: it forks the exact event
 * prefix into a fresh session, trims the memory ledger to the same sequence,
 * and retires the old session. Workspace files are left alone by default;
 * restoring them is an explicit second option. Every step is recorded in an
 * undo bundle first, so one click can put the conversation and memory back (and
 * the files too, when a file restore was performed).
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildOutline, curateEvents, exportFileName, renderBlockDoc, renderHtmlFromDoc, renderJson, renderMarkdown, renderText, selectEvents } from './share.js'
import { hiddenSessions, purgeRegistryGhosts, purgeRegistryId, registrySessionIds, snapshotIndex, sweepArchived, sweepGhostCaches, sweepHidden } from './cleanup.js'
import {
  asString,
  ensureDir,
  formatBytes,
  foldActiveSurface,
  isSurfaceShadow,
  isUserPromptEvent,
  readJson,
  shortId,
  visibleEvents,
  wrapSessionDeriveMessages,
  writeJson,
} from './util.js'

const UNDO_TTL_MS = 10 * 60 * 1000

export class SessionSuiteService {
  /**
   * @param {object} options service options
   * @param {any} options.ctx Cordis context of the plugin
   * @param {string} options.root suite data directory
   * @param {any} options.store checkpoint store
   * @param {any} options.memory memory ledger
   * @param {(message: string, error?: unknown) => void} options.log logger
   * @param {any} [options.config] plugin config
   */
  constructor({ ctx, root, store, memory, log, config }) {
    this.ctx = ctx
    this.root = root
    this.store = store
    this.memory = memory
    this.log = log
    this.config = config ?? {}
    this.dshHome = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
    this.undoDir = path.join(root, 'undo')
  }

  /** @param {string} name Host service name */
  #service(name) {
    return this.ctx.get(name)
  }

  #require(name) {
    const service = this.ctx.get(name)
    if (!service) throw new Error(`the ${name} service is not mounted in this profile`)
    return service
  }

  /**
   * Read one session's header and events.
   *
   * The controller's shape changed between Host builds. Older builds exposed
   * `inspect(sessionId)` returning `{ meta, events }`; the current one exposes
   * `events({ address, ... }, signal)` returning a page of `{ records: [{ type, event }] }`.
   * Calling the old name on the new build throws `controller.inspect is not a function`,
   * which surfaced as share and segment-delete both failing with that raw error in the
   * dialog — the feature looked broken rather than the Host having moved on.
   *
   * Both shapes are attempted, newest first, so this works on either build without
   * pinning to one. The normalised result is the same either way, so every caller
   * above this line stays unchanged.
   *
   * @param {string} sessionId session
   * @returns {Promise<{ meta: any, events: any[], title?: string, cwd?: string }>} inspection
   */
  async inspect(sessionId) {
    const controller = this.#require('sessionController')

    // Current build: a paged read keyed by a session address.
    if (typeof controller.events === 'function') {
      // The Remote signature is `events(request, signal)` and the implementation calls
      // `signal.throwIfAborted()` before reading — so a missing signal throws
      // "Cannot read properties of undefined (reading 'throwIfAborted')" rather than
      // defaulting to "no cancellation". Pass a real AbortSignal.
      //
      // A single call returns ONE PAGE. Read the Host implementation
      // (dsh-api-session-controller/lib/index.js) to get this exactly right:
      //
      //   resolveHistoryRequest: maxMessages defaults to 50.
      //   history():  cursor = throughSeq ?? observation.cursor   // the LOG END, not a page edge
      //   paginate(): end = min(throughSeq + 1, beforeSeq ?? throughSeq + 1)
      //               scans backward, stops once maxMessages messages are collected,
      //               cut = the seq of this page's FIRST message,
      //               returns { events: slice(cut, end), hasMore: cut > 0 }
      //
      // The trap: `page.cursor` is the log end, NOT the page boundary. Stepping
      // `beforeSeq = cursor - 1` therefore asks for almost the same window again — which
      // is why a 145-turn session showed 9 turns. The correct next cursor is the seq of
      // the page's FIRST event: everything at or above it has been read.
      const signal = new AbortController().signal
      const collected = []
      const maxMessages = 200
      let beforeSeq
      let guard = 0
      while (guard < 400) {
        guard += 1
        const request = { address: { kind: 'session', sessionId }, maxMessages }
        if (typeof beforeSeq === 'number') request.beforeSeq = beforeSeq
        const page = await controller.events(request, signal)
        const records = Array.isArray(page?.records) ? page.records : []
        const events = records
          .map(record => (record?.type === 'event' ? record.event : record?.event ?? record))
          .filter(Boolean)
        collected.push(...events)
        if (!page?.hasMore || records.length === 0) break
        // The oldest seq in this page is the new exclusive upper bound.
        const lowest = events.reduce(
          (min, event) => (typeof event?.seq === 'number' && event.seq < min ? event.seq : min),
          Number.POSITIVE_INFINITY,
        )
        if (!Number.isFinite(lowest)) break
        if (typeof beforeSeq === 'number' && lowest >= beforeSeq) break
        beforeSeq = lowest
      }
      const seen = new Map()
      for (const event of collected) {
        const key = typeof event?.seq === 'number' ? event.seq : undefined
        if (key === undefined) continue
        if (!seen.has(key)) seen.set(key, event)
      }
      const events = [...seen.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      const meta = { id: sessionId, cwd: undefined }
      // The header lives in the session summary; the event stream does not carry it.
      const summary = await this.#sessionSummary(controller, sessionId)
      if (summary?.cwd) meta.cwd = summary.cwd
      return { meta, events, title: titleOf(events), cwd: meta.cwd }
    }

    // Older build: a single inspect call.
    if (typeof controller.inspect === 'function') {
      const inspection = await controller.inspect(sessionId)
      if (!inspection) throw new Error(`session ${sessionId} was not found`)
      const events = Array.isArray(inspection.events) ? inspection.events : []
      return { meta: inspection.meta ?? { id: sessionId }, events, title: titleOf(events), cwd: inspection.meta?.cwd }
    }

    throw new Error('this Host exposes neither sessionController.events nor sessionController.inspect')
  }

  /**
   * Find one session's summary row, for fields the event stream does not carry.
   *
   * @param {any} controller session controller
   * @param {string} sessionId session
   * @returns {Promise<any | undefined>} summary
   */
  async #sessionSummary(controller, sessionId) {
    try {
      const value = await controller.list({})
      const items = Array.isArray(value?.items) ? value.items : []
      return items.find(item => item?.sessionId === sessionId)
    } catch {
      return undefined
    }
  }

  /**
   * @returns {Promise<any[]>} visible sessions with suite annotations
   */
  async listSessions() {
    const controller = this.#service('sessionController')
    if (!controller?.list) return []
    const value = await controller.list({})
    const items = Array.isArray(value?.items) ? value.items : []
    // Whether a session is archived is read once for the whole call rather than per
    // row: it is one file, and a per-row read would open it twelve times.
    const archivedIds = await this.#archivedIds()
    const out = []
    for (const item of items) {
      // Hide subagent children only. They are not conversations of their own —
      // the sidebar hides them and this panel must not offer them as a session
      // to snapshot.
      //
      // A `parentSessionId` is NOT enough to identify one. Every rewind, message
      // delete, and segment delete forks the conversation and retires the
      // original, so the session a user is actually talking in carries a parent
      // too — it is a continuation of the same conversation, not a subagent.
      // Filtering on the parent alone hid the live session from this panel and
      // left it showing whichever unrelated session happened to have snapshots
      // (「只有查询插件开发记录这个会话的快照」).
      //
      // `origin: 'subagent'` is the field that distinguishes them: SessionSummary
      // declares it for exactly this purpose, while `parentSessionId` only
      // describes lineage. The header also carries `delegationDepth`, but the
      // summary does not project it, so it cannot be used here.
      if (item.origin === 'subagent') continue
      const checkpoints = await this.store.list(item.sessionId).catch(() => [])
      const stats = await this.store.stats(item.sessionId).catch(() => undefined)
      out.push({
        sessionId: item.sessionId,
        cwd: item.cwd,
        running: item.running === true,
        updatedAt: item.updatedAt,
        title: titleFromProjections(item.projections) ?? item.cwd ?? item.sessionId,
        checkpoints: checkpoints.length,
        checkpointBytes: stats?.bytes ?? 0,
        checkpointLabel: formatBytes(stats?.bytes ?? 0),
        // Archived is a property the caller has to ASK about, because the sidebar
        // hides these rows and the archive page is the only place that wants them
        // back. Reported here rather than filtered out, so one list serves both
        // screens: the archive page selects the archived ones, everything else
        // ignores the flag and gets exactly the old behaviour.
        archived: archivedIds.has(item.sessionId),
      })
    }
    return out
  }

  /**
   * Turn-level outline for the share and segment dialogs.
   *
   * @param {string} sessionId session
   * @returns {Promise<any>} outline
   */
  async outline(sessionId) {
    const inspection = await this.inspect(sessionId)
    const turns = buildOutline(visibleEvents(inspection.events))
    return {
      sessionId,
      title: inspection.title,
      turns,
      totalTurns: turns.length,
      totalEvents: inspection.events.length,
    }
  }

  /**
   * Everything the settings panel needs for one session.
   *
   * @param {string} sessionId session
   * @returns {Promise<any>} detail payload
   */
  async detail(sessionId) {
    const checkpoints = await this.store.list(sessionId)
    const stats = await this.store.stats(sessionId)
    const memory = await this.memory.list(sessionId)
    let inspection
    try {
      inspection = await this.inspect(sessionId)
    } catch {
      inspection = undefined
    }
    return {
      sessionId,
      title: inspection?.title ?? undefined,
      cwd: inspection?.cwd,
      checkpoints: checkpoints.map(decorateCheckpoint),
      memory,
      stats: {
        bytes: stats.bytes,
        label: formatBytes(stats.bytes),
        checkpoints: stats.checkpoints,
        budget: this.config.keep ?? 10,
        // Counted here so the UI does not have to re-derive it from the rows it
        // renders — and so the number exists even if a future change filters rows.
        inherited: checkpoints.filter(item => item.inheritedFrom).length,
      },
      undos: await this.listUndos(sessionId),
    }
  }

  /**
   * Take a checkpoint on demand.
   *
   * @param {string} sessionId session
   * @param {{ label?: string, kind?: 'auto' | 'manual' }} [options] options
   * @returns {Promise<any>} checkpoint summary
   */
  async capture(sessionId, options = {}) {
    const inspection = await this.inspect(sessionId)
    const cwd = inspection.cwd
    if (!cwd) throw new Error('this session has no workspace directory to snapshot')
    const last = (await this.store.list(sessionId))[0]
    const result = await this.store.capture({
      sessionId,
      cwd,
      seq: lastSeqOf(inspection.events),
      // A manual capture describes the last turn that actually finished, so it
      // keeps the same meaning as an automatic one ("the workspace after turn N").
      turn: lastCompletedTurn(inspection.events),
      phase: 'end',
      kind: options.kind ?? 'manual',
      label: options.label,
      limits: limitsFrom(this.config),
    })
    return { ...decorateCheckpoint(result.checkpoint), skipped: result.skipped.slice(0, 20), truncated: result.truncated }
  }

  /**
   * Restore files only — the snapshot half of a rollback, usable on its own.
   *
   * @param {string} sessionId session
   * @param {string} checkpointId checkpoint
   * @returns {Promise<any>} restore outcome
   */
  async restoreCheckpoint(sessionId, checkpointId) {
    const outcome = await this.store.restore({ sessionId, checkpointId })
    return { ...outcome, message: `restored ${outcome.written} files, removed ${outcome.deleted}` }
  }

  /**
   * Read-only description of a rollback before the user commits to it.
   *
   * The file-restore confirmation needs to say which snapshot and which paths
   * will be written or removed; asking for that after the restore would be too
   * late. Nothing here forks, restores, or trims anything.
   *
   * @param {object} input request
   * @param {string} input.sessionId source session
   * @param {string} [input.messageId] durable message id of the target step
   * @param {number} [input.seq] durable sequence of the target event
   * @param {number} [input.turn] turn of the target message
   * @returns {Promise<any>} preview
   */
  async previewRollback({ sessionId, messageId, seq, turn }) {
    const inspection = await this.inspect(sessionId)
    const target = resolveRollbackTarget(inspection, { messageId, seq, turn })
    const checkpoint = await this.store.checkpointAt(sessionId, target.restoreTurn, target.boundarySeq)
    const detail = checkpoint
      ? await (typeof this.store.checkpointChanges === 'function'
          ? this.store.checkpointChanges(sessionId, checkpoint.id)
          : this.store.checkpointPaths(sessionId, checkpoint.id))
      : null
    const memory = await this.memory.list(sessionId)
    const memoryToRemove = memory.filter(
      entry => typeof entry.seq === 'number' && entry.seq > target.boundarySeq && !entry.pinned,
    ).length
    return {
      sessionId,
      targetSeq: target.targetSeq,
      targetTurn: target.targetTurn ?? null,
      targetRole: target.targetRole,
      forkSeq: target.forkSeq ?? null,
      boundarySeq: target.boundarySeq,
      checkpoint: checkpoint ? decorateCheckpoint(checkpoint) : null,
      cwd: detail?.cwd ?? inspection.cwd,
      paths: detail?.paths ?? [],
      pathCount: detail?.count ?? 0,
      pathsTruncated: detail?.truncated ?? false,
      filesToWrite: detail?.writes ?? [],
      filesToDelete: detail?.deletes ?? [],
      memoryToRemove,
    }
  }

  /**
   * Roll back the conversation and the session memory after a target message —
   * IN PLACE, in the same session.
   *
   * A surfaceOp replace marker shadows the unwanted tail of the active surface
   * and replaces it with an empty control node, exactly like dsh-purge's
   * rewind: no fork, no archived source, no inherited snapshots. By default
   * workspace files are NOT touched; restoring them is the explicit
   * `restoreFiles: true` second confirmation, which keeps a 10-minute file +
   * memory undo. Conversation cutting itself cannot be undone because the
   * active surface has moved on (the raw log is append-only and still holds the
   * old events for audit).
   *
   * A user message is the prompt that STARTED a turn: rolling back to it keeps
   * everything before that prompt. An assistant message keeps that reply and
   * drops everything after it.
   *
   * @param {object} input request
   * @param {string} input.sessionId source session
   * @param {string} [input.messageId] durable message id of the target step
   * @param {number} [input.seq] durable sequence of the target event
   * @param {number} [input.turn] turn of the target message
   * @param {boolean} [input.restoreFiles] also restore workspace files (default false)
   * @returns {Promise<any>} rollback outcome
   */
  async rollback({ sessionId, messageId, seq, turn, restoreFiles = false }) {
    const inspection = await this.inspect(sessionId)
    const cwd = inspection.cwd
    const target = resolveRollbackTarget(inspection, { messageId, seq, turn })
    const { targetSeq, targetTurn, targetRole, keepThroughSeq, boundarySeq, restoreTurn } = target
    const withFiles = restoreFiles === true

    // Undo bundles now cover only the file restore + memory ledger. A
    // conversation-only rollback creates no bundle, so it leaves no junk behind.
    let undoId
    let undo
    if (withFiles) {
      undoId = `undo_${shortId(`${sessionId}:${targetSeq}`)}`
      undo = {
        id: undoId,
        sessionId,
        seq: targetSeq,
        turn: targetTurn ?? null,
        createdAt: Date.now(),
        expiresAt: Date.now() + UNDO_TTL_MS,
        memory: await this.memory.snapshot(sessionId),
        checkpointId: null,
        cwd,
        status: 'pending',
        restoreFiles: true,
        mode: 'in-session',
      }
      if (cwd) {
        try {
          const captured = await this.store.capture({
            sessionId,
            cwd,
            seq: targetSeq,
            turn: targetTurn,
            kind: 'pre-rollback',
            label: 'before rollback',
            ttlMs: UNDO_TTL_MS,
            limits: limitsFrom(this.config),
          })
          undo.checkpointId = captured.checkpoint.id
        } catch (error) {
          this.log('pre-rollback snapshot failed; aborting rollback', error)
          throw new Error(`could not snapshot the workspace before rollback: ${errorMessage(error)}`)
        }
      }
      await this.#writeUndo(undo)
    }

    // 1. Cut the active conversation surface in the same session.
    let cut
    try {
      cut = await this.#applySurfaceRewind(sessionId, inspection, keepThroughSeq)
    } catch (error) {
      if (undoId) await this.#discardUndo(undoId)
      throw error
    }

    // 2. Workspace files back to the state recorded for that turn — explicit opt-in only.
    let restore
    let checkpoint
    if (withFiles && cwd) {
      checkpoint = await this.store.checkpointAt(sessionId, restoreTurn, boundarySeq)
      if (checkpoint) {
        try {
          restore = await this.store.restore({ sessionId, checkpointId: checkpoint.id })
        } catch (error) {
          this.log(`restore of ${checkpoint.id} failed after rewind; undo remains available`, error)
          restore = { error: errorMessage(error) }
        }
      }
    }

    // 3. Memory ledger back to the same sequence. No copy/inherit: the session
    //    itself continues, and its existing snapshots stay attached to it.
    const trimmed = await this.memory.trimTo(sessionId, boundarySeq).catch(() => ({ removed: 0, kept: 0 }))

    if (undo) {
      undo.status = 'done'
      undo.restore = restore ?? null
      undo.surfaceCut = cut
      await this.#writeUndo(undo)
    }

    return {
      undoId: undoId ?? null,
      sessionId,
      seq: targetSeq,
      turn: targetTurn ?? null,
      targetRole,
      boundarySeq,
      keepThroughSeq: keepThroughSeq ?? null,
      restoreFiles: withFiles,
      filesUntouched: !withFiles,
      checkpoint: checkpoint ? decorateCheckpoint(checkpoint) : null,
      restore: restore ?? null,
      memory: { ...trimmed, copied: 0 },
      checkpoints: { inherited: 0, skipped: 0 },
      archived: false,
      revertedInPlace: true,
      surfaceCut: cut,
      expiresInMs: withFiles ? UNDO_TTL_MS : 0,
    }
  }

  /**
   * Edit a user prompt and resend it IN PLACE, in the same session.
   *
   * The active surface is cut just before the edited prompt (with a surfaceOp
   * replace marker), then the edited text is prompted into the same live
   * session. No fork, no archived branch, no inherited snapshots; workspace
   * files are never touched. The raw append-only log still keeps the old
   * events, but they are shadowed from the model and the chat view.
   *
   * @param {object} input request
   * @param {string} input.sessionId source session
   * @param {string} input.messageId durable message id of the user prompt
   * @param {string} [input.text] replacement prompt text
   * @returns {Promise<any>} outcome
   */
  async editTurn({ sessionId, messageId, text }) {
    const inspection = await this.inspect(sessionId)
    const visible = visibleEvents(inspection.events)
    const found = typeof messageId === 'string' ? findMessage(visible, messageId) : undefined
    if (!found) throw new Error('that message is not part of this session')
    const targetEvent = visible.find(event => event.seq === found.seq)
    if (!isUserPromptEvent(targetEvent)) throw new Error('only a user message can be edited and resent')
    const prompt = promptOfTurn(visible, found.turn)
    if (!prompt || prompt.seq !== found.seq) throw new Error('that message did not start a turn')
    const payload = typeof text === 'string' && text.trim() ? text.trim() : prompt.text
    const boundarySeq = previousMessageSeq(visible, found.seq) ?? -1
    const controller = this.#require('sessionController')
    if (typeof controller.prompt !== 'function') {
      throw new Error('this Host build cannot accept a prompt programmatically')
    }

    // Cut first, then send. If the Host rejects the prompt after the cut, the
    // conversation is already rewound; the error says so instead of pretending
    // the old exchange is still active.
    const cut = await this.#applySurfaceRewind(sessionId, inspection, boundarySeq < 0 ? undefined : boundarySeq)
    const trimmed = await this.memory.trimTo(sessionId, boundarySeq).catch(() => ({ removed: 0, kept: 0 }))
    try {
      await this.#promptInSession(sessionId, payload)
    } catch (error) {
      throw new Error(`the conversation was rewound, but the edited prompt was not accepted: ${errorMessage(error)}`)
    }

    return {
      sessionId,
      seq: found.seq,
      turn: found.turn ?? null,
      prompt: payload,
      originalPrompt: prompt.text,
      memory: { ...trimmed, copied: 0 },
      filesUntouched: true,
      revertedInPlace: true,
      surfaceCut: cut,
      sent: true,
    }
  }

  /**
   * Cut the active conversation at a sequence IN PLACE, without touching files.
   *
   * The append-only log cannot remove events in the middle, so this appends a
   * surfaceOp replace marker in the SAME session — no fork, no archived source,
   * no inherited snapshots, no change to workspace files. Memory entries
   * recorded after `keepThroughSeq` are trimmed with it.
   *
   * @param {object} input request
   * @param {string} input.sessionId session
   * @param {number} [input.keepThroughSeq] last active conversation message seq to keep; omitted keeps none
   * @returns {Promise<any>} outcome
   */
  async truncateConversation({ sessionId, keepThroughSeq }) {
    const inspection = await this.inspect(sessionId)
    const keep = Number.isFinite(keepThroughSeq) && keepThroughSeq >= 0 ? Number(keepThroughSeq) : undefined
    const cut = await this.#applySurfaceRewind(sessionId, inspection, keep)
    const trimmed = await this.memory.trimTo(sessionId, keep ?? -1).catch(() => ({ removed: 0, kept: 0 }))
    return {
      sessionId,
      keepThroughSeq: keep ?? null,
      memory: { ...trimmed, copied: 0 },
      archived: false,
      filesUntouched: true,
      revertedInPlace: true,
      surfaceCut: cut,
    }
  }

  /**
   * Delete one message: the message and everything after it leave the active
   * conversation in place, while workspace files stay exactly as they are.
   *
   * @param {object} input request
   * @param {string} input.sessionId session
   * @param {string} input.messageId durable message id
   * @returns {Promise<any>} outcome
   */
  async deleteMessage({ sessionId, messageId }) {
    const inspection = await this.inspect(sessionId)
    const visible = visibleEvents(inspection.events)
    const target = findMessage(visible, messageId)
    if (!target) throw new Error('that message is not part of this session')
    // Deleting a message removes its whole turn: the prompt, the reply, and the
    // narration between them. Cutting after the message before the prompt does
    // that in one move, and files are never touched.
    const promptSeq = target.role === 'assistant'
      ? (previousUserSeq(visible, target.seq) ?? promptOfTurn(visible, target.turn)?.seq)
      : target.seq
    if (!Number.isFinite(promptSeq)) throw new Error('that message has no active turn to delete')
    const keep = previousMessageSeq(visible, promptSeq)
    const result = await this.truncateConversation({ sessionId, keepThroughSeq: keep })
    return { deletedSession: false, fromSeq: target.seq, ...result }
  }

  /**
   * Delete a selected run of visible turns. Files are never touched; memory
   * entries recorded inside the removed range are dropped with it.
   *
   * @param {object} input request
   * @param {string} input.sessionId session
   * @param {number} input.startSeq first sequence of the removed range
   * @returns {Promise<any>} outcome
   */
  async deleteSegment({ sessionId, startSeq }) {
    const inspection = await this.inspect(sessionId)
    const visible = visibleEvents(inspection.events)
    const seq = Number(startSeq)
    if (!Number.isFinite(seq)) throw new Error('startSeq is required')
    const first = visible.find(event => typeof event?.seq === 'number' && event.seq >= seq && isConversationMessage(event))
    if (!first) throw new Error('that part of the conversation is no longer active')
    const previous = previousMessageSeq(visible, first.seq)
    const result = await this.truncateConversation({ sessionId, keepThroughSeq: previous })
    return { deletedSession: false, fromSeq: seq, ...result }
  }

  /**
   * Resend a turn's prompt in a fork of the conversation.
   *
   * This is the "retry" a failed or unsatisfactory turn needs: the conversation
   * is forked just before that turn's prompt and the same prompt is sent again
   * in the fork, so the model answers afresh instead of being asked to continue
   * on top of an answer the user rejected. The original session is kept as a
   * branch, the durable log is never rewritten, and — unlike a rewind — **files
   * are not touched**: retrying a reply is a conversation operation, and
   * restoring the workspace would silently discard work done since.
   *
   * `mode: 'stage'` forks and stops there, returning the prompt text so the
   * client can put it in the composer for the user to edit before sending. That
   * is what "edit and resend" needs, and it avoids sending a prompt the user is
   * about to change.
   *
   * @param {object} input request
   * @param {string} input.sessionId session
   * @param {number} input.turn turn whose prompt to resend
   * @param {'retry' | 'stage'} [input.mode] retry sends it; stage only returns it
   * @param {string} [input.text] replacement prompt text (defaults to the original)
   * @returns {Promise<any>} the fork, the prompt that was or will be sent, and whether it was sent
   */
  async resendTurn({ sessionId, turn, messageId, mode = 'retry', text }) {
    const inspection = await this.inspect(sessionId)
    const visible = visibleEvents(inspection.events)

    // The chat slots hand the client a message id or a turn location, and the
    // location's shape is not part of a stable contract, so resolve the turn
    // here instead of trusting the caller to have found a number.
    let target = Number(turn)
    if (!Number.isFinite(target) && typeof messageId === 'string') {
      target = findMessage(visible, messageId)?.turn
    }
    if (!Number.isFinite(target)) {
      // No turn named at all: resend the latest turn that a user prompt started.
      // That is what "edit my last question" means, and it keeps the row usable
      // even when the location shape is unknown.
      target = lastUserTurn(visible)
    }
    if (!Number.isFinite(target)) throw new Error('there is no prompt in this session to resend')

    const prompt = promptOfTurn(visible, target)
    if (!prompt) throw new Error(`turn ${target} was not started by a prompt you sent`)
    const payload = typeof text === 'string' && text.trim() ? text.trim() : prompt.text

    if (mode === 'stage') {
      return { sessionId, turn: target, prompt: payload, originalPrompt: prompt.text, sent: false, filesUntouched: true }
    }

    const boundarySeq = previousMessageSeq(visible, prompt.seq) ?? -1
    const controller = this.#require('sessionController')
    if (typeof controller.prompt !== 'function') {
      throw new Error('this Host build cannot accept a prompt programmatically')
    }
    // Cut the active surface to just before this prompt, then send it again in
    // the same session. No fork, no archive; files stay untouched.
    const cut = await this.#applySurfaceRewind(sessionId, inspection, boundarySeq < 0 ? undefined : boundarySeq)
    const trimmed = await this.memory.trimTo(sessionId, boundarySeq).catch(() => ({ removed: 0, kept: 0 }))
    try {
      await this.#promptInSession(sessionId, payload)
    } catch (error) {
      throw new Error(`the conversation was rewound, but the prompt was not accepted: ${errorMessage(error)}`)
    }
    return {
      sessionId,
      turn: target,
      prompt: payload,
      originalPrompt: prompt.text,
      sent: true,
      memory: { ...trimmed, copied: 0 },
      filesUntouched: true,
      revertedInPlace: true,
      surfaceCut: cut,
      // No childId: there is no new session to switch to.
    }
  }

  /**
   * Read the prompt that would be resent, without forking or writing anything.
   *
   * The edit dialog needs the original text to pre-fill its box. Using
   * `mode: 'stage'` for that was wrong: stage still forks, so merely opening the
   * dialog created a branch (and could fail for reasons unrelated to reading a
   * sentence). A preview is a pure read.
   *
   * @param {object} input request
   * @param {string} input.sessionId session
   * @param {number} [input.turn] turn
   * @param {string} [input.messageId] message id
   * @returns {Promise<{ turn: number, prompt: string }>} the prompt to edit
   */
  async previewResend({ sessionId, turn, messageId }) {
    const inspection = await this.inspect(sessionId)
    const visible = visibleEvents(inspection.events)
    let target = Number(turn)
    if (!Number.isFinite(target) && typeof messageId === 'string') {
      target = findMessage(visible, messageId)?.turn
    }
    if (!Number.isFinite(target)) target = lastUserTurn(visible)
    if (!Number.isFinite(target)) throw new Error('there is no prompt in this session to resend')
    const prompt = promptOfTurn(visible, target)
    if (!prompt) throw new Error(`turn ${target} was not started by a prompt you sent`)
    return { turn: target, prompt: prompt.text }
  }

  /**
   * Cut the live conversation in place by appending a surfaceOp replace marker.
   *
   * `keepThroughSeq` is the last active conversation message to keep; omit it to
   * clear the whole conversation (leading system messages survive). Returns
   * `{ cut: false }` when there is nothing after the boundary, so callers can
   * treat an already-empty history as a successful no-op.
   *
   * @param {string} sessionId session
   * @param {any} inspection raw inspection of the session
   * @param {number | undefined} keepThroughSeq last surviving conversation seq
   * @returns {Promise<{ cut: boolean, shadowed: number[], startSeq: number | null, endSeq: number | null, markerId?: string }>} cut outcome
   */
  async #applySurfaceRewind(sessionId, inspection, keepThroughSeq) {
    const controller = this.#require('sessionController')
    const sessions = this.#service('sessions')
    const agents = this.#service('agents')
    let agent
    try {
      agent = agents?.get?.(sessionId) ?? controller?.liveAgent?.(sessionId)
    } catch {
      agent = undefined
    }
    let session = sessions?.get?.(sessionId) ?? agent?.session
    if (!session) {
      if (typeof controller.resolveAgent !== 'function') {
        throw new Error('this session is not open; open it before editing or rewinding')
      }
      const resolved = await controller.resolveAgent(sessionId)
      agent = resolved?.agent ?? resolved ?? agents?.get?.(sessionId) ?? agent
      session = agent?.session ?? sessions?.get?.(sessionId)
    }
    if (!session || typeof session.append !== 'function' || !session.surface) {
      throw new Error('this DSH build does not expose an in-session surface; in-place rewind is unavailable')
    }
    const phase = agent?.phase
    if (phase && typeof phase === 'object' && typeof phase.kind === 'string' && phase.kind !== 'idle') {
      throw busyError(sessionId)
    }
    if (hasOpenTurn(inspection.events)) throw busyError(sessionId)

    wrapSessionDeriveMessages(session)
    const nodes = (Array.isArray(session.surface.nodes) ? session.surface.nodes : []).map(seq => Number(seq))
    const bySeq = new Map()
    for (const event of inspection.events) {
      if (typeof event?.seq === 'number') bySeq.set(event.seq, event)
    }
    const eventAt = seq => {
      if (typeof session.eventAt === 'function') {
        try {
          const found = session.eventAt(seq)
          if (found) return found
        } catch {
          // fall through to the inspection map
        }
      }
      return bySeq.get(seq)
    }

    let startIdx
    if (Number.isFinite(keepThroughSeq)) {
      const idx = nodes.indexOf(Number(keepThroughSeq))
      if (idx < 0) throw new Error('the rollback target is no longer part of this conversation')
      startIdx = idx + 1
    } else {
      // Clear every message after the leading system prompt(s).
      startIdx = 0
      while (startIdx < nodes.length && eventAt(nodes[startIdx])?.type === 'system/message') startIdx += 1
    }
    if (startIdx >= nodes.length) return { cut: false, shadowed: [], startSeq: null, endSeq: null }
    const shadowed = nodes.slice(startIdx)
    if (shadowed.every(seq => isSurfaceShadow(eventAt(seq)))) {
      return { cut: false, shadowed: [], startSeq: null, endSeq: null }
    }
    const startSeq = shadowed[0]
    const endSeq = shadowed[shadowed.length - 1]
    const markerId = `rewind-${Date.now().toString(36)}-${shadowed.length}`
    session.append(
      'user/message',
      { id: markerId, role: 'user', source: { kind: 'user' }, content: [] },
      { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs: shadowed },
    )

    // Force DSH to rebuild its derived model history and request series; the
    // old messages must not survive in a cached derivation or request header.
    try {
      session.derived = []
      session.derivedNodes = 0
      session.derivedGeneration = -1
    } catch {
      // session fields are owned by DSH; verification below catches a stale surface
    }
    if (agent) {
      try {
        agent.requestHeaderLogged = false
      } catch {
        // ignore read-only agent implementations
      }
      try {
        agent.requestSurfaceGeneration = -1
      } catch {
        // ignore
      }
      try {
        agent.frozenMessages?.clear?.()
      } catch {
        // ignore
      }
    }
    const left = new Set((session.surface.nodes || []).map(seq => Number(seq)))
    const stillThere = shadowed.filter(seq => left.has(seq))
    if (stillThere.length > 0) {
      throw new Error('the conversation was only partly rewound')
    }
    return { cut: true, shadowed, startSeq, endSeq, markerId }
  }

  /**
   * Admit one prompt into a session.
   *
   * @param {string} sessionId session to prompt
   * @param {string} text prompt text
   */
  async #promptInSession(sessionId, text) {
    const controller = this.#require('sessionController')
    if (typeof controller.prompt !== 'function') {
      throw new Error('this Host build cannot accept a prompt programmatically')
    }
    const requestId = `resend-${shortId(`${sessionId}:${Date.now()}`)}`
    const signal = typeof AbortController === 'function' ? new AbortController().signal : undefined
    const request = {
      requestId,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text }],
    }
    // The Remote signature is `prompt(request, signal)`. The Host reads
    // `signal.throwIfAborted()` while admitting the prompt, so omitting the
    // second argument makes it dereference `undefined` — reported as
    // "Cannot read properties of undefined (reading 'throwIfAborted')".
    //
    // A branch on `signal === undefined` still passed undefined in that case, which is
    // exactly the input that crashes. Always supply a real signal: reuse the caller's
    // when there is one, otherwise create an unaborted one.
    const effective = signal ?? new AbortController().signal
    const result = await controller.prompt(request, effective)
    if (result && result.accepted === false) throw new Error('the Host rejected the resent prompt')
  }

  /**
   * Undo a rollback: bring back the files, the memory entries, and the session.
   *
   * @param {string} undoId undo bundle id
   * @returns {Promise<any>} undo outcome
   */
  async undo(undoId) {
    const undo = await readJson(path.join(this.undoDir, `${undoId}.json`))
    if (!undo) throw new Error('this undo bundle no longer exists')
    if (undo.undoneAt) throw new Error('this rollback was already undone')
    let restore = undefined
    if (undo.checkpointId) {
      restore = await this.store.restore({ sessionId: undo.sessionId, checkpointId: undo.checkpointId })
    }
    if (undo.memory) await this.memory.restore(undo.sessionId, undo.memory)
    await this.#unarchive(undo.sessionId)
    if (undo.childId) await this.#archive(undo.childId, true)
    undo.undoneAt = Date.now()
    await this.#writeUndo(undo)
    return { sessionId: undo.sessionId, childId: undo.childId, restore: restore ?? null }
  }

  /**
   * @param {string} sessionId session
   * @returns {Promise<any[]>} live undo bundles
   */
  async listUndos(sessionId) {
    const dir = this.undoDir
    let names = []
    try {
      names = (await fs.readdir(dir)).filter(name => name.endsWith('.json'))
    } catch {
      return []
    }
    const out = []
    for (const name of names) {
      const undo = await readJson(path.join(dir, name)).catch(() => undefined)
      if (!undo || undo.undoneAt) continue
      if (undo.expiresAt && undo.expiresAt <= Date.now()) continue
      if (sessionId && undo.sessionId === sessionId) out.push(undo)
      else if (!sessionId) out.push(undo)
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  /**
   * What a delete would remove, without removing anything.
   *
   * A running session is refused rather than killed, so a caller can warn about
   * that — and about the subagents a cascade would take with it — before it
   * commits to the irreversible half.
   *
   * @param {string} sessionId session
   * @returns {Promise<{ sessionId: string, title?: string, running: boolean, subagents: { sessionId: string, title?: string, running: boolean }[], totalSessions: number, willRefuse: boolean, refuseReason: string | null }>} preview
   */
  async previewDelete(sessionId) {
    const controller = this.#require('sessionController')
    const list = await controller.list({}).catch(() => ({ items: [] }))
    const items = Array.isArray(list?.items) ? list.items : []
    const byId = new Map(items.filter(item => item?.sessionId).map(item => [item.sessionId, item]))
    const summary = byId.get(sessionId)
    const subagents = subagentDescendants(items, sessionId).map(id => {
      const item = byId.get(id) ?? { sessionId: id }
      return { sessionId: id, title: titleFromProjections(item.projections) ?? item.cwd ?? id, running: item.running === true }
    })
    // `willRefuse` answers one question only: would deleteSession refuse this
    // because something is still running? That refusal is the whole safety
    // contract, and the reason says whether it is the session itself or one of
    // its subagents that has to stop first.
    let refuseReason = null
    if (summary?.running === true) refuseReason = 'session-running'
    else if (subagents.some(child => child.running)) refuseReason = 'subagent-running'
    return {
      sessionId,
      title: summary ? titleFromProjections(summary.projections) ?? summary.cwd ?? sessionId : undefined,
      running: summary?.running === true,
      subagents,
      totalSessions: 1 + subagents.length,
      willRefuse: refuseReason !== null,
      refuseReason,
    }
  }

  /**
   * Permanently delete a session: sidebar entry, log, projection cache,
   * checkpoints, and memory.
   *
   * By default this also cascades to the session's subagent descendants. A
   * subagent is not a conversation anyone can open, so leaving one behind only
   * strands its snapshots and memory under an id nothing links to any more.
   *
   * Two rules keep the cascade safe:
   *
   * 1. Validate all, then touch: every id is checked before the first byte is
   *    removed, so a single running session — the session itself or any
   *    descendant — refuses the whole operation with `code: 'session-running'`
   *    and nothing at all is deleted. A running session is never killed to make
   *    deletion possible.
   * 2. Descendants first, the session last, so a child never outlives its
   *    parent. A descendant that fails to delete is reported in `refused`
   *    instead of silently truncating the tree.
   *
   * Identity is decided by `origin === 'subagent'` alone. A `parentSessionId`
   * proves nothing: every rewind and delete forks the conversation, so the
   * session a user is actually talking in carries a parent too and must never
   * be swept into a cascade (docs/pitfalls.md #48).
   *
   * @param {string} sessionId session
   * @param {{ cascade?: boolean }} [options] options; `cascade: false` deletes the session alone
   * @returns {Promise<any>} what was removed, plus `removedSubagents` and `refused`
   */
  async deleteSession(sessionId, options = {}) {
    const controller = this.#require('sessionController')
    const cascade = options?.cascade !== false
    const list = await controller.list({}).catch(() => ({ items: [] }))
    const items = Array.isArray(list?.items) ? list.items : []
    const byId = new Map(items.filter(item => item?.sessionId).map(item => [item.sessionId, item]))

    // Deepest descendant first, the session itself last, so this doubles as the
    // delete order.
    const descendants = cascade ? subagentDescendants(items, sessionId) : []

    // 1. Validate every id before touching anything.
    for (const id of [sessionId, ...descendants]) {
      if (byId.get(id)?.running === true) throw sessionRunningError(id)
    }

    // 2. Delete deepest-first. Partial failure is reported, never hidden.
    const removedSubagents = []
    const refused = []
    for (const id of descendants) {
      try {
        const removed = await this.#purgeSession(id)
        if (removed.sessionFiles.length === 0) {
          refused.push({ sessionId: id, reason: 'no stored session files were found to delete' })
        } else {
          removedSubagents.push({ sessionId: id, ...removed })
        }
      } catch (error) {
        this.log(`could not delete subagent ${id}`, error)
        refused.push({ sessionId: id, reason: errorMessage(error) })
      }
    }

    const removed = await this.#purgeSession(sessionId)
    if (removed.sessionFiles.length === 0) {
      throw new Error('no stored session files were found to delete (the Session may already be gone)')
    }
    // Tell the live layer the session is gone: without this the sidebar keeps the
    // row until the app restarts, even though the files no longer exist.
    try {
      this.ctx.emit?.('api-session/removed', sessionId)
    } catch (error) {
      this.log('could not announce the deleted session', error)
    }
    const stillListed = await controller
      .list({})
      .then(value => (value?.items ?? []).some(item => item.sessionId === sessionId))
      .catch(() => false)
    return { sessionId, ...removed, removedSubagents, refused, stillListed }
  }

  /**
   * Permanently delete several sessions in one request.
   *
   * The value here is not speed — each session is still removed by the same
   * path as a single delete. It is the *reporting*: with a batch, one running
   * session must not abort the whole cleanup, and the caller has to learn which
   * ids went and which did not. So every id is validated up front, then each is
   * deleted independently, and the result names both sets explicitly.
   *
   * A running session is skipped and reported, never killed (docs/pitfalls.md
   * on why: killing a live turn to satisfy a delete is worse than refusing).
   *
   * @param {readonly string[]} sessionIds sessions to delete
   * @param {{ cascade?: boolean }} [options] passed through to deleteSession
   * @returns {Promise<{ removed: string[], failed: { sessionId: string, reason: string }[], requested: number }>}
   */
  async deleteSessions(sessionIds, options = {}) {
    const requested = Array.isArray(sessionIds) ? [...new Set(sessionIds.filter(id => typeof id === 'string' && id))] : []
    if (requested.length === 0) return { removed: [], failed: [], requested: 0 }

    // Cap the batch. An unbounded list is usually a caller bug, and a partial
    // apply would be far more confusing than a clear refusal.
    const MAX_BATCH = 200
    if (requested.length > MAX_BATCH) {
      throw new Error(`cannot delete more than ${MAX_BATCH} sessions at once (asked for ${requested.length})`)
    }

    const removed = []
    const failed = []
    for (const sessionId of requested) {
      try {
        await this.deleteSession(sessionId, options)
        removed.push(sessionId)
      } catch (error) {
        // One failure never stops the batch: the point of a batch is to clean up
        // what can be cleaned up.
        this.log(`could not delete ${sessionId}`, error)
        failed.push({ sessionId, reason: errorMessage(error) })
      }
    }
    return { removed, failed, requested: requested.length }
  }

  /**
   * Remove every trace of one session from disk and from the suite's stores.
   *
   * Callers validate first: this only reports what it removed, it never decides
   * whether it was allowed to run.
   *
   * @param {string} sessionId session
   * @returns {Promise<{ sessionFiles: string[], projectionCache: string[], checkpoints: boolean, memory: boolean }>} what was removed
   */
  async #purgeSession(sessionId) {
    // Retire it first so the sidebar stops offering it while files disappear.
    await this.#archive(sessionId, true)

    const removed = { sessionFiles: [], projectionCache: [], checkpoints: false, memory: false }
    for (const dir of await this.#sessionDirs(sessionId)) {
      try {
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        removed.sessionFiles.push(dir)
      } catch (error) {
        this.log(`could not remove ${dir}`, error)
      }
    }
    const cacheFile = path.join(this.dshHome, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
    try {
      await fs.rm(cacheFile, { force: true, maxRetries: 3, retryDelay: 200 })
      removed.projectionCache.push(cacheFile)
    } catch (error) {
      this.log(`could not remove ${cacheFile}`, error)
    }
    await this.store.purgeSession(sessionId).catch(() => {})
    removed.checkpoints = true
    await this.memory.purge(sessionId).catch(() => {})
    removed.memory = true
    // The durable library is a SEPARATE store from the per-session ledger above, and it
    // was never purged — so deleting a session left its long-term facts behind as
    // orphans: still injected into later prompts, and unattributable once the session
    // was gone. Facts carry `sessionId`, so they can be removed precisely.
    //
    // Guarded separately: a Host without the long-term engine must still be able to
    // delete a session.
    try {
      removed.durableMemory = await this.longTerm?.purgeSession?.(sessionId)
    } catch (error) {
      this.log(`could not purge durable memory for ${sessionId}`, error)
    }
    for (const undo of await this.listUndos(sessionId)) await this.#discardUndo(undo.id).catch(() => {})

    // Finally, drop the archive mark itself.
    //
    // Archiving is the right *first* step — it retires the row while the files
    // go away — but leaving the mark behind means the session id survives in the
    // workspace registry after everything it named is gone. Other plugins read
    // that registry, and one of them (dsh-context) keeps a per-session context
    // cache that is only dropped on `session/disposed`. Nothing here disposes a
    // session — the Host owns that lifecycle — so an id left in the archive set
    // is an id a co-installed plugin can still resolve and redisplay. That is
    // exactly the "deleted session came back" report: the files were gone, but
    // the mark said otherwise.
    //
    // Unarchiving is safe here precisely because the id is a ghost: the files it
    // referred to no longer exist, so removing the mark cannot restore anything.
    await this.#unarchive(sessionId).catch(() => {})
    // Belt and braces. `unarchiveSession` only clears the archive flag, and the
    // Host can write the id back afterwards (or keep it in a workspace's
    // `sessionIds` / the global pin set). Those dead references are what made
    // co-installed plugins re-resolve a deleted session. Strip every array
    // entry by id, directly in the registry file, atomically.
    try {
      removed.registry = await purgeRegistryId(this.dshHome, sessionId)
    } catch (error) {
      this.log(`could not strip ${sessionId} from the workspace registry`, error)
    }
    // Historical orphans from older builds / other delete paths: remove this
    // id's projection cache if it has no log. Restricted to this id so one
    // delete never sweeps somebody else's cache.
    try {
      removed.ghostCaches = await sweepGhostCaches(this.dshHome, { onlyIds: [sessionId] })
    } catch (error) {
      this.log(`could not sweep projection cache for ${sessionId}`, error)
    }
    return removed
  }

  /**
   * @param {object} input request
   * @param {string} input.sessionId session
   * @param {'md' | 'txt' | 'json' | 'html' | 'blocks'} [input.format] export format
   * @param {readonly { startSeq: number, endSeq: number }[]} [input.ranges] selected turns; omitted exports everything
   * @param {'final' | 'all'} [input.mode] curation mode
   * @returns {Promise<{ body: string, contentType: string, fileName: string, messages: number }>} export
   */
  async share({ sessionId, format = 'md', ranges, mode = 'final' }) {
    const inspection = await this.inspect(sessionId)
    const title = inspection.title
    const events = selectEvents(visibleEvents(inspection.events), ranges)
    const curation = mode === 'all' ? 'all' : 'final'
    const extension = format === 'json' || format === 'blocks' ? 'json' : format === 'txt' ? 'txt' : format === 'html' ? 'html' : 'md'
    const fileName = exportFileName(title, sessionId, extension)
    // Count what the export will actually contain. A rewind marker or a
    // compaction checkpoint is a `user/message` with no content; counting it
    // here made the header disagree with the rendered transcript.
    const messages = events.filter(
      event => isUserPromptEvent(event) || event.type === 'assistant/message',
    ).length
    if (format === 'blocks' || format === 'html') {
      // Structured Markdown for the browser's canvas renderer: the Host parses
      // once, so the image and the HTML page always agree.
      const doc = await this.#withImages(renderBlockDoc({ sessionId, title, events, mode: curation }))
      return {
        body: format === 'html' ? renderHtmlFromDoc(doc) : JSON.stringify(doc),
        contentType: format === 'html' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
        fileName,
        messages: doc.count ?? messages,
      }
    }
    if (format === 'json') {
      return {
        body: renderJson({ sessionId, title, events: curation === 'final' ? curateEvents(events) : events }),
        contentType: 'application/json; charset=utf-8',
        fileName,
        messages,
      }
    }
    if (format === 'txt') {
      return {
        body: renderText({
          sessionId,
          title,
          events: curation === 'final' ? curateEvents(events) : events,
          options: { toolDetails: false },
        }),
        contentType: 'text/plain; charset=utf-8',
        fileName,
        messages,
      }
    }
    return {
      body: renderMarkdown({
        sessionId,
        title,
        events: curation === 'final' ? curateEvents(events) : events,
        options: { toolDetails: false, toolResults: false },
      }),
      contentType: 'text/markdown; charset=utf-8',
      fileName,
      messages,
    }
  }

  /**
   * Remove expired undo bundles and enforce the per-session checkpoint budget.
   */
  async sweep() {
    const undos = await this.listUndos('')
    const now = Date.now()
    for (const undo of undos) {
      if (!undo.expiresAt || undo.expiresAt > now) continue
      if (undo.checkpointId) {
        await this.store.removeCheckpoint(undo.sessionId, undo.checkpointId).catch(() => {})
      }
      if (undo.childId) await this.#unarchive(undo.childId).catch(() => {})
      await this.#discardUndo(undo.id).catch(() => {})
    }
    await this.store.sweep()
  }

  async #writeUndo(undo) {
    await ensureDir(this.undoDir)
    await writeJson(path.join(this.undoDir, `${undo.id}.json`), undo)
  }

  /**
   * Inline the screenshots a session carries, so a shared page (and the canvas
   * image built from the same document) shows the pictures instead of a marker.
   *
   * Attachments live outside the session log, which is why the export resolves
   * them here: `attachments.imageHostPath` gives the on-disk file, and a bounded
   * budget keeps a chatty conversation from producing a 50 MB page.
   *
   * @param {any} doc block document
   * @returns {Promise<any>} the same document with data URLs
   */
  async #withImages(doc) {
    const attachments = this.#service('attachments')
    if (!attachments?.imageHostPath) return doc
    const limit = numberOr(this.config.imageBudget, 12)
    let remaining = limit
    let bytes = 0
    const maxBytes = numberOr(this.config.imageMaxBytes, 3 * 1024 * 1024)
    for (const message of doc.messages ?? []) {
      const resolved = []
      for (const image of message.images ?? []) {
        if (remaining <= 0 || bytes >= limit * maxBytes) continue
        try {
          const file = attachments.imageHostPath(image)
          if (!file) continue
          const info = await fs.stat(file)
          if (!info.isFile() || info.size > maxBytes) continue
          const data = await fs.readFile(file)
          const mediaType = image.mediaType ?? 'image/png'
          resolved.push({ ...image, dataUrl: `data:${mediaType};base64,${data.toString('base64')}` })
          remaining -= 1
          bytes += info.size
        } catch (error) {
          this.log(`could not inline ${image.attachmentId ?? 'an image'}`, error)
        }
      }
      message.images = resolved
    }
    return doc
  }

  async #discardUndo(undoId) {
    await fs.rm(path.join(this.undoDir, `${undoId}.json`), { force: true })
  }

  /**
   * Bring an archived session back into the sidebar.
   *
   * Archiving hides a session without destroying it, so restore is the inverse and
   * needs nothing more than clearing the archive mark. It is a separate operation
   * from deleteSession on purpose: a list of hidden rows is not a list of things to
   * destroy, and offering only "delete" would teach the user that hiding equals
   * losing.
   *
   * @param {string} sessionId session to restore
   * @returns {Promise<{ sessionId: string, restored: boolean }>} result
   */
  async restoreSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('sessionId is required')
    this.#require('sessionController')
    const restored = await this.#unarchive(sessionId)
    if (!restored) {
      throw new Error('this Host build does not expose a way to unarchive a session')
    }
    // Tell the live layer so the sidebar redraws without a restart — the same
    // signal deleteSession emits in the opposite direction.
    try {
      this.ctx.emit?.('api-session/restored', sessionId)
    } catch (error) {
      this.log('could not announce the restored session', error)
    }
    return { sessionId, restored: true }
  }

  /**
   * Report what bulk archive cleanup would do, without doing any of it.
   *
   * Deliberately separate from the apply call: the archive page can render a
   * count and a size for a thousand rows, and the operator decides from that.
   * Nothing is walked twice between preview and apply beyond the roots
   * themselves, because both go through `sweepArchived`.
   *
   * @param {{ target?: 'sessions' | 'snapshots' }} [options] what would be cleaned
   * @returns {Promise<object>} preview
   */
  async previewArchivedSweep(options = {}) {
    return this.#archivedSweep({ ...options, apply: false })
  }

  /**
   * Remove archived sessions, or only their snapshots.
   *
   * Archived conversations accumulate silently: every bot plugin that spawns a
   * subagent per message leaves a retired session behind, thousands of them,
   * each invisible in the sidebar. Nothing in the Host offers a bulk path, so
   * they pile up until the archive page itself stops loading.
   *
   * Both targets go through the same preview, so the numbers a user approved
   * are the numbers that get deleted. A running session is skipped and
   * reported, never killed (docs/pitfalls.md: killing a live turn to satisfy a
   * delete is worse than refusing).
   *
   * @param {{ target?: 'sessions' | 'snapshots', limit?: number }} [options] what to clean
   * @returns {Promise<object>} what was removed
   */
  async sweepArchivedSessions(options = {}) {
    return this.#archivedSweep({ ...options, apply: true })
  }

  /**
   * Shared body of the archive sweep preview and apply.
   *
   * @param {{ target?: 'sessions' | 'snapshots', limit?: number, sessionIds?: string[], apply?: boolean }} options
   * @returns {Promise<object>} sweep report
   */
  async #archivedSweep(options = {}) {
    const archivedIds = await this.#archivedIds()
    // An explicit selection is authoritative. The preview branch used to drop
    // `limit` entirely, so it always reported the whole archive — exactly the
    // "I selected 50 but it previewed everything" report. Both branches now
    // receive the SAME ids and the SAME cap.
    const selection = normalizeSessionSelection(options.sessionIds)
    const running = new Set()
    try {
      const controller = this.#service('sessionController')
      const value = await controller.list({})
      for (const item of Array.isArray(value?.items) ? value.items : []) {
        if (item?.running === true) running.add(item.sessionId)
      }
    } catch (error) {
      // Without the controller we cannot prove a session is idle, so refuse to
      // apply rather than risk deleting a live one. A preview still works,
      // because it only reports the archived set.
      this.log('could not read running sessions before the archive sweep', error)
      if (options.apply === true) throw new Error('cannot sweep archived sessions while the session list is unavailable')
    }
    const applied = options.apply === true
    const result = await sweepArchived({
      dshHome: this.dshHome,
      checkpointRoot: this.#checkpointRoot(),
      archivedIds,
      // `null` means "no explicit selection" (legacy all-archived behaviour);
      // an array — even an empty one — means the operator chose exactly those.
      selectedIds: selection ?? undefined,
      runningIds: running,
      target: options.target === 'snapshots' ? 'snapshots' : 'sessions',
      limit: Number.isFinite(options.limit) ? Number(options.limit) : 0,
      apply: applied,
      removeSession: applied
        ? async row => {
            // Most of the "thousand archived sessions with zero snapshots" are
            // registry ghosts left by bot plugins: the archive mark survived,
            // but no session log ever did. `deleteSession` deliberately throws
            // for those ("no stored session files"), so routing them through it
            // would fail every one and leave the pile untouched. Clear the mark
            // directly instead — that is the only thing those ids own.
            if (!row.hasLog) {
              await purgeRegistryId(this.dshHome, row.sessionId)
              return
            }
            // A real archived conversation goes through the same path as a
            // manual delete, so projections, caches, durable memory and undo
            // bundles all follow identical rules.
            await this.deleteSession(row.sessionId, { cascade: true }).catch(error => {
              this.log(`archive sweep could not delete ${row.sessionId}`, error)
              throw error
            })
          }
        : undefined,
    })
    if (applied && result.removed.length > 0) {
      try {
        this.ctx.emit?.('api-session/changed')
      } catch (error) {
        this.log('could not announce the archive sweep', error)
      }
    }
    return result
  }

  /**
   * The suite storage root.
   *
   * `index.js` constructs `CheckpointStore({ root: <home>/storages/dsh-session-suite })`;
   * the store then appends `sessions/<id>`. There is NO `checkpoints` segment —
   * adding one silently reported zero snapshots for every session.
   *
   * @returns {string} suite root
   */
  #checkpointRoot() {
    return this.root
  }

  /**
   * Snapshot counts for every session in one pass, for the archive page.
   *
   * The page used to call `list()`+`stats()` per row; with a thousand archived
   * bot sessions that was thousands of directory walks, which is why it showed
   * zero snapshots for everything.
   *
   * @returns {Promise<Record<string, { checkpoints: number, bytes: number }>>} counts by id
   */
  async snapshotCounts() {
    const map = await snapshotIndex(this.#checkpointRoot())
    return Object.fromEntries(map)
  }

  /**
   * Archived sessions with snapshot counts, in one pass.
   *
   * @returns {Promise<any[]>} archived rows, newest first
   */
  async listArchivedSessions() {
    const controller = this.#service('sessionController')
    const archivedIds = await this.#archivedIds()
    if (archivedIds.size === 0) return []
    const items = controller?.list ? ((await controller.list({}))?.items ?? []) : []
    const byId = new Map(items.filter(item => item?.sessionId).map(item => [item.sessionId, item]))
    const counts = await snapshotIndex(this.#checkpointRoot())
    const rows = []
    for (const sessionId of archivedIds) {
      const item = byId.get(sessionId)
      const snap = counts.get(sessionId)
      rows.push({
        sessionId,
        title: item ? titleFromProjections(item.projections) ?? item.cwd ?? sessionId : sessionId,
        running: item?.running === true,
        updatedAt: item?.updatedAt ?? 0,
        // A row with no summary at all has no log the Host can load; report it
        // so the operator can clear the stale mark instead of guessing.
        hasLog: item !== undefined,
        checkpoints: snap?.checkpoints ?? 0,
        checkpointBytes: snap?.bytes ?? 0,
      })
    }
    return rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  }

  /**
   * Remove snapshot directories belonging to sessions that no longer exist.
   *
   * The live set comes from the Host's own session listing, not from our own files:
   * a session that exists but has not snapshotted anything must not be mistaken for a
   * dead one, and the Host is the only authority on what exists.
   *
   * @param {boolean} [apply] delete for real; false only reports
   * @returns {Promise<{ orphans: number, removed: number, bytes: number, freed: string }>} result
   */
  async sweepOrphanCheckpoints(apply = false) {
    const live = new Set()
    try {
      const controller = this.#service('sessionController')
      const value = await controller?.list?.({})
      for (const item of Array.isArray(value?.items) ? value.items : []) {
        if (typeof item?.sessionId === 'string') live.add(item.sessionId)
      }
    } catch (error) {
      // Without a trustworthy live set, doing nothing is the only safe answer: every
      // directory would look like an orphan and the sweep would delete everything.
      this.log('could not list live sessions; refusing to sweep', error)
      throw new Error('could not list live sessions, so the orphan sweep was refused')
    }
    const result = await this.store.sweepOrphans({ liveSessionIds: live, apply })
    return {
      orphans: result.orphans.length,
      removed: result.removed,
      bytes: result.bytes,
      freed: formatBytes(result.bytes),
    }
  }

  /**
   * Delete projection-cache files whose session log is gone.
   *
   * Unlike `sweepOrphanCheckpoints` this does not consult a live-agent list:
   * the durable log under `sessions/` is the authority, and a cold session
   * legitimately has no running agent. A cache is only orphaned when that log
   * is absent, so an idle-but-real session is never touched.
   *
   * @param {boolean} [apply] delete for real; false only reports
   */
  async sweepGhostCaches(apply = false) {
    const result = await sweepGhostCaches(this.dshHome, { apply })
    return {
      scanned: result.scanned,
      orphans: result.orphans.length,
      removed: result.removed.length,
      ids: result.orphans,
      bytes: result.bytes,
      freed: formatBytes(result.bytes),
    }
  }

  /**
   * Strip dead session ids from every array in `workspace.json`.
   *
   * `unarchiveSession()` only clears the archive flag, so an id can survive in
   * `pinnedSessionIds` or a workspace's `sessionIds` after its files are gone;
   * co-installed plugins then resolve a ghost. Dry run by default.
   *
   * @param {boolean} [apply] write for real; false only reports
   */
  async purgeRegistryGhosts(apply = false) {
    return purgeRegistryGhosts(this.dshHome, { apply })
  }

  /**
   * Aggregate counts for the memory summary.
   *
   * Every figure here answers a question a reader actually asks about their own
   * library: what is it made of (kind), where does it live (scope), how healthy is it
   * (state and score bands), what is it about (tags). A dashboard that shows numbers
   * nobody would act on is decoration; these five all imply a next action — a rule
   * count too high means maintenance is over-producing, a low score band means decay
   * is about to archive things, a lopsided tag means one topic is crowding the rest.
   *
   * @returns {Promise<any>} aggregates
   */
  async longTermStats() {
    // `this.memory` is the per-session MemoryLedger, NOT the long-term engine — that
    // one is assigned later as `this.longTerm`. Reading the wrong object is why every
    // figure came back zero while the list showed 55 rows: the ledger is empty by
    // design, so the summary was honestly reporting an empty library that the panel
    // next to it was simultaneously disproving.
    const engine = this.longTerm
    if (!engine?.list) {
      return { total: 0, active: 0, archived: 0, kind: {}, scope: {}, privacy: {}, bands: { high: 0, mid: 0, low: 0 }, tags: [] }
    }
    const rows = await engine.list({ scope: 'all' })
    const active = rows.filter(row => row.archived !== true)

    /** @param {any[]} list @param {(row: any) => string} key @returns {Record<string, number>} */
    const tally = (list, key) => {
      const out = {}
      for (const row of list) {
        const value = key(row)
        out[value] = (out[value] ?? 0) + 1
      }
      return out
    }

    // Score bands match the engine's own thresholds so the chart and the behaviour
    // agree: >=0.6 is comfortably alive, 0.45-0.6 is approaching the compress line,
    // <0.45 is at or below it and is what maintenance will compress next.
    const bands = { high: 0, mid: 0, low: 0 }
    for (const row of active) {
      const score = Number(row.score ?? 0)
      if (score >= 0.6) bands.high += 1
      else if (score >= 0.45) bands.mid += 1
      else bands.low += 1
    }

    const tags = Object.entries(tally(active, row => (Array.isArray(row.tags) && row.tags[0]) || '未分类'))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tag, count]) => ({ tag, count }))

    return {
      total: rows.length,
      active: active.length,
      archived: rows.length - active.length,
      kind: tally(rows, row => row.kind ?? 'fact'),
      scope: tally(rows, row => row.scope ?? 'workspace'),
      privacy: tally(rows, row => row.privacy ?? 'internal'),
      bands,
      tags,
    }
  }

  /**
   * Every model this Host can actually call, for the extraction picker.
   *
   * Read from the `llm` service, not from configuration. The picker used to render
   * `config.memoryModels` — a list supplied by the bundle patch — so a profile with no
   * patch entry for this bundle offered only "off" and "use current" and no real
   * models, even though the user had several providers configured and working in
   * Settings → 模型. What can be called is the llm service's answer to give; a config
   * file only says what someone once wrote down.
   *
   * @returns {Promise<Array<{ provider: string, model: string, label: string }>>} models
   */
  async longTermModels() {
    const llm = this.ctx.get?.('llm')
    if (!llm) return []
    const out = []
    let providers = []
    try {
      providers = await llm.listProviders?.() ?? []
    } catch (error) {
      this.log('could not list llm providers', error)
      return []
    }
    for (const provider of providers) {
      const id = provider?.id
      if (typeof id !== 'string' || !id) continue
      let models = []
      try {
        models = await llm.listModels?.(id) ?? []
      } catch (error) {
        // One provider failing to advertise must not empty the whole picker.
        this.log(`could not list models for ${id}`, error)
        continue
      }
      for (const model of models) {
        const modelId = model?.id
        if (typeof modelId !== 'string' || !modelId) continue
        out.push({
          provider: id,
          model: modelId,
          label: `${provider?.name ?? id} · ${model?.name ?? modelId}`,
        })
      }
    }
    return out
  }

  /**
   * Sessions the Host hides from the sidebar but `@` still offers.
   *
   * @returns {Promise<object[]>} hidden rows
   */
  async listHiddenSessions() {
    const registry = await this.#registry()
    const registeredIds = registrySessionIds(registry)
    const current = this.#currentSessionId()
    return hiddenSessions(this.dshHome, {
      archivedIds: await this.#archivedIds(),
      registeredIds,
      currentSessionId: current,
    })
  }

  /**
   * Preview hidden-session cleanup (read-only).
   *
   * @param {{ sessionIds?: string[] }} [options] explicit selection
   * @returns {Promise<object>} preview
   */
  async previewHiddenSweep(options = {}) {
    const hidden = await this.listHiddenSessions()
    return sweepHidden({
      dshHome: this.dshHome,
      hidden,
      selectedIds: normalizeSessionSelection(options.sessionIds) ?? hidden.map(row => row.sessionId),
      apply: false,
    })
  }

  /**
   * Delete explicitly selected hidden sessions.
   *
   * Re-scans the hidden set at apply time and intersects the selection with it,
   * so a stale or forged id cannot reach the delete path. Running sessions are
   * vetoed; each id goes through the same single-session delete used by the
   * manual UI (registry marks, caches, memory, undo bundles).
   *
   * @param {{ sessionIds?: string[] }} [options] explicit selection
   * @returns {Promise<object>} what was removed
   */
  async sweepHiddenSessions(options = {}) {
    const hidden = await this.listHiddenSessions()
    const running = new Set()
    try {
      const controller = this.#service('sessionController')
      const value = await controller.list({})
      for (const item of Array.isArray(value?.items) ? value.items : []) {
        if (item?.running === true) running.add(item.sessionId)
      }
    } catch (error) {
      this.log('could not read running sessions before the hidden sweep', error)
      throw new Error('cannot clean hidden sessions while the session list is unavailable')
    }
    const safeHidden = hidden.filter(row => !running.has(row.sessionId))
    const requested = normalizeSessionSelection(options.sessionIds) ?? safeHidden.map(row => row.sessionId)

    // Rows dropped for being live must be REPORTED. Dropping them silently made
    // "I ticked three, confirmed, and nothing happened" indistinguishable from a
    // no-op: the sweep returned removed=0 failed=0 and the panel had nothing to
    // say. Whatever the caller selected and the sweep cannot honour is `skipped`.
    const hiddenIds = new Set(hidden.map(row => row.sessionId))
    const safeIds = new Set(safeHidden.map(row => row.sessionId))
    const skipped = requested
      .filter(id => typeof id === 'string' && id && !safeIds.has(id))
      .map(id => ({
        sessionId: id,
        // `hiddenSessions()` lists from disk and knows nothing about liveness, so
        // a live row is absent from `hidden` as well. Liveness is decided by the
        // controller set, which is authoritative; only fall back to "gone" when
        // the controller did not report it either.
        reason: running.has(id)
          ? 'its turn is still running (close or stop it first)'
          : hiddenIds.has(id)
            ? 'it is no longer deletable in this pass'
            : 'it is no longer offered by the hidden-session list',
      }))

    // Subagent descendants removed alongside a selected row, reported separately
    // so the panel can say "cleaned 1, plus 2 subagents".
    const removedSubagents = []

    const result = await sweepHidden({
      dshHome: this.dshHome,
      hidden: safeHidden,
      selectedIds: requested,
      apply: true,
      removeSession: async row => {
        // `cascade: true` deletes this row's OWN subagent descendants first and
        // the row last — "把子智能体和对话一起删掉". It never walks upward: a
        // subagent child has no children of its own, so selecting one still
        // deletes only that child, and the parent conversation it belongs to is
        // never touched. Deleting upward would destroy the user's real
        // conversation because a leftover child happened to be ticked.
        const removed = await this.deleteSession(row.sessionId, { cascade: true }).catch(error => {
          this.log(`hidden sweep could not delete ${row.sessionId}`, error)
          throw error
        })
        for (const child of removed?.removedSubagents ?? []) {
          removedSubagents.push({ sessionId: child.sessionId, parentSessionId: row.sessionId })
        }
      },
    })
    result.skipped = skipped
    result.removedSubagents = removedSubagents
    if (result.removed.length > 0) {
      try { this.ctx.emit?.('api-session/changed') } catch (error) { this.log('could not announce the hidden sweep', error) }
    }
    return result
  }

  /** @returns {Promise<any>} parsed workspace registry */
  async #registry() {
    try { return (await readJson(path.join(this.dshHome, 'storages', 'workspace.json'))) ?? {} } catch { return {} }
  }

  /** @returns {string|undefined} the live session this Host is serving, when known */
  #currentSessionId() {
    try {
      const agents = this.ctx.get?.('agents')
      const list = agents?.list?.() ?? []
      return list.length === 1 ? list[0].id : undefined
    } catch { return undefined }
  }

  /**
   * The set of archived session ids, read from the registry that owns them.
   *
   * Read from `workspace.json` rather than through a controller because the
   * controller offers archive/unarchive as WRITE operations and no read — and the
   * list endpoint this feeds does not project the flag, so a page built on it could
   * only ever show zero. This is the same file `#archive` ultimately writes through
   * the registry controller, so the two cannot disagree about what "archived" means.
   *
   * @returns {Promise<Set<string>>} archived ids
   */
  async #archivedIds() {
    try {
      const registry = await readJson(path.join(this.dshHome, 'storages', 'workspace.json'))
      const ids = registry?.global?.archivedSessionIds
      return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [])
    } catch (error) {
      // A missing or malformed registry means "nothing is known to be archived",
      // which renders as an empty page rather than an error — the archive list is
      // advisory and must never block the panel from loading.
      this.log('could not read the archived session marks', error)
      return new Set()
    }
  }

  /**
   * Call an archive/unarchive operation on whichever controller is mounted.
   *
   * The two candidate services take DIFFERENT argument shapes, and picking the wrong
   * one fails silently — which is why the Restore button appeared to do nothing:
   * `workspaceRegistry.unarchiveSession(sessionId)` takes the id directly, while
   * `workspaceController.unarchiveSession(request)` is a generated Remote that takes
   * a request OBJECT (`{ sessionId }`). Passing a bare string to the latter throws,
   * the throw was caught and logged, and the caller only saw `false`.
   *
   * Both shapes are attempted rather than guessed: try the plain argument first
   * (registry), then the request object (controller), and treat success as whichever
   * one resolves.
   *
   * @param {string} method archiveSession | unarchiveSession
   * @param {string} sessionId session
   * @param {any} [extra] extra options for the plain-argument shape
   * @returns {Promise<boolean>} whether it took effect
   */
  async #sessionFlag(method, sessionId, extra) {
    const controllers = [this.#service('workspaceRegistry'), this.#service('workspaceController')]
    for (const controller of controllers) {
      if (!controller || typeof controller[method] !== 'function') continue
      // Registry shape: (sessionId, options). Controller shape: ({ sessionId, ... }).
      for (const args of [[sessionId, extra].filter(Boolean), [{ sessionId, ...(extra ?? {}) }]]) {
        try {
          await controller[method](...args)
          return true
        } catch (error) {
          this.log(`${method} attempt failed with ${args.length} argument(s)`, error)
        }
      }
    }
    return false
  }

  /** @param {string} sessionId session @param {boolean} stop stop its running work */
  async #archive(sessionId, stop) {
    return this.#sessionFlag('archiveSession', sessionId, { stopActivity: stop === true })
  }

  /** @param {string} sessionId session */
  async #unarchive(sessionId) {
    return this.#sessionFlag('unarchiveSession', sessionId)
  }

  /**
   * Put a newly created empty session into the workspace that owns its cwd.
   *
   * `sessionController.create({ cwd })` records the directory in the session
   * header but does not add the id to `workspaceRegistry`. Without this the
   * sidebar files the new session under Ungrouped and the composer treats it
   * as having no workspace selected.
   *
   * @param {string} sessionId new session id
   * @param {string} cwd session working directory
   * @returns {Promise<boolean>} whether it was attached
   */
  async #attachToWorkspace(sessionId, cwd) {
    if (!sessionId || !cwd) return false
    const registry = this.#service('workspaceRegistry')
    if (!registry || typeof registry.list !== 'function') return false
    const key = value => {
      const resolved = path.resolve(String(value ?? ''))
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved
    }
    try {
      const target = key(await fs.realpath(cwd).catch(() => path.resolve(cwd)))
      for (const workspace of registry.list()) {
        const candidate = key(await fs.realpath(workspace.path).catch(() => path.resolve(workspace.path)))
        if (candidate !== target) continue
        if (typeof workspace.attachSession === 'function') await workspace.attachSession(sessionId)
        return true
      }
    } catch (error) {
      this.log(`could not attach ${sessionId} to its workspace`, error)
    }
    return false
  }

  /**
   * Every on-disk directory that holds this session's log, whatever workspace
   * folder the persistence backend chose.
   *
   * @param {string} sessionId session
   * @returns {Promise<string[]>} directories
   */
  async #sessionDirs(sessionId) {
    const root = path.join(this.dshHome, 'sessions')
    let entries = []
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch {
      return []
    }
    const out = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const candidate = path.join(root, entry.name, sessionId)
      try {
        const info = await fs.stat(candidate)
        if (info.isDirectory()) out.push(candidate)
      } catch {
        continue
      }
    }
    return out
  }
}

/**
 * @param {any} checkpoint stored record
 * @returns {any} client-facing summary
 */
function decorateCheckpoint(checkpoint) {
  return {
    id: checkpoint.id,
    sessionId: checkpoint.sessionId,
    seq: checkpoint.seq,
    turn: checkpoint.turn,
    kind: checkpoint.kind,
    label: checkpoint.label,
    createdAt: checkpoint.createdAt,
    locked: checkpoint.locked === true,
    files: checkpoint.files,
    bytes: checkpoint.bytes,
    totalBytes: checkpoint.totalBytes,
    size: formatBytes(checkpoint.bytes),
    treeSize: formatBytes(checkpoint.totalBytes),
    temporary: Boolean(checkpoint.expiresAt),
    expiresAt: checkpoint.expiresAt ?? null,
    skipped: checkpoint.skipped ?? 0,
    // Inherited snapshots came from the parent session by a rewind, and they are
    // EXEMPT from this session's keep-budget. The UI has to know that: without the
    // flag it cannot explain why a session with a budget of 10 shows sixteen rows,
    // which reads as a prune bug rather than as the intended behaviour. This field
    // was silently dropped by this whitelist — every field not listed here never
    // reaches the browser.
    inheritedFrom: checkpoint.inheritedFrom ?? null,
  }
}

/** @param {any} config plugin config @returns {{ keep: number, maxFileBytes?: number, maxFiles?: number }} limits */
function limitsFrom(config) {
  return {
    keep: typeof config?.keep === 'number' ? config.keep : 10,
    maxFileBytes: typeof config?.maxFileBytes === 'number' ? config.maxFileBytes : undefined,
    maxFiles: typeof config?.maxFiles === 'number' ? config.maxFiles : undefined,
  }
}

/** @param {readonly any[]} events durable events @returns {string | undefined} title */
function titleOf(events) {
  let title
  for (const event of events) {
    if (event?.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title
  }
  return title
}

/** @param {any} projections projection hints @returns {string | undefined} title */
function titleFromProjections(projections) {
  const values = projections?.values
  if (!values || typeof values !== 'object') return undefined
  const candidate = values.title ?? values['session/title']
  return typeof candidate === 'string' ? candidate : undefined
}

/**
 * Every subagent descendant of `rootId`, deepest first — a child always before
 * its parent, so the result can be used directly as a delete order.
 *
 * Only `origin === 'subagent'` establishes identity. A `parentSessionId` alone
 * does not: every rewind, message delete, and segment delete forks the
 * conversation and retires the original, so the session the user is actually in
 * carries a parent too and must never be swept into a cascade
 * (docs/pitfalls.md #48).
 *
 * The `seen` set makes the walk cycle-safe. A corrupt or hand-edited list could
 * claim A's parent is B while B's parent is A (or a session its own parent);
 * that must terminate instead of recursing forever.
 *
 * @param {readonly any[]} items SessionSummary list
 * @param {string} rootId session to start from
 * @returns {string[]} descendant session ids, deepest first, without duplicates
 */
function subagentDescendants(items, rootId) {
  const childrenOf = new Map()
  for (const item of items) {
    if (!item || item.origin !== 'subagent' || typeof item.sessionId !== 'string') continue
    const parent = typeof item.parentSessionId === 'string' ? item.parentSessionId : undefined
    if (!parent) continue
    const siblings = childrenOf.get(parent)
    if (siblings) siblings.push(item.sessionId)
    else childrenOf.set(parent, [item.sessionId])
  }
  const out = []
  const seen = new Set([rootId])
  const visit = id => {
    for (const child of childrenOf.get(id) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      visit(child)
      out.push(child)
    }
  }
  visit(rootId)
  return out
}

/**
 * Refusal for a session that is still running; the message matches the one the
 * service has always thrown, and `sessionId` names the session that has to stop
 * when it is a subagent rather than the requested one.
 *
 * @param {string} sessionId session that is still running
 * @returns {Error} refusal carrying `code: 'session-running'`
 */
function sessionRunningError(sessionId) {
  const error = new Error('this session is running; stop it before deleting')
  error.code = 'session-running'
  error.sessionId = sessionId
  return error
}

/**
 * Refuse an in-place conversation edit while a turn is still open: appending a
 * surface marker mid-turn would race the running agent's own reply.
 *
 * @param {string} sessionId session
 * @returns {Error} refusal carrying `code: 'session-running'`
 */
function busyError(sessionId) {
  const error = new Error('this session is running; stop it before editing or rewinding')
  error.code = 'session-running'
  error.sessionId = sessionId
  return error
}

/**
 * @param {readonly any[]} events durable events
 * @returns {boolean} whether the log ends inside an unfinished turn
 */
function hasOpenTurn(events) {
  let open = false
  for (const event of events) {
    if (event?.type === 'turn/start') open = true
    else if (event?.type === 'turn/end') open = false
  }
  return open
}

/** @param {readonly any[]} events durable events @returns {number} last seq */
function lastSeqOf(events) {
  let seq = 0
  for (const event of events) if (typeof event?.seq === 'number') seq = Math.max(seq, event.seq)
  return seq
}

/** @param {readonly any[]} events durable events @returns {number | undefined} last turn */
function lastTurnOf(events) {
  let turn
  for (const event of events) if (typeof event?.data?.turn === 'number') turn = event.data.turn
  return turn
}

/** @param {readonly any[]} events durable events @returns {number | undefined} last finished turn */
function lastCompletedTurn(events) {
  let turn
  for (const event of events) {
    if (event?.type === 'turn/end' && typeof event.data?.turn === 'number') turn = event.data.turn
  }
  return turn ?? lastTurnOf(events)
}

/** @param {readonly any[]} events durable events @param {string} messageId target @returns {{ seq: number, turn?: number, role?: string } | undefined} match */
function findMessage(events, messageId) {
  for (const event of events) {
    if (typeof event?.seq !== 'number') continue
    let id
    if (event.type === 'assistant/message') id = event.data?.message?.id
    else if (event.type === 'user/message') id = event.data?.id
    if (id !== messageId) continue
    const turn = typeof event.data?.turn === 'number' ? event.data.turn : turnOfSeq(events, event.seq)
    return { seq: event.seq, turn, role: event.type === 'assistant/message' ? 'assistant' : 'user' }
  }
  return undefined
}

/**
 * The most recent turn that a user prompt started.
 *
 * Used when the caller cannot name a turn — the chat row may hand over a
 * location object whose shape is not a stable contract. Walking the log is
 * cheaper and safer than guessing at that shape, and a turn with no user prompt
 * (goal round, schedule) is skipped because there is nothing to edit.
 *
 * @param {readonly any[]} events durable events
 * @returns {number | undefined} the turn number, when one exists
 */
function lastUserTurn(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    // `isUserPromptEvent` rather than a hand-rolled source check: a rewind
    // marker appended by an in-place rewind (dsh-purge) is a `user/message`
    // with `source.kind === 'user'` and empty content, and counting it moved
    // "the last turn the user asked for" one turn too late.
    if (!isUserPromptEvent(event)) continue
    const turn = typeof event.data?.turn === 'number' ? event.data.turn : turnOfSeq(events, event.seq)
    if (typeof turn === 'number' && Number.isFinite(turn)) return turn
  }
  return undefined
}

/**
 * Find the prompt that started a turn, with its text.
 *
 * Only a user-authored message counts. A turn can also be started by a goal
 * round, a schedule, or a subagent notice, and those have no prompt to resend —
 * returning undefined lets the caller say so instead of sending the wrong text.
 *
 * @param {readonly any[]} events durable events
 * @param {number} turn turn number
 * @returns {{ seq: number, text: string } | undefined} the prompt, or undefined
 */
function promptOfTurn(events, turn) {
  let started = false
  for (const event of events) {
    if (typeof event?.seq !== 'number') continue
    if (event.type === 'turn/start') {
      started = typeof event.data?.turn === 'number' && event.data.turn === turn
      continue
    }
    // The prompt is the first user-authored message inside the turn; anything
    // else in the turn means this turn was not started by the user.
    if (!started) continue
    if (event.type === 'step/end' || event.type === 'turn/end' || event.type === 'turn/start') return undefined
    // A surface-shadow marker sits inside the turn it hides, not outside it, so
    // it must be skipped here rather than treated as the prompt (or as proof
    // that the turn has no prompt).
    if (isSurfaceShadow(event)) continue
    if (!isUserPromptEvent(event)) continue
    return { seq: event.seq, text: contentText(event.data?.content) }
  }
  return undefined
}

/**
 * @param {unknown} content message content blocks
 * @returns {string} the plain text of a message
 */
function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/**
 * @param {readonly any[]} events durable events
 * @param {number} seq exclusive bound
 * @returns {number | undefined} sequence of the closest earlier user prompt
 */
function previousUserSeq(events, seq) {
  let found
  for (const event of events) {
    if (typeof event?.seq !== 'number' || event.seq >= seq) break
    // Same exclusion as `lastUserTurn`: an empty rewind marker is not a prompt,
    // and returning its seq cuts the conversation in the wrong place.
    if (!isUserPromptEvent(event)) continue
    found = event.seq
  }
  return found
}

/**
 * Resolve the exact boundary of a conversation rollback.
 *
 * `fork()` takes an inclusive existing seq. For an assistant message that seq is
 * the message itself (keeping that turn). For a user prompt it is the message
 * BEFORE the prompt, so rolling back to a user message means "before this turn"
 * and never keeps that turn's prompt, reply, memory, or files.
 *
 * @param {{ events: any[] }} inspection durable events
 * @param {{ messageId?: string, seq?: number, turn?: number }} input target selector
 * @returns {{ targetSeq: number, targetTurn?: number, targetRole: 'user' | 'assistant', forkSeq?: number, boundarySeq: number, restoreTurn?: number }}
 */
function resolveRollbackTarget(inspection, { messageId, seq, turn } = {}) {
  const events = visibleEvents(inspection.events)
  let targetSeq = Number.isFinite(seq) ? Number(seq) : undefined
  let targetTurn = Number.isFinite(turn) ? Number(turn) : undefined
  if (targetSeq === undefined && typeof messageId === 'string') {
    const found = findMessage(events, messageId)
    if (!found) throw new Error('that message is not part of this session')
    targetSeq = found.seq
    targetTurn = found.turn
  }
  if (targetSeq === undefined) targetSeq = lastSeqOf(events)
  if (targetTurn === undefined) targetTurn = turnOfSeq(events, targetSeq)
  const targetEvent = events.find(event => event.seq === targetSeq)
  if (!targetEvent) throw new Error('that message is not part of this session')
  const targetRole = isUserPromptEvent(targetEvent) ? 'user' : 'assistant'
  // `keepThroughSeq` is the last ACTIVE conversation message that survives,
  // not a raw event prefix: in-place rewinds are replayed through the surface
  // fold so an already-shadowed message can never be a cut target.
  const keepThroughSeq = targetRole === 'user' ? previousMessageSeq(events, targetSeq) : targetSeq
  const boundarySeq = keepThroughSeq ?? -1
  // A snapshot describes the tree *after* its turn. Rewinding to a reply keeps
  // that turn's work; rewinding to the prompt means the state after the previous one.
  const restoreTurn = targetRole === 'user' ? (targetTurn ?? 1) - 1 : targetTurn
  return { targetSeq, targetTurn, targetRole, forkSeq: keepThroughSeq, keepThroughSeq, boundarySeq, restoreTurn }
}

/**
 * @param {readonly any[]} events durable events
 * @param {number} seq exclusive bound
 * @returns {number | undefined} sequence of the closest earlier conversation message
 */
function previousMessageSeq(events, seq) {
  let found
  for (const event of events) {
    if (typeof event?.seq !== 'number' || event.seq >= seq) break
    if (!isConversationMessage(event)) continue
    found = event.seq
  }
  return found
}

/**
 * Is this event a real turn message rather than harness plumbing?
 *
 * Compaction is append-only, so the log keeps the summarized events and then
 * adds a synthetic `user/message` carrying `source.kind === 'compact-checkpoint'`
 * plus a `surfaceOp` that replaces the summarized range. Treating that node as
 * a conversation message puts a cut point in the wrong place, so it — and any
 * other non-user source — is excluded here.
 *
 * The same reasoning covers an in-place rewind marker (`dsh-purge`): it is
 * another `user/message` whose body is empty and whose purpose is a
 * `surfaceOp: replace`. Both are handled by `isUserPromptEvent`.
 *
 * @param {any} event durable event
 * @returns {boolean} whether the event is a user prompt or an assistant reply
 */
function isConversationMessage(event) {
  if (event?.type === 'assistant/message') return true
  return isUserPromptEvent(event)
}

/** @param {readonly any[]} events durable events @param {number} seq target @returns {number | undefined} turn */
function turnOfSeq(events, seq) {
  let turn
  for (const event of events) {
    if (typeof event?.seq === 'number' && event.seq > seq) break
    if (typeof event?.data?.turn === 'number') turn = event.data.turn
  }
  return turn
}

/**
 * Normalise an operator's explicit session selection.
 *
 * `undefined` / `null` means "the caller did not select" and keeps the legacy
 * all-archived behaviour. An array means "exactly these", including the empty
 * array (a deliberate no-op, never a silent fall back to everything).
 *
 * @param {unknown} value raw input
 * @returns {string[] | null} de-duplicated ids, or null when there is no selection
 */
function normalizeSessionSelection(value) {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value)) return null
  const MAX_SELECTION = 5000
  const ids = [...new Set(value.filter(id => typeof id === 'string' && id.length > 0))]
  if (ids.length > MAX_SELECTION) {
    throw new Error(`cannot select more than ${MAX_SELECTION} sessions at once (asked for ${ids.length})`)
  }
  return ids
}

/** @param {unknown} error value @returns {string} message */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {unknown} value candidate
 * @param {number} fallback default
 * @returns {number} number
 */
function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export { UNDO_TTL_MS, asString }
