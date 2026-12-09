import type { Parsed, Past } from '../types'

export const NO_PAST: Past = { sessions: 0, rules: {} }
// Past this many remembered rules, the ones no longer in the file are forgotten.
const MAX_HELD = 200

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0

/** What the store holds, read with suspicion: a file from another version or a hand edit gives no history, not a crash. */
export const asPast = (value: unknown): Past => {
  if (typeof value !== 'object' || value === null) return NO_PAST
  const { sessions, rules, since } = value as Record<string, unknown>
  if (!isCount(sessions) || typeof rules !== 'object' || rules === null) return NO_PAST
  const kept: Past['rules'] = {}
  for (const [text, one] of Object.entries(rules as Record<string, unknown>)) {
    if (typeof one !== 'object' || one === null) continue
    const { armed, tested, broken, breaks } = one as Record<string, unknown>
    if (isCount(armed) && isCount(tested) && isCount(broken) && isCount(breaks)) kept[text] = { armed, tested, broken, breaks }
  }
  return { sessions, rules: kept, ...(typeof since === 'string' ? { since } : {}) }
}

/** What one tool call adds to the history. */
export type News = {
  /** Every checkable rule in force, by its text. */
  rules: string[]
  /** True on the first call this session has counted. */
  isNewSession: boolean
  /** Rules a call came near for the first time this session. */
  tested: string[]
  /** One entry per rule this call broke; `isFirst` when the session had kept it until now. */
  broken: { rule: string; isFirst: boolean }[]
  /** Today, as YYYY-MM-DD: kept as the day counting began. */
  today: string
}

export const tally = (now: Past, news: News): Past => {
  const held = { ...now.rules }
  // A rule first met in the middle of a session was armed in that session.
  const bump = (text: string, add: Partial<Past['rules'][string]>, isNew = true) => {
    const one = held[text] ?? { armed: isNew ? 1 : 0, tested: 0, broken: 0, breaks: 0 }
    held[text] = {
      armed: one.armed + (add.armed ?? 0),
      tested: one.tested + (add.tested ?? 0),
      broken: one.broken + (add.broken ?? 0),
      breaks: one.breaks + (add.breaks ?? 0),
    }
  }
  if (news.isNewSession) for (const text of news.rules) bump(text, { armed: 1 }, false)
  for (const text of news.tested) bump(text, { tested: 1 })
  for (const { rule, isFirst } of news.broken) bump(rule, { breaks: 1, broken: isFirst ? 1 : 0 })

  const inForce = new Set(news.rules)
  const texts = Object.keys(held)
  const kept = texts.length > MAX_HELD ? texts.filter(text => inForce.has(text)) : texts
  return {
    sessions: now.sessions + (news.isNewSession ? 1 : 0),
    rules: Object.fromEntries(kept.map(text => [text, held[text]!])),
    since: now.since ?? news.today,
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Which rules go red most often: the ones to rewrite first, then the ones no call ever comes near. */
export const report = ({ rules, skipped }: Parsed, { sessions, rules: held, since }: Past) => {
  if (rules.length === 0) return 'Rulelight history: no checkable rules in this folder.'
  if (sessions === 0) return 'Rulelight history: nothing counted in this folder yet. It starts with the next tool call.'
  const rows = rules
    .map(rule => ({ label: rule.label, ...(held[rule.text] ?? { armed: 0, tested: 0, broken: 0, breaks: 0 }) }))
    .sort((a, b) => b.broken - a.broken || b.breaks - a.breaks || b.tested - a.tested)
    .map(({ label, armed, tested, broken, breaks }) =>
      broken > 0
        ? `❌ ${label}: broken in ${broken} of ${plural(armed, 'session')} (${plural(breaks, 'call')}), tested in ${tested}`
        : tested > 0
          ? `✅ ${label}: tested in ${tested} of ${plural(armed, 'session')}, never broken`
          : armed > 0
            ? `⚪ ${label}: no call came near it in ${plural(armed, 'session')}`
            : `⚪ ${label}: new, not counted yet`,
    )
  return [
    `Rulelight history: ${plural(sessions, 'session')} in this folder${since ? ` since ${since}` : ''}, most broken first`,
    ...rows,
    ...(skipped.length > 0 ? [`➖ ${plural(skipped.length, 'rule')} not checkable, so not counted`] : []),
    'A rule you rewrite starts again at zero. "No call came near it" does not mean the agent never read it. ' +
      'For sessions before counting began, run /rulelight replay.',
  ].join('\n')
}
