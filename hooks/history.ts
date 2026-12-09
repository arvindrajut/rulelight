import type { Parsed, Past, PastRule } from '../types'

export const NO_PAST: Past = { sessions: 0, rules: {} }
// Past this many remembered rules, the ones no longer in the file are forgotten.
const MAX_HELD = 200
// One letter per session in a rule's trend.
const MAX_RECENT = 10

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0

/** What the store holds, read with suspicion: a file from another version or a hand edit gives no history, not a crash. */
export const asPast = (value: unknown): Past => {
  if (typeof value !== 'object' || value === null) return NO_PAST
  const { sessions, rules, since } = value as Record<string, unknown>
  if (!isCount(sessions) || typeof rules !== 'object' || rules === null) return NO_PAST
  const kept: Past['rules'] = {}
  for (const [text, one] of Object.entries(rules as Record<string, unknown>)) {
    if (typeof one !== 'object' || one === null) continue
    const { armed, tested, broken, breaks, recent, last } = one as Record<string, unknown>
    if (!isCount(armed) || !isCount(tested) || !isCount(broken) || !isCount(breaks)) continue
    const { day, what } = (typeof last === 'object' && last !== null ? last : {}) as Record<string, unknown>
    kept[text] = {
      armed,
      tested,
      broken,
      breaks,
      ...(typeof recent === 'string' && /^[bku]{1,10}$/.test(recent) ? { recent } : {}),
      ...(typeof day === 'string' && typeof what === 'string' ? { last: { day, what: what.slice(0, 160) } } : {}),
    }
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
  /** One entry per rule this call broke; `isFirst` when the session had kept it until now; `what` is the call. */
  broken: { rule: string; isFirst: boolean; what?: string }[]
  /** Today, as YYYY-MM-DD: kept as the day counting began. */
  today: string
}

export const tally = (now: Past, news: News): Past => {
  const held = { ...now.rules }
  // A rule first met in the middle of a session was armed in that session.
  // `mark` is this session's letter in the trend: a new session adds one, a later call betters it (u, then k, then b).
  const bump = (text: string, add: Partial<PastRule>, mark: 'u' | 'k' | 'b', isNew = true) => {
    const one = held[text] ?? { armed: isNew ? 1 : 0, tested: 0, broken: 0, breaks: 0 }
    const recent = one.recent ?? ''
    const now = recent.at(-1)
    const letter = now === 'b' || (now === 'k' && mark === 'u') ? now : mark
    held[text] = {
      armed: one.armed + (add.armed ?? 0),
      tested: one.tested + (add.tested ?? 0),
      broken: one.broken + (add.broken ?? 0),
      breaks: one.breaks + (add.breaks ?? 0),
      recent: (add.armed || recent === '' ? recent + mark : recent.slice(0, -1) + letter).slice(-MAX_RECENT),
      ...(add.last ?? one.last ? { last: add.last ?? one.last } : {}),
    }
  }
  if (news.isNewSession) for (const text of news.rules) bump(text, { armed: 1 }, 'u', false)
  for (const text of news.tested) bump(text, { tested: 1 }, 'k')
  for (const { rule, isFirst, what } of news.broken) {
    bump(rule, { breaks: 1, broken: isFirst ? 1 : 0, ...(what ? { last: { day: news.today, what } } : {}) }, 'b')
  }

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
const NONE: PastRule = { armed: 0, tested: 0, broken: 0, breaks: 0 }
const SIGN = { b: '✗', k: '✓', u: '·' } as const
/** The last sessions, oldest first: ✗ broken, ✓ kept, · no call came near it. */
export const trend = (recent = '') => [...recent].map(letter => SIGN[letter as keyof typeof SIGN] ?? '').join('')
const byMostBroken = (a: PastRule, b: PastRule) => b.broken - a.broken || b.breaks - a.breaks || b.tested - a.tested

/** What the counts say to change, worst first. Thresholds are low on purpose: a few sessions are enough to look. */
export const advice = ({ rules, skipped }: Parsed, { rules: held }: Past): string[] => {
  const rows = rules.map(rule => ({ label: rule.label, ...(held[rule.text] ?? NONE) })).sort(byMostBroken)
  return [
    ...rows
      .filter(row => row.tested >= 3 && row.broken * 2 >= row.tested)
      .map(row => `Rewrite or block "${row.label}": broken in ${row.broken} of the ${row.tested} sessions that tested it.`),
    ...rows
      .filter(row => row.broken > 0 && !(row.tested >= 3 && row.broken * 2 >= row.tested) && row.recent?.endsWith('b'))
      .map(row => `Watch "${row.label}": the latest session broke it.`),
    ...rows
      .filter(row => row.armed >= 10 && row.tested === 0)
      .map(row => `"${row.label}" never came up in ${row.armed} sessions. It may not need to be a rule.`),
    ...skipped.map(label => `"${label}" cannot be checked. Name the command or path in backticks to get a light for it.`),
  ]
}

/** The history as Markdown, to paste into a pull request, a wiki or a team chat. */
export const markdown = (parsed: Parsed, past: Past, folder: string) => {
  const { rules, skipped } = parsed
  const rows = rules.map(rule => ({ label: rule.label, ...(past.rules[rule.text] ?? NONE) })).sort(byMostBroken)
  const cell = (text: string) => text.replace(/\|/g, '\\|')
  const todo = advice(parsed, past)
  return [
    `# Rulelight report: ${folder.split('/').filter(Boolean).at(-1) ?? folder}`,
    '',
    `${plural(past.sessions, 'session')}${past.since ? ` since ${past.since}` : ''} · ${plural(rules.length, 'checkable rule')} · ` +
      `${rows.filter(row => row.broken > 0).length} broken at least once · ${skipped.length} not checkable`,
    '',
    '| Rule | Broken in | Tested in | Last sessions | Latest break |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(
      row =>
        `| ${cell(row.label)} | ${row.broken} of ${row.armed} | ${row.tested} of ${row.armed} | ${trend(row.recent) || '–'} | ` +
        `${row.last ? cell(`${row.last.day}: ${row.last.what}`) : '–'} |`,
    ),
    '',
    'Last sessions, oldest first: ✗ broken, ✓ kept, · no call came near it.',
    ...(todo.length > 0 ? ['', '## What to change', '', ...todo.map(line => `- ${line}`)] : []),
    '',
    'Counted from tool calls on one machine. A broken rule means a call matched it, which you may have asked for.',
  ].join('\n')
}

/** Which rules go red most often: the ones to rewrite first, then the ones no call ever comes near. */
export const report = ({ rules, skipped }: Parsed, { sessions, rules: held, since }: Past) => {
  if (rules.length === 0) return 'Rulelight history: no checkable rules in this folder.'
  if (sessions === 0) return 'Rulelight history: nothing counted in this folder yet. It starts with the next tool call.'
  const rows = rules
    .map(rule => ({ label: rule.label, ...(held[rule.text] ?? NONE) }))
    .sort(byMostBroken)
    .map(({ label, armed, tested, broken, breaks, recent, last }) =>
      (broken > 0
        ? `❌ ${label}: broken in ${broken} of ${plural(armed, 'session')} (${plural(breaks, 'call')}), tested in ${tested}`
        : tested > 0
          ? `✅ ${label}: tested in ${tested} of ${plural(armed, 'session')}, never broken`
          : armed > 0
            ? `⚪ ${label}: no call came near it in ${plural(armed, 'session')}`
            : `⚪ ${label}: new, not counted yet`) +
      ((recent?.length ?? 0) > 1 ? ` · last ${recent?.length}: ${trend(recent)}` : '') +
      (last ? `\n   latest break ${last.day}: ${last.what}` : ''),
    )
  return [
    `Rulelight history: ${plural(sessions, 'session')} in this folder${since ? ` since ${since}` : ''}, most broken first`,
    ...rows,
    ...(skipped.length > 0 ? [`➖ ${plural(skipped.length, 'rule')} not checkable, so not counted`] : []),
    'A rule you rewrite starts again at zero. "No call came near it" does not mean the agent never read it. ' +
      'For sessions before counting began, run /rulelight replay.',
  ].join('\n')
}
