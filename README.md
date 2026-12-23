# dsh-session-suite

## 1.7.0: user-message actions, in-place rewind/edit/delete

Moved the primary action row from assistant messages to the user message, using
the official `conversation.chat.user-actions` list slot declared by
`@deepseek-ai/dsh-client-ui-chat` in DSH 0.3.0-rc.4 (rendered after the built-in
copy button, owner props `{ messageId }`). The shipped `conversation.chat.node`
`user` bubble renderer is untouched. On 0.2.x hosts without that slot, the
actions fall back to `assistant-actions` via slot-capability detection.

| Action | Where it lives | What it does |
|---|---|---|
| **Edit this message** (pencil) | User message action row | Fills the composer with that prompt; confirming cuts the old turn in the SAME session and sends the edited text. Falls back to a minimal edit dialog if the host cannot fill the composer. |
| **Rewind conversation** (↺) | User message action row | **Default**: cuts in place before this turn and trims session memory after it. No new session, no archive, workspace files are never touched. |
| **Rewind conversation + files** (↺ + document) | User message action row | Explicit second action: previews the files that actually changed, requires a second confirmation, then cuts in place and restores files too. File and memory restore can be undone for 10 minutes. |
| **Delete this turn** (🗑) | Assistant action row | Removes the turn in place without touching files. No duplicate edit/rewind buttons remain under assistant messages. |

Rollback, edit, and delete now shadow the active-surface tail with an in-session
`surfaceOp replace`: no fork, no new session, and no source-session archive.
The raw log remains append-only for audit. `rollback` takes `restoreFiles`
(default `false`); conversation-only rollback creates no undo bundle, while an
explicit file restore keeps a 10-minute undo bundle. A successful edit clears
the composer so the edited text cannot be sent twice. Dangerous actions are
disabled with a hint while the session is running or streaming, and every action
carries `title` / `aria-label`. Automatic snapshots are skipped when the file
tree is unchanged.

Full suite 70/70, dark-mode 4/4, locale parity clean.

## 1.6.0: removed the skill layer + skeuomorphic panel

Removed the skill layer after an independent reviewer found it never injected
anything into a real prompt (zero call sites; session logs showed 0 skill
injections vs 365 memory injections). Skill code, tools, API actions, panel
section and tests removed. The 43 skill data records on disk were NOT deleted.

Panel visuals rebuilt with reference to pudge-ui / astro-skeuomorphism-theme /
input-knob / dsh-ui-liquid-glass: mechanical counters, drawer cards, glass keys
with press travel, powered tabs. CSS only, colours via verified theme tokens.

Full suite 66/66, dark-mode 4/4.


**By [heixiua](https://github.com/heixiua)** · [github.com/heixiua/dsh-session-suite](https://github.com/heixiua/dsh-session-suite) · MIT
· npm: [`@heixui/dsh-session-suite`](https://www.npmjs.com/package/@heixui/dsh-session-suite)

Session checkpoints for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH): rewind a
conversation *together with the workspace files and the session memory it produced*, delete sessions for good,
share a conversation as an image or a self-contained page — and keep a **long-term memory** that survives across
sessions and workspaces.

It is a DSH bundle (Host + Web Client) built against the desktop profile, and it deliberately targets the
interaction pattern of Trae's session actions.

| Capability | Where it lives |
|---|---|
| Rewind conversation to a user message (conversation + memory only) | ↺ button on every user message, inline confirm bar above the composer |
| Rewind conversation + files (explicit second confirmation) | ↺ + document button on every user message; preview lists snapshot and paths |
| Edit and resend a user message (in place) | Pencil button on every user message; composer refill + confirm bar |
| Delete one turn (conversation + memory only) | 🗑 button on the assistant turn tail |
| Delete a chosen run of turns | Session menu → **Delete part of the conversation**, with a turn picker |
| Delete a session permanently | Session menu → **Delete session** (confirmation dialog) |
| Share a chosen range | Session menu → **Share**: pick turns, then Image / Web page / Markdown / JSON / copy text |
| Snapshot management | Session menu → **Session snapshots**, and Settings → **Session snapshots** |
| Long-term memory (global + per-workspace) | Settings → **Long-term memory**; `【记住：…】`; the `memory` tool |
| Use WorkBuddy / Trae credits as models | **not this bundle** — see [Using WorkBuddy and Trae credits](docs/credits.md) |

### Long-term memory

Two isolated stores (`global` and per-`workspace`), a four-factor importance score
(frequency · recency · affect · uniqueness), dynamic decay with a cold archive, similarity clustering with
summary compression, and rule abstraction from repeated tags.

The part that matters most: **nothing is stored implicitly without your consent.** After each turn a cheap model
call proposes durable facts, they queue in the settings page, and only *Keep* writes them. Explicit
`【记住：…】` / `【新增全局记忆：…】` instructions skip the queue and write immediately.

Full detail — scoring formula, thresholds, lifecycle, commands, storage layout — in
[docs/long-term-memory.md](docs/long-term-memory.md).


### What each destructive action touches

| Action | Conversation | Memory | Workspace files |
|---|---|---|---|
| Rewind conversation (↺) | cut just before the chosen user message | trimmed to that boundary | **untouched** |
| Rewind conversation + files | cut just before the chosen user message | trimmed to that boundary | **restored** to the named snapshot (second confirmation) |
| Edit and resend (pencil) | cut the old turn in place, send edited prompt | trimmed to that boundary | untouched |
| Delete a turn (🗑) | the prompt, the reply, and the steps between them | trimmed to that point | untouched |
| Delete part of the conversation | cut at the first selected turn (its prompt included) | trimmed to that point | untouched |
| Delete session | removed from disk | removed | untouched (the folder stays) |

Only the explicit "rewind conversation + files" puts files back; every other action leaves the working tree exactly as it is. The session log stays append-only; "cut" shadows the old tail with an in-session `surfaceOp replace`, without deleting the raw log, forking a session, or archiving the source.

### Sharing

The share dialog lists every turn with its prompt and a preview of the answer. Everything is selected by default;
untick what should stay out. Then choose an output:

* **Image** — a PNG of the selected turns, drawn on a canvas (no other library involved);
* **Web page** — one self-contained HTML file with inline CSS, light/dark aware, printable to PDF;
* **Markdown** / **JSON** — for pasting into an issue or feeding another tool;
* **Copy text** — the plain transcript on the clipboard.

Both rich formats render the model's Markdown instead of echoing it: headings, bold/italic, inline code, fenced
code blocks, ordered and bulleted lists, block quotes, pipe tables, and links. The Host parses the log once into
blocks with inline runs (`lib/markdown.js`), the HTML renderer emits markup from those blocks, and the browser draws
the very same blocks on a canvas — so the page and the image never disagree.

Screenshots travel with the export. Attachments live outside the session log, so the Host resolves them
(`attachments.imageHostPath`) and inlines them as data URLs under a bounded budget, which keeps the page a single
portable file. In the image they are drawn at full card width (height-capped, aspect preserved); in the HTML page
each screenshot is a button that opens a built-in viewer at native resolution — the page carries a small inline
script and no external request.

A raster image cannot contain clickable images: if opening a screenshot at full size matters, share the HTML file
rather than the PNG. Nothing in the export depends on a network request either way.

### What an export contains

A session log is mostly plumbing: runtime context, the skill catalog, time samples, subagent relays, tool calls,
and the narration a model writes between tools. None of that is the conversation:

* only `source.kind === "user"` messages count as prompts — everything else in a user-role event is dropped;
* **Final answers only** (the default) keeps your prompt plus the closing reply of each turn;
* untick it to export every assistant step, including the narration around tool calls;
* tool results never appear in the rich exports, and Markdown/JSON follow the same curation.

Consecutive assistant steps of one turn merge into a single card, and steps with no prose are dropped rather than
exported as empty `Assistant` labels.

A public share link would need a server holding the conversation; the web page file is the portable equivalent, so
that is what this bundle produces instead of minting URLs that would only work on this machine.

## Install

From npm:

```bash
dsh plugin --profile desktop install @heixui/dsh-session-suite
```

> The published package is scoped because the unscoped name `dsh-session-suite`
> belongs to a different project on npm (`chc-1986/dsh-session-suite`), not to
> this one. The scope is only the npm package identity — the plugin id, the
> storage directory, and the bundle name remain `dsh-session-suite`, so data from
> earlier builds is still found.

From a checkout:

```bash
# from a checkout of this repository
dsh plugin --profile desktop install .   # or: pnpm add -D . inside the profile
```

Or let the running Harness install it (this is what `plugin_manager` does):

```js
// tool call
plugin_manager({ action: 'install_bundle', target: 'D:/path/to/dsh-session-suite' })
```

Install once, then reload the page. The bundle registers a single Host row (`session-suite`) whose patch lives in
`cordis.patch.yml`; the Client half is discovered from `package.json` → `dsh.client`.

## How a rewind works

DSH's session log is append-only and is the only source of truth, so a rewind cannot delete events. The suite
implements it as an atomic operation:

1. **Protect** — record a temporary *undo* bundle of the memory ledger (10-minute TTL). A pre-rollback
   workspace snapshot is captured only when `restoreFiles: true` was explicitly requested.
2. **Conversation** — `sessionController.fork({ sessionId, atSeq })` copies the exact event prefix into a new
   session (inclusive boundary, same `cwd`, same agent preset). For a **user message** target, `atSeq` is the
   message *before* that turn's prompt, so the prompt and its output are both dropped; for the first turn a
   fresh empty session is created instead.
3. **Files (opt-in)** — only with the explicit "conversation + files" confirmation: `rollback.preview` names
   the checkpoint and tracked paths first, then the recorded checkpoint is restored (changed files rewritten,
   files created afterwards removed, pre-session files never touched).
4. **Memory** — trim memory entries observed after the boundary sequence and carry the surviving entries into
   the child.
5. **Retire** — archive the source session (hidden from the sidebar, log kept) so nothing is destroyed.

`Undo` reverses the conversation, memory, and archived session; when files were restored, it also restores the
pre-rollback file snapshot. Conversation-only rewinds never write to the workspace, so their undo never does
either.

## Snapshots on disk

```
%DSH_HOME%/storages/dsh-session-suite/
  sessions/<sessionId>/index.json        # checkpoint records
  sessions/<sessionId>/manifests/*.json  # path -> {hash, size, mtime}
  sessions/<sessionId>/blobs/<ab>/<hash> # gzip-compressed file contents, content-addressed
  memory/<sessionId>.json                # per-session memory ledger
  memory/_global.json                    # cross-session long-term memory
  undo/<id>.json                         # rollback undo bundles
```

* **Incremental** — a manifest stores only tracked paths and hashes; identical content is stored once, and
  unchanged files are skipped using the previous manifest's `(size, mtime)` fingerprint.
* **Budget** — the newest 10 automatic checkpoints per session are kept; locked checkpoints never expire;
  temporary undo bundles live outside the budget and are swept after 10 minutes.
* **Ignore list** — `node_modules`, `.git`, caches, build output, logs, lockfiles, and binary files are never
  recorded; `config.ignore` adds your own patterns.
* **Limits** — files above 2 MiB and trees above 4000 files are skipped rather than slowing a turn down.

## Configuration

```yaml
- insert:
    - id: session-suite
      name: dsh-session-suite
      config:
        keep: 10               # automatic checkpoints kept per session
        autoCheckpoint: true   # capture one at the start of every turn
        maxFileBytes: 2097152
        maxFiles: 4000
        sweepIntervalMs: 300000
        ignore: []             # extra ignore patterns
```

## Layout

```
index.js            Host half: route registration, per-turn checkpoints, sweep timer
client.js           Client half: menu rows, message actions, banner, dialog, settings page
lib/api.js          Authenticated Fetch route (POST api/session-suite)
lib/service.js      Session operations: rollback, undo, delete, share, delete-message
lib/checkpoints.js  Content-addressed incremental snapshot store
lib/memory.js       Session memory ledger with rollback trimming
lib/share.js        Session log → Markdown / text / JSON projection
locale/{en,zh}.json Plugin Manager display metadata and strings
tools/              Self-tests and the pre-clean helper (not part of the bundle)
docs/               Requirements and API notes
```

## Tests

The self-tests exercise the engine and the orchestration against throwaway directories; they never touch the
real DSH home.

```bash
node tools/selftest.mjs                       # snapshots, ignore rules, restore, pruning
node tools/selftest-rollback.mjs              # default vs file rollback, preview, undo, delete-message, share
node tools/selftest-edit-turn.mjs             # editTurn branch, undo, failure rollback, API forwarding
node tools/selftest-user-actions.mjs          # runtime slot wiring, guard, composer edit, 0.2.x fallback
node tools/selftest-memory.mjs                # scoring, decay, clustering, rules
node tools/selftest-memory-scope.mjs          # model fallback chain, workspace isolation
node tools/selftest-workspace-registry.mjs    # workspace registry, automatic maintenance
node tools/selftest-compaction-boundaries.mjs # cut points survive a compaction
node tools/selftest-resolve-cwd.mjs           # an agent can find its own workspace
node tools/selftest-maintenance.mjs           # idle libraries skip, rules never duplicate
node tools/selftest-cluster-idempotence.mjs   # repeated passes never multiply rules or summaries
node tools/selftest-inherit.mjs               # a forked session keeps its snapshots
node tools/selftest-retrieval.mjs             # BM25, coverage and RRF primitives
node tools/selftest-wordlist.mjs              # longest-match CJK segmentation
node tools/selftest-factkeys.mjs              # fact-key canonicalisation and supersession
node tools/selftest-factkey-integration.mjs   # fact keys through remember and recall
node tools/selftest-injection.mjs             # how many memories get injected, and why not
node tools/selftest-explicit-writes.mjs       # a pipeline message is never obeyed as a user instruction
node tools/selftest-list-sessions.mjs         # a rewound session is still listed; subagents stay hidden
node tools/selftest-delete-cascade.mjs        # cascade delete order, and refuse-before-touching
node tools/selftest-memory-conflicts.mjs      # contradicting pairs are queued, never auto-resolved
node tools/selftest-pain-distill.mjs          # a failed turn becomes a lesson, bounded and deduped
node tools/selftest-p2p3-wiring.mjs           # every layer of both features is actually connected
node tools/selftest-surface-shadow.mjs        # an in-place rewind marker is never a user prompt
node tools/check-locale.mjs                   # every t() key exists in both dictionaries
```

Every one of these has been mutation-checked: a deliberate break of the
behaviour it names makes it fail. That is the only claim worth making about a
test — one that passes on broken code is documentation, not a guard.

`tools/ablate-word-route.mjs` answers a narrower question: does the third
retrieval route earn its place? It runs each probe twice against the *same*
store, once with the route and once without, so a shifted memory library cannot
confound the comparison:

```bash
node tools/ablate-word-route.mjs
```

The result is that the word route raises MRR on both the held-out and final sets
(0.491 → 0.561 and 0.612 → 0.683) while leaving recall@5 unchanged — better
ordering, no lost hits.

Retrieval quality is measured, not asserted. Three probes report the standard
metrics (recall@k, MRR, nDCG@k) instead of a pass/fail on the top hit:

```bash
node tools/probe-recall.mjs           # the six queries the rerank was tuned on
node tools/probe-recall-heldout.mjs   # seven unseen, everyday-worded queries
node tools/probe-recall-final.mjs     # ten queries written before the hybrid change
```

The three sets exist because one set cannot tell honest progress from
overfitting. `probe-recall.mjs` holds the queries the coverage rerank was tuned
against, so it proves only that the code fits its own training set;
`probe-recall-heldout.mjs` was written afterwards to expose that rerank's blind
spots, and `probe-recall-final.mjs` was written *before* the hybrid change and
never used to design it. All three rose when the hybrid landed, which is the
evidence that matters:

| query set | MRR before | MRR after | recall@5 before | recall@5 after |
|---|---|---|---|---|
| tuned (6) | 0.833 | **0.917** | — | — |
| held-out (7) | 0.339 | **0.600** | 0.714 | **0.857** |
| final (10) | 0.466 | **0.733** | 0.800 | **1.000** |

Ranking runs three lexical routes with different blind spots and fuses them by
rank, following the hybrid-retrieval design in chapter 3 of 《深入理解 AI Agent》:

| route | vocabulary | scored by | blind spot it covers |
|---|---|---|---|
| precise | character bigrams + ASCII words | BM25 | — |
| loose | single characters + ASCII words | IDF-weighted coverage | partial word overlap |
| word | words from a general Chinese dictionary | BM25 | over-matching across word boundaries |

The third route exists because character bigrams cannot tell 「车」 inside
「车站」 from 「车」 standing alone, so they match across word boundaries; a word
list fixes exactly that. It is weaker on anything outside the list — personal
names, code identifiers, new coinages — which is why it joins the fusion rather
than replacing a route. A third opinion only helps when it is wrong in different
places, and `tools/ablate-word-route.mjs` is what checks that it is.

The book fuses a dense route with a sparse one; recall runs offline and must stay
offline, so every route here is lexical.

That limit is worth stating plainly: no route crosses languages, so a query that
shares no character with a memory — 「checkpoint」 against 「快照」 — still scores
zero. The hybrid recovers ranking order among memories that are already
reachable; it cannot invent a match where no character is shared.

## What actually gets injected

`recallLimit` is a ceiling, not a quota. Filling it on every turn is how a weak
question drags six unrelated memories into the prompt and then asserts they are
relevant. The injected count steps down with the evidence — the full budget for a
strong match, fewer for a weaker one, and one entry when the question barely
matches anything. A question that matches nothing injects nothing.

A small resident layer runs alongside: the two most important memories ride along
regardless of the question. Without it, an ordinary follow-up like 「继续」 shares
no vocabulary with anything, a strict relevance filter would inject nothing at
all, and the feature would look broken rather than selective. Set
`residentLimit: 0` to turn it off.

Every candidate that is *not* injected is reported with the rule that dropped it
(`no-match` or `capacity`). A memory system that silently decides not to recall
something is indistinguishable from one that has forgotten it; naming the reason
is the difference between a black box and a debuggable feature.

The memory settings page has a **"What would this question recall?"** box that
shows this live: type a question, see which memories it pulls in, how many the
evidence justifies, and why each of the rest was left out. The dry run is
read-only (`touch: false`), so trying queries cannot re-rank your own library.

## Fact keys: the same fact, restated

Lexical similarity cannot see a value change. 「拼团还没开」 and 「拼团开了」 are
the same fact before and after, but they look unrelated; 「身高一米七」 and
「长胖到 55 公斤」 look alike but are different facts. Neither comparison can be
made from the text.

So an entry may carry a `subject.aspect` key — `她.身高`, `约定.见面地点`. Entries
sharing a key are the same fact, and only the newest is recalled; the older ones
are marked superseded, stay on disk, and are never deleted. Restating a superseded
fact revives that record rather than forking a second one.

Two rules keep it safe. A key that is too broad is **refused** rather than
trusted — a single-segment key like `身高` names a category, not a fact, so the
entry simply opts out of supersession. And a key must never contain the value:
`她.身高170` changes whenever the height does, so the two records never meet. An
absent key is harmless; a wrong key can retire a good memory.

## Contradictions: queued, not resolved

A fact key handles a value that changed. Most entries have no key — including
every extracted one — so a corrected belief is stored *next to* the belief it
corrects, and both can be injected into the same prompt. The model then picks one
by recency, which is a coin flip wearing a confident face.

The scan finds pairs that are lexically about the same thing (similarity in
`[0.4, 0.99)`) and take opposite stances: exactly one side negates or forbids.
Requiring *exactly* one keeps agreement pairs out — 「不要用 X」 and 「别用 X」 say
the same thing and are not a conflict — which is what keeps the queue short
enough to be worth opening.

**Stance is compared per clause, not per text.** Real memories are 100–300
characters and contain several clauses; measured on this library, 29 of 64 active
entries contain both a requirement and a negation, so "does this text forbid?"
has no answer for them. The first version bailed out on those texts and was blind
to 20 of 45 constructed contradictions. Splitting on sentence and clause
punctuation and comparing clause-by-clause lets a change in one clause be seen
while the rest of the memory is unchanged.

**A correction is never swallowed.** Above `duplicateSimilarity` (0.82) a write
reinforces the existing entry instead of storing a second one — correct for a
restatement, wrong for a correction. Flipping 必须→绝对不要 inside a 92-character
rule scores 0.879, so the corrected text used to be discarded and the old claim
reinforced: no error, no trace, the library confidently wrong. A near-duplicate
whose stance is opposite now inserts instead of reinforcing, and both sides stay
visible for the queue to settle.

It never picks a winner. "Same topic, opposite polarity" also describes a belief
that was retracted, a rule narrowed by a condition, and a plan versus what
actually happened; those three need a human. So the pair goes to a queue
(`memory` tool action `conflicts`), the user answers (`resolve` with a `winnerId`,
or no winner to keep both), and the loser is superseded — kept on disk for audit,
dropped from recall and injection — while the survivor is frozen so a later
automatic pass cannot retire it again. A dismissed pair is never re-asked.

While a pair is unresolved, neither side is clustered into a summary: joining
them would produce one memory that says 「必须…；绝不…」, which is strictly worse
than either side alone.

## Lessons from turns that went badly

The library stores lessons only when the model calls `remember` at the moment it
learns something — which is exactly when it is least likely, because a failing
turn is a turn spent recovering. The result is a library full of what worked and
silent about what did not.

So a turn that went badly is distilled automatically, from the turn's own event
log: no model call, no network, no tokens. A turn counts as painful only when a
human had to intervene (a correction cue in a user-authored message), the
assistant admitted its own mistake, or one tool failed repeatedly within the turn.
A single failed tool call is routine — measured on this project's own transcript,
179 failed tool results in one session, nearly all of them an `edit` refused for
not having read the file first — and distils nothing.

Lessons are deduplicated by **failure theme**, not by text: the same bug on two
days quotes a different path and a different id, so the sentences differ while the
lesson is identical. Same theme reinforces the existing entry and increments
`recurrences`, which is what makes a repeat visible. Because lesson tags are
exempt from capacity eviction, distilled lessons have their own ceiling
(`maxDistilledLessons`, default 12) and eviction there archives — it never
deletes. Hand-written lessons are not capped.

Two limits worth stating plainly. It cannot understand *why* something failed; it
can only notice that something did and quote the evidence (tool name, error
signature, the user's sentence). And the cue lists are deliberately narrow:
「不要用 X」 is a preference, not a complaint, and reading it as one would distil a
protected lesson out of every ordinary instruction.

## If your memory library was affected

Between 2026-11-04 and the fix in this version, a self-triggering bug made the
plugin obey its own instruction text: it scanned every message with
`role === 'user'` without checking `source.kind`, harness pipeline messages carry
that role, and this plugin's injected memory block ends with the literal example
`【记住：…】`. The plugin captured that placeholder and stored it as a memory, 154
times.

Three guards now prevent it, each with a regression test: only user-authored
messages are obeyed, placeholder-only captures are refused, and identical text
reinforces instead of appending. Real memories were never overwritten — the write
path never rewrites text — so they are recoverable from any pre-poisoning
snapshot, including the atomic write's leftover `.tmp` file:

```bash
node tools/repair-memory-store.mjs           # dry run: reports the plan
node tools/repair-memory-store.mjs --apply   # backs up first, then repairs
```

The repair backs the current store up under `memory/backups/` before writing
anything, and it never deletes real content.

`docs/pitfalls.md` collects every trap hit while building this bundle, each written
as symptom → root cause → fix. Read it before changing the snapshot, compaction,
memory, or export paths.

`docs/memory-architecture.md` maps the memory engine against the standard
two-layer agent-memory design, with measured numbers rather than claims — including
the parts that are deliberately not built and why.

## 1.5.0: tags canonicalised at one write point

The 118 memories had 49 distinct tags, but the root cause was NOT a missing
vocabulary — `tags.js` already had one. The real defect: it was only called on
the memory-host tool path. `api.js`, clustering, pain and legacy remember()
wrote raw tags, bypassing it.

Fix: normalise at the single write point, `MemoryEngine.remember()`:

- compute `canonicalTags = normalizeTags(input.tags)` once; both the entry and
  `inferTier()` use it;
- `comparable()` now folds fullwidth ASCII (`ＤＳＨ` → `dsh`), which previously
  split one tag into two;
- `selftest-tags-controlled.mjs` 7 checks lock in the contract (any caller is
  normalised, aliases never make a second tag, stopwords never stored, the
  vocabulary does not grow with writes).

Existing data needed no cleanup: all 49 tags are accepted by the vocabulary and
`migrate-tags.mjs` dry-runs 0 changes. They are valid low-frequency subjects,
not junk. The migration is kept as a dry-run safety net and was NOT executed.

Full suite 72/72.

## 1.4.1 hotfix: "skills.list failed" in the panel

1.4.0 showed `skills.list failed` and "no skills" even though the API returned
43 skills. Cause: `call()` already unwraps `{ok,data}` — it returns `data`
directly and throws on failure. SkillsSection copied another section's pattern
and checked `result.ok` / `result.data` a second time, which never exist on the
unwrapped data, so it reported failure and dropped all 43 skills.

Fix: SkillsSection uses `.then(data => setData(data))`. A regression test now
asserts the section contains no `result.ok` / `result.data`. Full suite 71/71.

## 1.4.0: a UI for the 43 rules

Our 43 skills live in `~/.dsh/storages/dsh-session-suite/skills/` (not the
Host's native SKILL.md skills) and were only reachable through the `skill_list`
tool. This version adds a **Skills** section to the session-suite panel.

Why not a third-party skill manager: those manage DSH's native `~/.dsh/skills/`,
a different store, and the one you tried was incompatible with your DSH build.
Our `client.js` is hand-written source, not a build artifact, so extending it is
the safe path.

- `lib/api.js`: `skills.list` (with history), `skills.retire`, `skills.rollback`.
  Reads only our own skill store — never Host `workspace.json` / `sessions/`.
- `client.js`: searchable skill cards (name/status/version/body/triggers),
  expandable history, retire, rollback to any version.
- Design follows `design-taste-frontend` discipline without its marketing
  structure: equal edges, one card family, weight hierarchy, 2px hover lift,
  no violet, no decorative gradient.
- Dark mode: the first pass used five non-existent theme tokens; the dark-mode
  selftest caught it (fallback would hardcode light surfaces on a dark UI).
  Switched to verified `border-l1` / `bg-layer-1` / `label-tertiary`.

Verification: `selftest-skill-ui.mjs` 8 checks (incl. real `createRoute`
end-to-end), dark-mode 4 checks, full suite 71/71. Restart DSH to load the new
client.js.

## 1.3.0: automatic evolution lands

1.2.0 had only a "model proposes" path — no seed, no automatic hook. Result:
two days installed, an empty skill store. My mistake in the last version: I said
"wait until it's stable before phase 3", but phase 1 itself had no self-starter.

**Two gaps closed:**

### 1. Automatic extraction on turn/end (no timer, no model call)

A `turn/end` hook reads genuine user messages (`source.kind` whitelist) and
passes them to `lib/skill-evolve.js`:

- A user correction like "必须先 X 再 Y" IS the rule — kept verbatim, no model
  paraphrase (no cost, no drift).
- Tool errors, runtime-context, skill-catalog, compact-checkpoint and subagent
  reports are all filtered out. Otherwise they'd become "rules" nobody gave.
- Every candidate still clears 1.2.0's ten gates — no privileged write path.
- A repeated correction UPDATES the same rule (deterministic id), never piles up
  twins.
- Only `turn/end` triggers it; no new timer (AGENTS.md W7).

### 2. One-shot backfill

`tools/backfill-skills-from-memory.mjs` filtered 118 memories down to 52
base-tier actionable rules, then stored 43 global skills through the gates. The
skill layer no longer looks broken. It writes ONLY our own skill store — never
Host state (workspace.json / sessions/), the lesson from losing a conversation.

### One gate fix

G10 (vague wording) used to reject "不要凭记忆写" — but that forbids a bad
behaviour, which is exactly the useful rule. Vague words preceded by
不要/禁止/别/不能 are now allowed; elsewhere still rejected.

### Verification

`selftest-skill-evolve.mjs` 6 checks (incl. idempotent updates),
`selftest-skill-hook.mjs` 5 checks (incl. internal events never become rules),
`skill-eval.mjs` 10/10 hits + 4/4 clean + 70 chars mean, full suite 69/69.

**Boundary**: this is deterministic extraction, not GEPA-style mutation. Real
evolution (generate variants → gates → eval score → replace only if strictly
better) waits until the store has run for a while and the eval set has grown.

## 1.2.0: the skill layer (gated self-evolution, phase 1)

**Position: the model proposes, the code is the only writer.** A skill is DATA —
text plus trigger keywords — never code: nothing is imported, evaluated, or
hot-mounted. That line is what separates this from "let the agent write itself
plugins".

### A serious bug fixed along the way (1.1.2)

`stripStorage()` filtered the deleted subagent id out of `workspace.json`'s
`sessionIds`. If that id had ever been registered (the user opened it directly),
**the main conversation vanished from the sidebar** — exactly what happened to
one session, and the Host rewrites that file from its own state on restart, so a
manual repair was wiped too.

Fix: the delete path **never writes `workspace.json`**. It only clears the
projection cache, which is rebuildable. A regression test stubs every workspace
write and asserts the count is zero.

### Gates G1–G10 (code-enforced, each with proof it blocks)

schema · deterministic id · duplicate name · near-duplicate body · scope leak ·
trigger completeness · evidence sufficiency · actionability · optimistic
concurrency · vague wording.

Two carry the most weight: **G5** stops one repo's private path from being
promoted to a global rule, and **G7** stops a single observation from becoming a
rule.

### Injection

Reuses retrieval.js scoring with its **own budget** (2 items / 700 chars) so
skills never crowd memories out. Added a **relative floor** (0.75× best score):
measured without it, one question injected 2–3 skills where exactly one was the
answer — the same defect the memory gate had.

### Measured (`tools/skill-eval.mjs`, 10 scenarios + 4 junk)

- correct skill injected **10/10**
- junk injected nothing **4/4**
- injected chars: min 62 / max 82 / mean **70** (was 106 before the floor)

Three tools: `skill_propose`, `skill_list`, `skill_retire` (with rollback by
version). Every version is archived; a skill is never hard-deleted.

Full suite 67/67.

## 1.1.1 hotfix: remove the illegal catalog event from 1.1.0

**1.1.0 could make a conversation unopenable.** It appended a
`subagent/catalog` event with `version:3, mode:'removed'` to the parent after a
delete, but the local DSH schema (`dsh-subagent/lib/types/catalog.js`) accepts
only versions 0/1/2 and modes one-shot|continuable|external|unknown. One such
line in a log makes the whole session fail projection with
`invalid_union / invalid_value, path ["mode"]` — exactly the crash seen.

- Removed `retireCatalog()` and every call; **no catalog event is written at all**.
- A deleted child stays as a historical row in the parent's catalog — an
  append-only-log limitation shared with the reference plugin, not something a
  synthesized event can fix.
- Tests now assert the inverse: 0 `subagent/catalog` writes, plus a direct read
  of the installed schema source to confirm `removed` is not a legal value.
- Data repair: `tools/repair-bad-catalog.mjs` removed 13 illegal events from the
  one affected session (backup kept); full scan shows 0 remaining.

Note: the other 33 `subagent/descriptor` events with `version:3,
mode:continuable` in the screenshot are written by DSH itself and ARE valid
(descriptor v3 is current); they are unrelated to this crash.

## What changed in 1.1.0

Added subagent-only deletion: remove a conversation's children while the main
conversation stays completely untouched. Based on
`heiheiha798/dsh-plugin-subagent-delete`, limited to the delete half.

**Why it did not work before**: `deleteSession({cascade:true})` deletes the MAIN
session and its children — the opposite direction. To delete only children you
must address them by id, and our old discovery used `sessionController.list()`,
which filters out `origin==='subagent'` rows. With a dozen children the list was
incomplete from the start.

**New `lib/subagent-delete.js`**:
- discovery prefers `ctx.subagents.listDescendants(root)` (official catalog
  projection, not the filtered list), falling back to a persisted-header walk;
- **root is never in the descendant set**; a foreign id or the caller's own id
  is refused with `not-your-subagent`;
- release via `subagents.drainChildren(parent, ids)` plus `cancel`/`whenIdle`
  on running children, with a 15s bound and no leaked timer;
- child-first deletion of log dirs, projcache rows and workspace accounting;
- a v3 `mode:'removed'` tombstone appended to the parent's catalog — the parent
  log is append-only, never rewritten;
- a transient marker session makes open web clients refresh session list and
  projections;
- both `uuid` and `session-uuid` spellings handled.

**Two model tools**: `list_subagents`, `delete_subagents` (accepts a list of ids;
`recursive:true` removes a whole subtree). The caller session comes only from
the executing agent, never from model arguments.

**Tests**: `selftest-subagent-delete.mjs` (15 checks; the key assertion is that
the main session log's sha256 is byte-identical before and after deletion) and
`selftest-subagent-tools.mjs` (4 checks). Full suite 65/65.

## What changed in 1.0.5

Fixed the injection gate's AND rule: `weak = cov < gate && bm < gate` meant ANY
single metric above its floor admitted the whole block. Measured on the labelled
set, junk query `明天天气` (cov0.299/bm0) passed on coverage and `世界杯`
(cov0.164/bm3.85) passed on bm25.

**New rule**, derived from the labelled set rather than guessed: each candidate
gets two normalised values, `cov/0.28` and `bm/3.0`, averaged; both components
must be ≥0.5. Coverage ≥0.8 clears the gate alone — short documents have cov1.0
but almost no term frequency, and a pure min() gate emptied an entire
single-topic library.

**Why the bm floor dropped from 3.8 to 3.0**: the weakest genuine hit in the
labelled set scored bm25 3.11, so a 3.8 floor rejected a real answer. The
coverage floor stays 0.28 (real min 0.325, junk max 0.299).

**Method**: a new independent labelled set — 11 relevant queries + 5 junk, each
expected answer anchored by a real text fragment and self-checked at build time.
The full derivation is preserved in `tools/benchmark/` (`floor.mjs`,
`composite.mjs`, `rank-signal.mjs`, `topic-signal.mjs`, `validate-*.mjs`):
- before: relevant 9/11, junk fully rejected 2/5, 1.20 entries / 1336 chars per junk query
- after: relevant **9/11 unchanged**, junk fully rejected **4/5**, **0.80 entries / 1247 chars**

The one remaining junk leak is `今晚吃什么`: a stored lesson QUOTES that exact
phrase (the one about "RRF scores a junk query 0.952"). No coverage/bm25 cutoff
can distinguish a memory that quotes the query from one that answers it — the
benchmark already has a `junkQuoted` concept for this. Recorded honestly, not
fixed here. (The benchmark data quotes real memory text and is gitignored.)

Full suite 63/63.

## What changed in 1.0.4

Two orthogonal axes for a memory: **tier** and **topic**. Until now the only axis
was `scope` (global / workspace), which answers WHERE a memory is filed and
neither of the two questions injection actually has to settle.

**Why a tier.** A "never commit a .bat with a BOM" lesson still applies when the
prompt never mentions .bat; a "the video queue returned 503" note does not.
Similarity ranking cannot tell those apart — the second one is lexically closer
to most work. So:

- `base` — belongs in every turn (rules, lessons, pinned entries)
- `project` — how THIS project is built (workspace facts)
- `detail` — only when asked (global facts, episodes, summaries)

**Why a topic.** Two unrelated questions in one workspace used to compete for the
same budget. Of 195 memories, `dsh` appears in 44 and `插件` in 34 — a product name
and an act, not subjects. The useful subjects are `记忆`(28), `模型`(25), `会话`(17),
`npm`(13), `回滚`(12): cross-workspace, 5–20% coverage.

- the vocabulary is measured, not invented; `dsh` is never a topic and `插件` only
  as a fallback (excluding it outright left 35 plugin-development entries unlabelled)
- no topic is a valid answer — no catch-all bin, which would recreate the problem
- at most 2 entries per topic per injection; the cap is lifted only when the whole
  candidate set shares one subject (otherwise slots stay empty for no reason)
- `maintain()` fills in missing tier/topic on every pass

**One-shot backfill of all 195 entries**
```
tier:   base 107 / project 63 / detail 25   (missing 0)
topic:  94 labelled, 17 not (still retrievable by similarity, outside topic budgeting)
        largest topic `插件` = 16 entries = 14%, no longer a bin
```

**Also fixed**
- `residentCards` grouped by "first tag", producing cards named after the KIND of
  memory (`错误教训: 19`, `dsh: 10`); it now groups by topic
- `maintain()`'s classification never wrote to disk — it only incremented a
  counter, so the report claimed work the store never received
- an orphan workspace store: 25 memories under `38f228fc` became unreachable after
  a key-algorithm change; merged into `adc4582d` (0 duplicates)

**Deliberately NOT done**: a per-candidate relevance floor. Three versions were
tried (absolute, 40% of the best, either) and each fixed one case while breaking
another — the last collapsed 5 real matches into 1. That is retrieval tuning, not
layering, and it does not belong in this release. Fully reverted.

Tests: new `tools/selftest-tiers.mjs` (18 checks, with regressions for "project
actually occurs", "dsh is never a topic", "a single-topic library still fills its
slots", "maintain classifies legacy rows"). Full suite 63/63.

## What changed in 1.0.3

Three interlocking faults: **tool output stored as a "user lesson"**, **settled
memories leaving no visible trace**, and **the model settling conflicts on the
user's behalf**.

**1. Pasted tool output no longer becomes "用户说"**
`cueSentence()` fell back to the first 120 characters of a message when it found
no correction cue. After a user pasted `HTTP 503: {"code":"video_queue_full"...}`
and `edit error: old_string was not found in` into the chat, that machine output
was copied into the `用户说：…` slot and produced five "lessons". Lessons are
eviction-exempt (`LESSON_TAGS`), so the noise was permanent — and two of those
stubs later formed a "contradicting pair", asking the user to arbitrate between
two pieces of stack trace.

- New `looksLikeToolError()`: recognises HTTP statuses, JSON `"code"/"message"`
  pairs, exception class names, `ENOENT/EACCES/ZSTD_error_*` errnos, an `error:`
  prefix, `old_string was not found`, `at f (` stack frames, and `Traceback`.
- `cueSentence()` returns an empty string when no cue is found instead of the
  head of the message.
- `distillLessons()` double-checks: even when a cue exists, a quote that is still
  machine output is discarded.

**2. Settled memories are now visible**
`supersededBy` was always written to disk, but the list row only rendered the
`frozen` badge — a retired memory looked exactly like a live one, so a decision
made yesterday looked to the user like lost memories.

- The list row gains a **Superseded** badge (title shows which entry replaced it).
- An empty conflict queue no longer renders `null` (indistinguishable from a
  broken panel); it states that nothing needs arbitrating, and that the losing
  side is marked Superseded while the winner is Frozen.

**3. The model can no longer settle a conflict for you**
`settleConflict()` has two entry points: the panel button, and the `memory`
tool's `resolve` action. The latter let the model settle a pair with no user
involvement — which is exactly what happened here: `supersededBy` and `frozen`
were written on 11/16 20:26, and the user only saw the panel on 11/17, assuming
their own action had failed.

- `resolve` now **previews only**: it reports which side would be retired and
  which frozen, and writes nothing.
- Applying requires `confirm: true` (declared in the tool schema — an undeclared
  key is dropped by validation, which would make the guard unreachable).
- An unknown id returns an explanation instead of throwing.

Tests: new `tools/selftest-pain-noise.mjs` (21 checks, both directions: a
correction wrapped around pasted error text is still rejected, a genuine
correction is still distilled) and `tools/selftest-conflict-ux.mjs` (8 checks).
Full suite 62/62.

## What changed in 1.0.2

Fixed "I press delete and nothing happens", plus a predicate bug that made
archived blank sessions impossible to delete from any panel.

- **The list never refreshed (root cause).** Both `runClean` closures (hidden
  sessions and archive cleanup) called `setSelected(new Set())` but never
  `bump()`, and those lists are only re-fetched by the `[rev]` effect. The files
  were gone while the rows stayed on screen. Both now `bump()` in a `finally`,
  so a failure refreshes too.
- **`registrySessionIds()` conflated flags with placeholders.** It used to fold
  `global.archivedSessionIds` / `global.pinnedSessionIds` into its result, and
  `hiddenSessions()` uses that set to recognise "a registered blank session is
  this workspace's New Session placeholder — protect it". So any blank session
  that had ever been **archived** was treated as a protected placeholder: absent
  from the hidden list, absent from the archive list, unreachable from every
  panel. It now returns `tables.workspaces[*].sessionIds` only; use the new
  `allRegistrySessionIds()` when you want "every id ever mentioned" (ghost
  purging).
- **Live rows were dropped silently.** `sweepHiddenSessions` filtered running
  sessions out of the candidate set and returned `removed=0 failed=0` with no
  message. They now come back in `skipped` with a reason, and the panel says the
  row is still running.
- **A confirmation that deletes nothing now says so**: new
  `hidden.nothingDone` string (en + zh).
- **Cascade direction is explicitly downward only.** Selecting a row deletes its
  own subagent descendants with it and never walks up to a parent. Measured:
  after deleting a child, the parent log's sha256 is unchanged, 3052/3052 events
  still decode, and the child's relayed content is still in the parent.
- Tests: new `tools/selftest-hidden-delete.mjs` (11 checks); `selftest-cleanup.mjs`
  had an assertion that **encoded this very bug** ("an archived mark counts as
  registered") — corrected, with a regression case added. Full suite 60/60.

## What changed in 1.0.0

Fixed the "these sessions can never be cleaned" report. The earlier
conclusion — "they are not archived" — was true as data but wrong as an
explanation: the real cause is a **Host filter that runs before the archived
filter**.

`dsh-client-ui-workspace`'s `sessionVisible()` hides a row when
`origin === 'subagent'`, or when `blank === true` and it is not the current
session. That happens *before* the `archivedFilter` switch, so even the
"show archived" view cannot display a blank session. `@` candidates come from
`sessionPersistence.list()` and ignore both flags entirely. Result: bot
plugins leave logs that are invisible in the sidebar, cannot be reached by
the archive page, but are offered by `@` forever. Measured here: 15 such
rows / 5.8 MB, including the `Chief` bot rows and the archived blank shell.

**New "Hidden sessions" page** (fourth entry on the suite panel):

- `hiddenSessions()` walks `sessions/` and the projection caches ONCE,
  streaming each zstd log's header instead of loading whole logs. It lists
  only `blank` / `subagent` rows, with the `@` title, cwd, byte size, and
  archived flag.
- Conservative by construction: normal conversations are never offered;
  a blank row still registered in `workspace.json` is that workspace's
  **New Session placeholder** and is protected; the current blank session
  is protected; running sessions are vetoed at apply time.
- `previewHiddenSweep` / `sweepHiddenSessions` use the same explicit
  `sessionIds` selection contract as the archive page: preview is a dry run,
  apply re-scans and intersects the selection with the CURRENT hidden set,
  so a forged id or a session that became visible can never be deleted.
  Deletion reuses `deleteSession`, so registry marks, caches, memory and
  undo bundles all follow the same rules.
- 12 new selftests (registered-placeholder guard, current-session guard,
  whitelist, empty selection, partial failure, a real mutation test, and
  zstd support) plus 1 wiring assertion. 59/59 selftests, locale 331/331,
  plugin audit clean, dark mode unchanged.

1.0.0 marks the point where all three kinds of session residue are reachable
from the plugin: archived marks, orphan caches, and Host-hidden sessions.

## What changed in 0.10.8

Applied the useful half of the 2026 [LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
to the long-term memory engine — without turning the store into a folder of
Markdown files, which would lose `scope`, `privacy`, `factKey`, decay, and the
Windows-safe Host integration.

The core idea is **when work happens**: RAG re-derives knowledge at query time;
a compiled wiki integrates new material at ingest and keeps a navigable index.
Our engine already had light compilation (`maintain()` clusters into
summaries/rules, `factKey` supersession, `residentCards`), but retrieval was
still a one-shot top-k paste. Three targeted changes:

1. **Compiled index + on-demand expansion.** New `indexCards()` builds a small
   catalogue of topic → stable entry ids; `expand(ids)` resolves full text.
   `indexMode: true` (default OFF) injects the catalogue instead of flat topic
   cards and tells the model to call `memory(action=expand, ids=[...])` for only
   the subjects it needs. A failed index build falls back to flat cards, so the
   switch is always safe to flip back. Secrets are excluded from both the index
   and expansion.
2. **Contradiction detection moved to ingest.** `#detectIngestConflicts()` runs
   inside `remember()`, so a newly written opposite claim enters the conflict
   queue immediately instead of waiting for the 30-minute `maintain()` timer.
   Same-store pairs only (cross-store scan stays in `maintain()`, which already
   loads both stores). Wrapped in try/catch — bookkeeping can never break a
   write. `ingestConflictScan: false` is the off switch and the mutation hook
   used by the tests.
3. **Read-only `lint()`.** Reports untagged rows, missing `factKey`, unstructured
   rows, pending conflicts, secret count, and whether maintenance is overdue.
   It never mutates scores or archives anything; the settings page has a
   "Run health check" card for it.

New API actions `longterm.index` / `longterm.expand` / `longterm.lint`; new
tool action `expand`; 15 new selftests (including a real mutation test that
turns the ingest scan OFF and proves the early queue disappears), 1 new wiring
assertion. 58/58 selftests, locale 316/316, plugin audit clean, dark mode
unchanged and still passing.

## What changed in 0.10.7

Community feedback on the 0.10.6 archive cleanup: "I want to choose which
archived sessions to delete", and "I filtered to 50 but preview still shows
everything". Both were real — the second one was a straight bug, not a design
choice: the `previewArchivedSweep` API branch never forwarded `limit`, so a
preview always reported the entire archive, and there was no row selection at
all.

- **Explicit selection drives everything.** Every archived row has a checkbox,
  plus "Select all / Clear / Select first 50". Preview and apply both send the
  exact same `sessionIds` array, so 50 selected → 50 previewed → those same 50
  deleted. An empty selection is a no-op (both buttons disabled), never a
  silent "select all".
- **Server-side whitelist.** Selected ids are intersected with the CURRENT
  archived set; stale, forged, or meanwhile-restored ids are ignored and
  reported via `ignoredIds`. Running sessions inside a selection are skipped
  and reported. A 5000-id cap prevents an unbounded payload.
- **Stale-preview guard.** Changing the selection, target or cap invalidates
  the preview; apply also re-checks the exact id list and refuses with a clear
  message if it changed after previewing.
- `limit` now reaches BOTH preview and apply, and remains a secondary cap for
  "select all".
- 6 new selftests (19 total in `selftest-archive-sweep.mjs`) prove the
  50-of-80 case, empty selection, whitelist, running veto, and preview/apply
  byte equality; 2 new wiring assertions lock the API forwarding.
- Dark mode was confirmed working by the reporter and is unchanged.

## What changed in 0.10.6

Three fixes, all driven by field reports rather than guesses.

**Dark mode.** The panel used five CSS variable names that do not exist in the
shipped theme (`--dsw-alias-bg-l2`, `--dsw-alias-bg-l3`, `--dsw-alias-brand`,
`--dsw-alias-bg-overlay`, `--dsw-alias-state-warning-primary`) plus an invented
`--dsw-alias-bg-layer-4`. Every one silently fell back to a hardcoded `#fff`,
while the text tokens *did* adapt to the dark palette — so dark mode produced
white cards with near-white text. All 19 referenced tokens now resolve against
the real theme (`bg-layer-1..3`, `bg-overlay`, `brand-primary`, `state-warn-primary`,
`link`), and a new selftest reads the shipped theme plugin to assert that every
colour token has both light and dark definitions and that no legacy name returns.

**Bulk archive cleanup.** Bot plugins (BotHarness/Tobs and similar) leave
thousands of archived session marks with no session log and no snapshots. The
Host offers no bulk path, and the archive page made it worse: it called
`list()` + `stats()` **per row**, so a thousand archived sessions meant thousands
of directory walks per render — the page timed out and reported "0 snapshots"
for everything. Measured on this machine: 15 archived ids, **14 of them pure
registry residue** with no log at all.

- New `listArchived` action builds the whole list from the registry plus ONE
  `snapshotIndex()` pass; the page caps the visible rows at 200.
- New `previewArchivedSweep` / `sweepArchivedSessions` actions, with two targets:
  `sessions` (delete the conversation, log, snapshots, caches and memory) and
  `snapshots` (free the blobs, keep the conversation). **Preview is a dry run,
  apply goes through a confirmation dialog**, and a `limit` caps each batch.
- Ghost marks — ids with no physical log — are cleared from the registry directly
  instead of being routed to `deleteSession`, which deliberately refuses sessions
  with no files. A running session is always skipped and reported.
- New pure helpers in `lib/cleanup.js` (`sweepArchived`, `sessionLogSizes`,
  `snapshotIndex`) are covered by 13 selftests against a throwaway tree.

**Regression suite:** 57/57 selftests pass, locale keys in parity, plugin audit
clean (one documented KNOWN), all five entry files syntax-checked.

## What changed in 0.10.5

Investigating "deleted sessions still show up under `@`" established that the
mention list comes from the Host's `sessionPersistence.list()` (it scans real
`.jsonl.zstd` logs only) and never reads this plugin's data — so deleting a log
already removes it from `@`. The same investigation did uncover two real kinds
of residue:

| Residue | Measured here | Effect |
|---|---|---|
| Orphan projection caches with no session log | **23 files / 4.0 MB** | Disk only, left by older delete paths |
| Dead ids in `workspace.json` | **11** (archive set 11, workspace lists 3) | Co-installed plugins can still resolve a ghost |

`#purgeSession` ended with `unarchiveSession()`, which clears only the archive
flag; ids in other registry arrays, or written back later by the Host, survived.

Two changes:

1. **Existing residue cleaned and backed up** on this machine: 23 caches
   removed, 11 dead registry ids stripped; all 27 live logs and their caches
   untouched. Backup at `D:\AI sandbox\dsh-sandbox\_cleanup-backup-20261111-2113`.
2. **Delete path hardened** with a new pure, unit-tested `lib/cleanup.js`:
   - `deleteSession` now also calls `purgeRegistryId()` (strips the id from
     every array) and sweeps only that id's cache.
   - Two new actions, `sweepGhostCaches` and `purgeRegistryGhosts`, are
     **dry-run by default**; a "Clean up session residue" button with two-step
     confirmation clears historical orphans.
   - Conservative by construction: a cache is an orphan only when NO session
     log exists for it, and a single delete never sweeps another session's cache.
   - 15 new selftests plus a wiring assertion lock the connections down.

`@` behaviour is unchanged, correctly — it belongs to the Host.

## What changed in 0.10.4

Field testing 0.10.3 exposed a real defect: the sidebar panel has no cwd
(`runtime.resolveCwd()` is empty), so the Markdown export contained only the
**69 global rows** and an empty workspace section — yet the file looked
complete. That is worse than an error.

- The export now enumerates every registered workspace and gives each its own
  section; it no longer depends on the caller supplying a cwd.
- Duplicate registry entries for the same path are merged into one section.
- The header states "all N workspaces"; the secret withhold count stays.
- Measured: 207 rows (was 69), 6 workspace sections, 2 secrets withheld.

The long-term memory page is also wider: `.dss-panel` 760 -> 1120 and
`.dss-section` 720 -> 1080, removing the large empty gutters on wide screens.

## What changed in 0.10.3

Two portability / observability improvements after comparing notes with
[zilliztech/memsearch](https://github.com/zilliztech/memsearch/tree/main/plugins/dsh).
No Python, no vector database, no external service — still one npm package.

**Portable Markdown memory export** (`longterm.exportMarkdown`,
`longterm.exportMarkdownFile`). The existing `longterm.export` is a
*share* bundle: it is JSON and only includes `public` entries, so using it as
a personal backup yields a near-empty file because the default privacy level
is `internal`. The new export is for the owner:

- `public` and `internal` travel; `secret` never does (not its text, not its
  id, not a named placeholder — only an aggregate withheld count)
- live and cold-archived stores are both included, so archived facts are not
  silently lost when moving away from DSH
- each row carries its date, privacy level, `archived` / `pinned` state and tags
- the header states plainly that this is **not** an import format; there is no
  Markdown-to-store round trip
- the renderer (`lib/memory-markdown.js`) is a pure function with 10 contract
  tests covering secret exclusion, counting, escaping and cold stores

A settings-panel button downloads it. Against the local library it exported
125 rows and withheld 1 secret.

**Failures are now visible.** `longterm.status` already returned `recall`,
`install` and `extraction` diagnostics, but the panel only rendered `pain`, so
"recall rebuild failed", "hook never installed" and "extraction did not run"
all looked identical to "no memories". A new health card states all three.

A wiring defect was caught in the process: `LONGTERM_ACTIONS` is an explicit
allow-list, so two new `longterm.*` cases would have bypassed the disabled-engine
guard. `selftest-p2p3-wiring.mjs` now scans every `case 'longterm.*'` and
asserts registration — the check exists because of this miss.

Published as `@heixui/dsh-session-suite@0.10.3`.

## What changed in 0.10.2

One fix, for a defect that only appears when another plugin rewinds in place.

The DSH log is append-only: a rewind cannot delete events. `dsh-purge-community`
therefore rewinds by appending an **empty** `user/message` whose `surfaceOp`
replaces a seq range, and the renderer hides what it covered. That record
carries `source.kind === 'user'` — it is authored as a user turn — and
`content: []`.

Every seq-walking path here excluded non-user *sources* but never checked whether
a user message had any content, so with purge installed:

| Area | Before | Now |
|---|---|---|
| "Resend this turn" | `lastUserTurn` returned the marker's turn, so the dialog answered *"turn N was not started by a prompt you sent"* — pointing at a turn that does not exist | The marker turn is skipped; the last real prompt is found |
| "Delete up to here" | `previousUserSeq` returned the marker's seq, so the cut landed one turn late | Cut points come from real prompts only |
| Export header | A rewind marker or a compaction checkpoint was counted, so the header claimed one more user message than the transcript contained | `summarize` counts only prompts |
| Export body | `curateEvents` passed the marker through and `renderMarkdown` emitted an empty `### User` heading | Control records never reach a projection |

The detection is by shape, not by plugin name: `surfaceOp.op === 'replace'`
catches any producer of the same idiom; the `rewind-` id prefix is a secondary
signal for older builds. `isUserPromptEvent` in `lib/util.js` is now the single
predicate those four call sites use, and an image-only prompt still counts
because a screenshot with no text is still a prompt.

Running a second rewind implementation beside this one is still a bad idea for a
different reason — the two disagree about files and memory — which is a
configuration choice, not a bug. `node tools/selftest-surface-shadow.mjs` pins
the event shapes involved.

## What changed in 0.10.1

Five fixes for defects 0.10.0 shipped with, all found by auditing the release
against the live library rather than by reading the code.

| Area | Before | Now |
|---|---|---|
| Cross-store contradictions | The scan ran inside the per-store loop, so a global rule and a workspace rule that contradict each other were **both injected into every prompt and never queued** (measured: 0.737 similarity, both scopes injected, queue empty) | The scan also compares the global store against each workspace store; settling writes the loser back to whichever store it lives in |
| Conflict queue reads | `conflicts(cwd)` filtered the shared queue file by workspace and wrote the filtered array back, so **"not mine" became "stale"** — opening the memory page in one workspace deleted every other workspace's pending conflicts (measured: 1 → 0) | Only items a call actually inspected are pruned; other workspaces' items are written back untouched |
| Lessons quoting a credential | A failure message echoing `sk-…` marked the whole distilled lesson `secret`, and a secret is never injected — the mistake became invisible while the credential stayed in the library | Credentials are redacted at capture (`[已脱敏]`) and the lesson stays injectable |
| Lessons with no resolvable workspace | `remember({scope:'workspace'})` throws without a `cwd`; the hook caught and logged it, silently dropping the lesson | Falls back to the global store, which is where a lesson that applies anywhere belongs |
| Per-turn cost | The pain hook re-read and re-parsed the whole session log on every `turn/end`: **186 ms of JSON parsing vs 1.15 ms of detection** on a 40k-event session | The read is windowed to the last turn — 94% less work |

Two smaller ones: the self-correction cue list still matched prose that was not
an admission (「实际上全部生效了…算错了」), and reversing a settled conflict left
the old winner both `supersededBy` and `frozen`, which made a retired memory look
authoritative to any later pass.

## What changed in 0.10.0

Two features that both come from the same failure: the library was confident
about the wrong thing.

| Area | Before | Now |
|---|---|---|
| Contradictions | A corrected belief was stored next to the belief it corrected; both were injected and the model picked one by recency | Pairs are detected and **queued**; the user picks which stays true. The loser is superseded, the survivor frozen |
| Corrections | A one-clause correction of a long memory scored 0.88 similarity, so `remember()` treated it as a duplicate: the old claim was reinforced and the correction **silently discarded** | A near-duplicate with opposite polarity is stored instead of swallowed; measured on real entries, corrections scoring 0.91 are stored and detected, none swallowed |
| Painful turns | A turn that failed left no trace — the model was busy recovering when it would have written the lesson | Failures are **distilled automatically** from the turn's own event log, deduped by failure theme, capped at 12 per store |
| Clustering | A contradicting pair was merged into one summary saying 「必须…；绝不…」 | A pair awaiting a decision is never clustered; neither is a lesson |
| Secret marking (P2a) | The bare words 密钥 / token / secret were treated as credentials — 8 of 8 flagged live entries were false positives, silently sealed away | Only credential **material** counts (a prefix, a separator, a 17-digit id, a PAN, a mobile number, an email) |

**Why contradictions are not auto-resolved.** "Same topic, opposite polarity" also
describes a retracted belief, a rule narrowed by a condition, and a plan versus
what actually happened. A detector cannot tell those apart, and guessing wrong
silently rewrites what the user believes. So detection is automatic and resolution
is not.

**Why pain distillation is not a model call.** A per-turn background model call
was attempted seven times in this bundle and never once fired; one attempt crashed
the Host. It is also a recurring cost on every turn, including the ones where
nothing went wrong. The detector reads the turn's own event log instead — no
model, no network, no tokens — which is what makes it acceptable to run every turn.

## What changed in 0.4.1

A sidebar entry, plus three fixes for things that looked functional but were not.

| Area | Before | Now |
|---|---|---|
| Where to find it | Settings → Snapshots / Long-term memory, three steps away | A **sidebar entry** opens everything in place; the three duplicate Settings sections are removed |
| Memory count | Panel said 17, Settings said 51 — one question, two answers | The panel walks **every registered workspace**; each figure states what it counts |
| Archive restore | Clicked, nothing happened, the mark on disk never changed | Fixed an argument-shape mismatch between the two Host services; restore now takes effect |
| Long lists | The panel clipped its content; the wheel did nothing | The panel scrolls |

**Why the counts disagreed (the real 0.4.0 defect):** long-term memory has a *global*
store plus one store per workspace. `longterm.list` without a `cwd` returns only the
global store (17 rows); with a `cwd` it returns global plus that workspace. The panel
has no workspace of its own, so it showed the 17. It now enumerates every registered
workspace instead.

## What changed in 0.4.0

The memory engine was reorganised; the session features are unchanged.

| Area | Before | Now |
|---|---|---|
| Duplicate memories | One topic occupied 7 of 46 entries | Maintenance is idempotent (verified across 6 passes); existing duplicates merged into cold storage |
| Resident layer | 2 flat entries mixed into the "relevant" block | Up to 5 topic cards, in their own labelled section |
| Episodic memory | Absent | `kind: 'episode'` with time, context, and outcome; decays twice as fast |
| Dense reranking | Implemented but off, weight unverified | **Optional, off by default**, weight calibrated by measurement (MRR 0.535 → 0.760 on 8 paraphrased queries, recall unchanged) |
| Privacy | Scope only | `public` / `internal` / `secret`; credentials auto-detected; `secret` never injected or exported |
| Implicit queue | Keyword gate dropped 7 of 10 valid candidates | Gate removed; an empty queue now states why it is empty |

**Embedding is optional and adds no download by default.** Lexical retrieval alone is
the default behaviour; installing a model adds cross-lingual and paraphrase recall.
See `docs/memory-architecture.md` for the measured effect and
`tools/download-embedding.mjs` for the deliberate, explicit install path.

## Limits

* Rewinding does not rewrite the durable log; it forks at the target message and archives the old session. That
  is the only shape the append-only log supports, and it is what makes undo possible at all.
* **Edit-and-resend branches; it does not replace in place.** On 0.3.0-rc.4 the edited user prompt forks just
  before that turn and sends the edited text in the child, while the original exchange is archived (with a
  10-minute undo bundle). The append-only log cannot erase events that were already written, so the old exchange
  stays as an archived branch rather than disappearing from disk. On 0.2.x, where the user-actions slot is
  absent, the fallback edit dialog uses `resendTurn`, which appends a new turn in the same session.
* **Tags are normalised, not taken verbatim.** Spellings of the same domain fold together (`DSH` → `dsh`,
  `踩坑` → `错误教训`), and words that name this plugin's own UI (`快照`, `删除`) are dropped rather than stored,
  because a tag nobody can filter by is worse than no tag. New domains are still accepted.
* Snapshots cover files, not external side effects: database state, running processes, and network calls are out
  of scope.
* Cross-session memory is this bundle's ledger (`memory/`), not a Host feature; it is exposed through the settings
  page and participates in rollback because the bundle owns it.
* The HTTP route is protected by DSH Connection (Host/Origin checks plus the browser session), so it is reachable
  only from the authenticated Web GUI.
* Retrieval is lexical. Neither route crosses languages, so a query sharing no character with a memory
  (`checkpoint` against `快照`) scores zero; the hybrid improves ordering among reachable memories, it cannot
  invent a match.
* **A contradicting pair is queued, never resolved automatically.** Detection is a similarity band plus a
  clause-level polarity test, so it also matches a retracted belief, a belief narrowed by a condition, and a plan
  versus what actually happened — three cases where guessing the winner would be wrong. The queue asks; the user
  answers.
* **Stance detection is lexical, so it has a ceiling.** Measured on this library: 29 of 45 constructed
  contradictions are caught, 8 read as `both-negated` (the flip landed in a clause whose cue words the detector
  does not know) and 8 as subordinate. It catches a change of polarity cue; it cannot see a value change with no
  cue at all (`窗口 128k` / `窗口 200k`), which is what fact keys are for.
* **Pain-turn distillation is deterministic text analysis, not a model call.** It reads the turn's own event log
  (tool exit states, user correction cues, repeated failures) and writes at most two lessons per painful turn. It
  cannot understand what went wrong; it can only notice that something did and quote the evidence. Lessons are
  deduplicated by failure theme and capped by `maxDistilledLessons`, because lesson tags are exempt from capacity
  eviction and unbounded automatic growth would be permanent.

## Author

Built by **heixiua** — <https://github.com/heixiua/dsh-session-suite>.

Every source file, the git history, and the published npm tarball carry this
identity. If you found this plugin through a fork or a repackaged bundle, the
upstream repository above is the original.

## License

MIT. The bundle ships one third-party data file — a Chinese word list derived
from [jieba](https://github.com/fxsjy/jieba) (MIT) — whose provenance, changes,
and full licence text are recorded in [THIRD-PARTY.md](THIRD-PARTY.md).
