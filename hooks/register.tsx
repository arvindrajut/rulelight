import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Level, Parsed, Seen, Trip } from '../types'
import { NO_PAST, asPast, report, tally } from './history'
import type { News } from './history'
import { check, parseRules, touches } from './rules'

const NAME = 'rulelight'
const NONE: Parsed = { rules: [], skipped: [] }
const UNSEEN: Seen = { calls: 0, touched: {} }
const LEVELS: Level[] = ['flag', 'warn', 'block']
const LEVEL_LABEL: Record<Level, string> = { flag: 'Flag only', warn: 'Warn agent', block: 'Block' }
// A band has a size limit its rows share: past this many lights the rest are counted.
const MAX_LIGHTS = 24
const MAX_SKIPPED = 8
// Change a tag when the value's fields change: it declines what an earlier version stored.
const parsed = atom({ plugin: 'rulelight', key: 'parsed' } as const, NONE, { shape: 'parsed-2' })
const trips = atom({ plugin: 'rulelight', key: 'trips' } as const, [], { shape: 'trips-2' })
const seen = atom({ plugin: 'rulelight', key: 'seen' } as const, UNSEEN, { shape: 'seen-1' })
const past = atom({ plugin: 'rulelight', key: 'past' } as const, NO_PAST, { shape: 'past-1' })
// The folder the session started in names its history; a later `cd` does not move it.
const home = atom({ plugin: 'rulelight', key: 'home' } as const, null)
const isCounted = atom({ plugin: 'rulelight', key: 'isCounted' } as const, false)
const level = atom({ plugin: 'rulelight', key: 'level' } as const, 'flag')
const isOpen = atom({ plugin: 'rulelight', key: 'isOpen' } as const, false)
const selected = atom({ plugin: 'rulelight', key: 'selected' } as const, null)

/** Reads the rules as the engine reads them: every CLAUDE.md and AGENTS.md from the root down to here. */
const load = async ($: EngineInterface): Promise<Parsed> => {
  const names = ['CLAUDE.md', 'AGENTS.md']
  const cwd = await $.session.cwd()
  const above = await $.fs.ancestors({ names }).catch(() => [])
  const texts = above.map(file => file.content)
  for (const name of names) {
    const isRead = above.some(file => file.name === name && file.dir.replace(/\/+$/, '') === cwd)
    if (!isRead) texts.push(await $.fs.read(name).catch(() => ''))
  }
  const next = parseRules(texts.join('\n'))
  // Written only when the rules changed, so an unchanged file redraws nothing.
  if (JSON.stringify(next) !== JSON.stringify(await read($, parsed))) await update($, parsed, () => next)
  return next
}

/** The history is kept per project folder, in the plugin's own store on this machine. */
const pastKey = async ($: EngineInterface) => `past:${(await read($, home)) ?? (await $.session.cwd())}`
/** Adds one call's news to the project's history. Sessions share the store, so a lost race is tried again. */
const record = async ($: EngineInterface, news: News): Promise<boolean> => {
  const key = await pastKey($)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const held = await $.store.get(key, { isVersioned: true })
    const next = tally(asPast(held.value), news)
    const { isSet } = await $.store.set(key, next, { ifVersion: held.version })
    if (isSet) {
      await update($, past, () => next)
      return true
    }
  }
  return false
}

/** Trips by the text of the rule they broke: a rule keeps its history when the file is reordered. */
const byRule = (list: Trip[]) => {
  const by = new Map<string, Trip[]>()
  for (const trip of list) by.set(trip.rule, [...(by.get(trip.rule) ?? []), trip])
  return by
}

const scorecard = ({ rules, skipped }: Parsed, list: Trip[], { calls, touched }: Seen) => {
  const by = byRule(list)
  const rows = rules.map(rule => {
    const hits = by.get(rule.text) ?? []
    if (hits.length > 0) return `❌ ${rule.label} (broken ${hits.length}×, first by ${hits[0]?.what})`
    const tested = touched[rule.text] ?? 0
    return tested > 0 ? `✅ ${rule.label} (tested ${tested}×, kept)` : `⚪ ${rule.label} (not tested yet)`
  })
  const broken = rules.filter(rule => by.has(rule.text)).length
  return [
    `Rulelight: ${rules.length} rules, ${broken} broken, ${calls} calls checked this session`,
    ...rows,
    ...skipped.map(label => `➖ ${label} (not checkable)`),
  ].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: NAME,
      description: 'Rules from CLAUDE.md as live lights: scorecard, history, level, reload, replay',
      argumentHint: '[history | flag | warn | block | reload | replay [--all]]',
    })
    const { rules } = await load($)
    if (rules.length > 0) $.ui.toast(`Rulelight: ${rules.length} rules armed`)
    // The history is extra: a store that cannot be read leaves the lights working.
    if (typeof e.cwd === 'string') await update($, home, now => now ?? e.cwd.replace(/\/+$/, ''))
    const held = await pastKey($).then(key => $.store.get(key)).catch(() => undefined)
    await update($, past, () => asPast(held))

    return next(e)
  })

  // The rules are read again at each prompt, so an edit to CLAUDE.md is live by the next turn.
  on('prompt.submit', async ($, e, next) => {
    await load($).catch(() => undefined)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, trips, () => [])
      await update($, seen, () => UNSEEN)
      await update($, selected, () => null)
      await update($, isCounted, () => false)
    }

    return next(e)
  })

  on('command.run', { command: NAME }, async ($, e) => {
    const arg = e.args.trim()
    const asked = LEVELS.find(one => one === arg)
    if (asked) {
      await update($, level, () => asked)
      return { text: `Rulelight level: ${LEVEL_LABEL[asked]}.` }
    }
    if (arg === 'reload') {
      const { rules, skipped } = await load($)
      return { text: `Rulelight read ${rules.length} checkable rules (${skipped.length} not checkable).` }
    }
    if (arg === 'history') {
      // Read fresh: another session in this folder may have added to it.
      const held = await pastKey($).then(key => $.store.get(key)).catch(() => undefined)
      const now = held === undefined ? await read($, past) : asPast(held)
      await update($, past, () => now)
      return { text: report(await read($, parsed), now) }
    }
    if (arg.startsWith('replay')) {
      const argv = ['node', '--experimental-strip-types', '--no-warnings', `${$.plugin.root}/scripts/replay.ts`]
      const ran = await $.process.run([...argv, ...(arg.includes('--all') ? ['--all'] : [])], { timeoutMs: 120_000 })
      return { text: ran.exitCode === 0 ? ran.stdout : `Replay failed: ${ran.stderr.slice(0, 400)}` }
    }
    return { text: scorecard(await read($, parsed), await read($, trips), await read($, seen)) }
  })

  on('tool.call', async ($, e, next) => {
    const { rules } = await read($, parsed)
    if (rules.length === 0) return next(e)

    const input = e as unknown as Record<string, unknown>
    const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : undefined)
    const file_path = text('file_path') ?? text('notebook_path')
    const hasAppendOnly = rules.some(rule => rule.checks.some(c => c.kind === 'appendOnly'))
    const call = {
      tool: String(e.tool),
      cwd: await $.session.cwd(),
      command: text('command'),
      file_path,
      old_string: text('old_string'),
      new_string: text('new_string'),
      content: text('content'),
      // A file not there yet has nothing above its end.
      before: hasAppendOnly && file_path ? await $.fs.read(file_path).catch(() => '') : undefined,
    }
    const hits = rules.flatMap((rule): Trip[] => {
      const what = check(rule, call)
      return what === null ? [] : [{ rule: rule.text, label: rule.label, what, id: e.tool_use_id }]
    })
    // A rule counts as tested when a call came near it, whether it kept the rule or broke it.
    const near = rules.filter(rule => hits.some(hit => hit.rule === rule.text) || touches(rule, call))
    // The history counts sessions, so it needs what is new to this one: its first call, a rule's first test or break.
    const before = await read($, seen)
    const wasBroken = new Set((await read($, trips)).map(trip => trip.rule))
    const isNewSession = !(await read($, isCounted))
    const tested = near.filter(rule => before.touched[rule.text] === undefined).map(rule => rule.text)
    if (isNewSession || tested.length > 0 || hits.length > 0) {
      const firsts = new Set<string>()
      const broken = hits.map(hit => {
        const isFirst = !wasBroken.has(hit.rule) && !firsts.has(hit.rule)
        firsts.add(hit.rule)
        return { rule: hit.rule, isFirst }
      })
      const today = new Date().toISOString().slice(0, 10)
      // The history is extra: a store that cannot be written leaves the lights working, and the session is counted on a later call.
      const isSaved = await record($, { rules: rules.map(rule => rule.text), isNewSession, tested, broken, today }).catch(() => false)
      if (isSaved && isNewSession) await update($, isCounted, () => true)
    }
    await update($, seen, now => ({
      calls: now.calls + 1,
      touched: { ...now.touched, ...Object.fromEntries(near.map(rule => [rule.text, (now.touched[rule.text] ?? 0) + 1])) },
    }))
    const first = hits[0]
    if (first === undefined) return next(e)

    await update($, trips, list => [...list, ...hits].slice(-200))
    $.ui.toast(`Rule broken: ${first.label}`)

    const mode = await read($, level)
    const rule = `the project rule "${first.label}" (${first.what})`
    if (mode === 'block') {
      return { deny: `${NAME}: this call breaks ${rule}. It was not run. Do not retry it; tell the user.` }
    }
    const ran = await next(e)
    if (mode !== 'warn' || ran.deny !== undefined) return ran

    return {
      ...ran,
      context: [...(ran.context ?? []), `${NAME}: that call broke ${rule}. Tell the user, and do not repeat it.`],
    }
    // A light that fails must never stop work: the call goes on.
  }).catch(($, e, next) => next(e))

  // The call that broke a rule is marked where it happened.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const hit = (await read($, trips)).find(trip => trip.id === e.props.tool_use_id)
    if (hit === undefined) return next(e)

    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {await next(e)}
        <Text color="error">● Rulelight: broke the rule "{hit.label}"</Text>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const state = await read($, parsed)
    if (e.props.hasSurvey || state.rules.length === 0) return next(e)

    const list = await read($, trips)
    const tally = await read($, seen)
    const held = (await read($, past)).rules
    const by = byRule(list)
    const broken = state.rules.filter(rule => by.has(rule.text)).length
    const open = await read($, isOpen)
    const mode = await read($, level)
    const pickedText = await read($, selected)
    const picked = open ? undefined : state.rules.find(rule => rule.text === pickedText)
    const { Box, Button, Text } = $.ui.resolve(e)

    // Three states: armed and never tested (hollow), tested and kept (green), broken (red).
    const row = (rule: Parsed['rules'][number]) => {
      const hits = by.get(rule.text) ?? []
      const tested = tally.touched[rule.text] ?? 0
      const isBroken = hits.length > 0
      return (
        <Text color={isBroken ? 'error' : tested > 0 ? 'success' : undefined} dimColor={!isBroken && tested === 0}>
          {isBroken || tested > 0 ? '●' : '○'} {rule.label}
          {isBroken
            ? ` · broken ${hits.length}× · ${hits.at(-1)?.what}`
            : tested > 0
              ? ` · kept · tested ${tested}×`
              : ' · not tested yet'}
          {(held[rule.text]?.armed ?? 0) > 1
            ? ` · all sessions: broken in ${held[rule.text]?.broken} of ${held[rule.text]?.armed}`
            : ''}
        </Text>
      )
    }

    return (
      <Box flexDirection="column">
        <Box>
          <Text weight="bold">Rulelight </Text>
          {state.rules.slice(0, MAX_LIGHTS).map((rule, i) => (
            <Button
              key={`rule-${i}`}
              plain
              onPress={() => update($, selected, now => (now === rule.text ? null : rule.text))}
            >
              {by.has(rule.text) ? (
                <Text color="error">● </Text>
              ) : (tally.touched[rule.text] ?? 0) > 0 ? (
                <Text color="success">● </Text>
              ) : (
                <Text dimColor>○ </Text>
              )}
            </Button>
          ))}
          <Text color={broken > 0 ? 'error' : undefined} dimColor={broken === 0}>
            {state.rules.length > MAX_LIGHTS ? `+${state.rules.length - MAX_LIGHTS} ` : ''}
            {broken === 0 ? `${state.rules.length} rules kept` : `${broken} of ${state.rules.length} rules broken`}
            {` · ${tally.calls} calls checked`}
            {state.skipped.length > 0 ? ` · ${state.skipped.length} not checkable` : ''}{' '}
          </Text>
          <Button key="open" label={open ? 'Hide' : 'Rules'} onPress={() => update($, isOpen, now => !now)} />
          <Text> </Text>
          <Button
            key="level"
            label={LEVEL_LABEL[mode]}
            onPress={() => update($, level, now => LEVELS[(LEVELS.indexOf(now) + 1) % LEVELS.length] ?? 'flag')}
          />
          <Text> </Text>
          <Button
            key="copy"
            label="Copy scorecard"
            onPress={async () => {
              const done = await $.ui.copy({ text: scorecard(state, list, tally), surface: e.surface })
              $.ui.toast(done.isCopied ? 'Scorecard copied' : 'Could not copy the scorecard')
            }}
          />
        </Box>
        {picked && row(picked)}
        {open && state.rules.map(row)}
        {open && state.skipped.slice(0, MAX_SKIPPED).map(label => <Text dimColor>– {label} · not checkable</Text>)}
        {open && state.skipped.length > MAX_SKIPPED && (
          <Text dimColor>– {state.skipped.length - MAX_SKIPPED} more not checkable</Text>
        )}
      </Box>
    )
  })
}
