# Changelog

Release notes are also mirrored at the top of [README.md](README.md) and
[README.zh.md](README.zh.md); older releases (1.6.0 and earlier) are recorded
there.

## 1.7.0 — 2026-12-23

### Changed

- **UI entry migration**: edit / rewind conversation / rewind conversation + files
  now register on the official `conversation.chat.user-actions` list slot of
  DSH 0.3.0-rc.4 (after the built-in copy button, owner props `{ messageId }`).
  The shipped `conversation.chat.node` `user` bubble renderer is untouched.
  Assistant messages keep only **Delete this turn**.
- **In-place rewind/edit/delete**: rollback, editTurn, deleteMessage,
  deleteSegment, and resendTurn now shadow the active-surface tail with an
  in-session `surfaceOp replace`. They no longer fork a child session, create a
  new session, archive the source, or copy memory/snapshots. The raw log stays
  append-only for audit.
- **Default rollback is conversation-only**: `rollback` defaults to
  `restoreFiles: false` — conversation and session memory after the boundary are
  hidden in place, workspace files are never touched, and no undo bundle is
  created. Explicit `restoreFiles: true` still previews the changed files and
  keeps a 10-minute file + memory undo bundle.
- **Compact confirmation bars and diff-only preview**: rewind/edit confirmations
  render as a centered narrow bar; the file-restore preview lists only files
  that actually changed relative to the target snapshot.

### Added

- **Edit and resend from the user message**: `editTurn` fills the composer via
  `inputActions.setDraft` (minimal dialog fallback), cuts the old turn in the
  SAME session, sends the edited text, and clears the composer after success.
  Workspace files are untouched; memory after the turn is trimmed.
- **Snapshot governance**: automatic checkpoints are skipped when the workspace
  file tree is unchanged, avoiding per-turn snapshot growth; manual and
  rollback-protection checkpoints still record.
- **0.2.x slot capability detection**: when `conversation.chat.user-actions` is
  not declared, all four actions fall back to `assistant-actions`.
- Running/streaming guard disables dangerous actions with an explanation;
  `title` / `aria-label`, focus-visible styling, touch-friendly targets, and
  complete en/zh copy; read-only `checkpointPaths()` on `CheckpointStore`.

### Compatibility

- Snapshot format, undo bundle format, `storages/dsh-session-suite` layout, and
  `resendTurn` / `resendTurn.preview` actions remain compatible. Undo bundles
  record `restoreFiles` so conversation-only undo never writes to the workspace;
  old bundles without the field keep their previous file-restoring behaviour.

### Verification

- Full suite 70/70, `check-locale.mjs` parity clean, dark-mode 4/4,
  wording contract 4/4, runtime slot wiring 7/7. Live DSH 0.3.0-rc.4 UI
  verified in-place edit, conversation-only rollback, rollback + files, delete
  turn, interrupted-turn edit, and unchanged-tree snapshot skipping.