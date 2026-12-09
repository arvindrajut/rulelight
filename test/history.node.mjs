// Run: node --experimental-strip-types --test test/history.node.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NO_PAST, advice, asPast, markdown, report, tally, trend } from '../hooks/history.ts'

const A = 'Never run `./deploy`.'
const B = 'Do not touch `.env`.'
const news = more => ({ rules: [A, B], isNewSession: false, tested: [], broken: [], today: '2026-12-08', ...more })

test('a stored value of the wrong shape gives no history, and a bad entry is dropped alone', () => {
  for (const bad of [undefined, null, 'x', 3, [], { sessions: 'many', rules: {} }, { sessions: 2 }, { sessions: -1, rules: {} }]) {
    assert.deepEqual(asPast(bad), NO_PAST)
  }
  const mixed = { sessions: 2, rules: { [A]: { armed: 2, tested: 1, broken: 1, breaks: 4 }, [B]: { armed: 'x' }, c: null } }
  assert.deepEqual(asPast(mixed), { sessions: 2, rules: { [A]: { armed: 2, tested: 1, broken: 1, breaks: 4 } } })
})

test('a session is counted once, a broken rule once per session, and every breaking call', () => {
  let past = tally(NO_PAST, news({ isNewSession: true, tested: [A], broken: [{ rule: A, isFirst: true }] }))
  past = tally(past, news({ broken: [{ rule: A, isFirst: false }] }))
  assert.deepEqual(past, {
    sessions: 1,
    since: '2026-12-08',
    rules: {
      [A]: { armed: 1, tested: 1, broken: 1, breaks: 2, recent: 'b' },
      [B]: { armed: 1, tested: 0, broken: 0, breaks: 0, recent: 'u' },
    },
  })
  // The next session keeps the rule: armed and tested rise, broken does not.
  past = tally(past, news({ isNewSession: true, tested: [A], today: '2026-12-20' }))
  assert.deepEqual(past.rules[A], { armed: 2, tested: 2, broken: 1, breaks: 2, recent: 'bk' })
  assert.equal(past.sessions, 2)
  assert.equal(past.since, '2026-12-08')
})

test('a rule added in the middle of a session is armed in that session', () => {
  const past = tally(tally(NO_PAST, news({ isNewSession: true })), news({ rules: [A, B, 'new'], tested: ['new'] }))
  assert.deepEqual(past.rules.new, { armed: 1, tested: 1, broken: 0, breaks: 0, recent: 'k' })
})

test('the input is not changed, so a lost race can be tried again from a fresh read', () => {
  const start = tally(NO_PAST, news({ isNewSession: true }))
  const copy = structuredClone(start)
  tally(start, news({ tested: [A], broken: [{ rule: A, isFirst: true }] }))
  assert.deepEqual(start, copy)
})

test('rules long gone are forgotten only once the history is large', () => {
  const old = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`old ${i}`, { armed: 1, tested: 0, broken: 0, breaks: 0 }]))
  const small = tally({ sessions: 1, rules: { gone: old['old 0'] } }, news({ isNewSession: true }))
  assert.ok('gone' in small.rules)
  const large = tally({ sessions: 1, rules: old }, news({ isNewSession: true }))
  assert.deepEqual(Object.keys(large.rules), [A, B])
})

test('the report lists the most broken rule first and says what it cannot know', () => {
  const parsed = {
    rules: [
      { label: 'kept', text: 'k', checks: [] },
      { label: 'unseen', text: 'u', checks: [] },
      { label: 'worst', text: 'w', checks: [] },
      { label: 'bad', text: 'b', checks: [] },
      { label: 'fresh', text: 'f', checks: [] },
    ],
    skipped: ['tidy'],
  }
  const past = {
    sessions: 9,
    since: '2026-12-01',
    rules: {
      k: { armed: 9, tested: 4, broken: 0, breaks: 0 },
      u: { armed: 9, tested: 0, broken: 0, breaks: 0 },
      w: { armed: 9, tested: 9, broken: 5, breaks: 11 },
      b: { armed: 1, tested: 1, broken: 1, breaks: 1 },
    },
  }
  const lines = report(parsed, past).split('\n')
  assert.equal(lines[0], 'Rulelight history: 9 sessions in this folder since 2026-12-01, most broken first')
  assert.equal(lines[1], '❌ worst: broken in 5 of 9 sessions (11 calls), tested in 9')
  assert.equal(lines[2], '❌ bad: broken in 1 of 1 session (1 call), tested in 1')
  assert.equal(lines[3], '✅ kept: tested in 4 of 9 sessions, never broken')
  assert.equal(lines[4], '⚪ unseen: no call came near it in 9 sessions')
  assert.equal(lines[5], '⚪ fresh: new, not counted yet')
  assert.match(lines[6], /1 rule not checkable/)
  assert.match(report(parsed, NO_PAST), /nothing counted/)
  assert.match(report({ rules: [], skipped: [] }, past), /no checkable rules/)
})

test('the trend holds one mark per session, the worst the session reached, and at most ten', () => {
  let past = NO_PAST
  // Session 1 never comes near A; session 2 keeps it; session 3 keeps it, then breaks it, then keeps it again.
  past = tally(past, news({ isNewSession: true }))
  past = tally(past, news({ isNewSession: true, tested: [A] }))
  past = tally(past, news({ isNewSession: true, tested: [A] }))
  past = tally(past, news({ broken: [{ rule: A, isFirst: true, what: 'Bash: ./deploy prod' }], today: '2026-12-09' }))
  past = tally(past, news({ tested: [A] }))
  assert.equal(past.rules[A].recent, 'ukb')
  assert.equal(trend(past.rules[A].recent), '·✓✗')
  assert.deepEqual(past.rules[A].last, { day: '2026-12-09', what: 'Bash: ./deploy prod' })
  assert.equal(past.rules[B].recent, 'uuu')
  for (let i = 0; i < 12; i += 1) past = tally(past, news({ isNewSession: true }))
  assert.equal(past.rules[A].recent, 'uuuuuuuuuu')
  // The latest break outlives the trend, and both survive a read back from the store.
  assert.deepEqual(asPast(JSON.parse(JSON.stringify(past))), past)
  assert.equal(asPast({ sessions: 1, rules: { [A]: { armed: 1, tested: 0, broken: 0, breaks: 0, recent: 'xyz', last: 4 } } }).rules[A].recent, undefined)
  assert.match(report({ rules: [{ label: 'deploy', text: A, checks: [] }], skipped: [] }, past), /latest break 2026-12-09: Bash: \.\/deploy prod/)
})

test('the advice names what to rewrite, what never came up and what cannot be checked', () => {
  const parsed = {
    rules: [
      { label: 'often', text: 'o', checks: [] },
      { label: 'once', text: 'n', checks: [] },
      { label: 'idle', text: 'i', checks: [] },
      { label: 'fine', text: 'f', checks: [] },
    ],
    skipped: ['tidy'],
  }
  const past = {
    sessions: 12,
    since: '2026-12-01',
    rules: {
      o: { armed: 12, tested: 8, broken: 5, breaks: 9, recent: 'bkbbkubkbb', last: { day: '2026-12-09', what: 'Bash: npm i | x' } },
      n: { armed: 12, tested: 6, broken: 1, breaks: 1, recent: 'kkkkukkkkb' },
      i: { armed: 12, tested: 0, broken: 0, breaks: 0, recent: 'uuuuuuuuuu' },
      f: { armed: 12, tested: 7, broken: 0, breaks: 0, recent: 'kkukkkkukk' },
    },
  }
  assert.deepEqual(advice(parsed, past), [
    'Rewrite or block "often": broken in 5 of the 8 sessions that tested it.',
    'Watch "once": the latest session broke it.',
    '"idle" never came up in 12 sessions. It may not need to be a rule.',
    '"tidy" cannot be checked. Name the command or path in backticks to get a light for it.',
  ])
  const text = markdown(parsed, past, '/Users/me/code/shop')
  assert.match(text, /^# Rulelight report: shop\n/)
  assert.match(text, /12 sessions since 2026-12-01 · 4 checkable rules · 2 broken at least once · 1 not checkable/)
  // A pipe in a command must not split the table row.
  assert.ok(text.includes('| often | 5 of 12 | 8 of 12 | ✗✓✗✗✓·✗✓✗✗ | 2026-12-09: Bash: npm i \\| x |'))
  assert.ok(text.includes('| fine | 0 of 12 | 7 of 12 | ✓✓·✓✓✓✓·✓✓ | – |'))
  assert.match(text, /## What to change\n\n- Rewrite or block "often"/)
  assert.doesNotMatch(markdown(parsed, { sessions: 1, rules: {} }, '/x').replace('"tidy"', ''), /Rewrite or block/)
})
