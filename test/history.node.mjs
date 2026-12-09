// Run: node --experimental-strip-types --test test/history.node.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NO_PAST, asPast, report, tally } from '../hooks/history.ts'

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
    rules: { [A]: { armed: 1, tested: 1, broken: 1, breaks: 2 }, [B]: { armed: 1, tested: 0, broken: 0, breaks: 0 } },
  })
  // The next session keeps the rule: armed and tested rise, broken does not.
  past = tally(past, news({ isNewSession: true, tested: [A], today: '2026-12-20' }))
  assert.deepEqual(past.rules[A], { armed: 2, tested: 2, broken: 1, breaks: 2 })
  assert.equal(past.sessions, 2)
  assert.equal(past.since, '2026-12-08')
})

test('a rule added in the middle of a session is armed in that session', () => {
  const past = tally(tally(NO_PAST, news({ isNewSession: true })), news({ rules: [A, B, 'new'], tested: ['new'] }))
  assert.deepEqual(past.rules.new, { armed: 1, tested: 1, broken: 0, breaks: 0 })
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
