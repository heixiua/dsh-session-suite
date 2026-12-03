/**
 * Deterministic skill extraction from user corrections.
 *
 * Why no model: a user correction like "先查契约再改 Host 状态" IS the rule,
 * verbatim. Asking a model to paraphrase it adds cost, latency, and a chance of
 * drift — and this layer's whole position is that mechanical steps stay
 * mechanical. Only genuinely ambiguous cases (which we do not have here) need a
 * model.
 *
 * This module is a PROPOSER. It calls the same proposeSkill() as the model tool,
 * so all ten gates still apply — it gets no privileged write path. It is called
 * from the turn/end hook, not from a timer (AGENTS.md W7).
 */

import { proposeSkill, skillId } from './skills.js'
import { looksLikeToolError, userCorrectionSentence } from './pain.js'
import { sha256Text } from './util.js'

/**
 * Turn a correction sentence into a candidate skill proposal.
 *
 * The trigger keywords come from the sentence's own nouns; a correction with
 * fewer than two usable words is rejected by G6 and is ignored here rather
 * than logged as an error — most corrections are short and should not become
 * rules anyway.
 */
export function correctionToProposal(correction, options = {}) {
  if (typeof correction !== 'string' || !correction.trim()) return undefined
  // Only hard filters here: tool output is never a rule; everything else is
  // judged by the ten gates downstream.
  if (looksLikeToolError(correction)) return undefined
  const cued = userCorrectionSentence(correction)
  // cueSentence() returns '' when no cue is found — not null, so `??` does not
  // cover it. A positive instruction has no complaint cue but is still a rule.
  const sentence = cued && cued.trim() ? cued : correction
  if (!sentence || looksLikeToolError(sentence)) return undefined

  // Keep the raw sentence as the body: rewriting it is what models are for,
  // and this path deliberately has none. It must still contain an action word
  // (G8) so a bare complaint never becomes a rule.
  const body = sentence.length > 400 ? sentence.slice(0, 400) : sentence
  const keywords = extractKeywords(body)
  if (options.topic && !keywords.includes(options.topic)) keywords.unshift(options.topic)
  if (keywords.length < 2) return undefined

  const scope = options.scope ?? 'workspace'
  const nameScope = scope === 'global' ? '' : String(options.workspaceKey ?? '')
  // A stable name derived from the correction: repeating the same correction
  // must UPDATE the same rule, not pile up near-duplicates (G4).
  const name = `规则：${keywords.slice(0, 3).join('·')}`
  return {
    name,
    scope,
    body,
    trigger: { keywords, situations: ['要重复这个错误操作时'] },
    evidence: { source: 'user', occurrences: 1 },
    // Deterministic ids make repeated corrections idempotent; G2 checks it.
    id: skillId(name, scope, nameScope),
  }
}

/** Noun-ish terms: CJK runs of 2-8 chars plus ASCII identifiers. */
function extractKeywords(text) {
  const out = []
  const cjk = String(text).match(/[\u4e00-\u9fff]{2,8}/g) ?? []
  const ascii = String(text).match(/[A-Za-z][A-Za-z0-9_.-]{1,20}/g) ?? []
  const seen = new Set()
  // Action words make terrible triggers (they appear in every rule), so drop
  // the most common ones and keep the distinctive nouns.
  const stop = new Set(['必须', '应该', '不能', '不要', '先', '再', '然后', '这个', '那个', '问题', '时候', '因为', '所以'])
  for (const k of [...ascii, ...cjk]) {
    if (stop.has(k) || seen.has(k)) continue
    seen.add(k)
    out.push(k)
    if (out.length >= 5) break
  }
  return out
}

/**
 * Feed a batch of corrections through the gated store. Returns a report; a
 * rejected proposal is not an error — it means the ten gates correctly found
 * nothing worth storing. Idempotency: the same correction twice updates the
 * same rule to v2 rather than creating a twin.
 */
export async function extractSkills(store, corrections, env) {
  const out = { proposed: 0, stored: 0, rejected: [], skipped: 0 }
  for (const correction of corrections) {
    const proposal = correctionToProposal(correction, env)
    if (!proposal) { out.skipped += 1; continue }
    out.proposed += 1
    const result = await proposeSkill(store, proposal, env)
    if (result.ok) out.stored += 1
    else out.rejected.push({ correction, code: result.code, message: result.message })
  }
  return out
}
