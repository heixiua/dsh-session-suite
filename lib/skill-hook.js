/**
 * Extract genuine user messages of one turn from durable events.
 *
 * Lives in its own module so the turn/end hook can be tested without booting a
 * Host: the failure mode worth locking down is a runtime-context / skill-catalog
 * / tool-result event being mistaken for "the user said a rule". DSH pipes many
 * such events as user/message with a source.kind marker, and turning those into
 * skills would fill the library with rules nobody ever gave.
 */
export function userTextsOfTurn(events, turn) {
  const out = []
  for (const e of events ?? []) {
    if (e?.type !== 'user/message') continue
    const kind = e.data?.source?.kind ?? e.source?.kind ?? e.data?.kind
    if (kind !== undefined && kind !== 'user') continue
    let text = e.data?.text
    if (typeof text !== 'string' && typeof e.data?.content === 'string') text = e.data.content
    if (typeof text !== 'string' || !text.trim()) continue
    const eventTurn = typeof e.data?.turn === 'number' ? e.data.turn : undefined
    if (eventTurn !== undefined && eventTurn !== turn) continue
    out.push(text)
  }
  return out
}
