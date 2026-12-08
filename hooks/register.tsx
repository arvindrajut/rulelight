import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Parsed, Trip } from '../types'
import { check, parseRules } from './rules'

const NAME = 'rulelight'
const NONE: Parsed = { rules: [], unchecked: 0 }
const parsed = atom({ plugin: 'rulelight', key: 'parsed' } as const, NONE)
const trips = atom({ plugin: 'rulelight', key: 'trips' } as const, [])
const isBlocking = atom({ plugin: 'rulelight', key: 'isBlocking' } as const, false)
const isOpen = atom({ plugin: 'rulelight', key: 'isOpen' } as const, false)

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
  await update($, parsed, () => next)
  return next
}

const counts = (list: Trip[]) => {
  const by = new Map<number, Trip[]>()
  for (const trip of list) by.set(trip.rule, [...(by.get(trip.rule) ?? []), trip])
  return by
}

const scorecard = ({ rules, unchecked }: Parsed, list: Trip[]) => {
  const by = counts(list)
  const rows = rules.map((rule, i) => {
    const hits = by.get(i) ?? []
    return hits.length === 0
      ? `✅ ${rule.label}`
      : `❌ ${rule.label} (broken ${hits.length}×, first by ${hits[0]?.what})`
  })
  return [
    `Rulelight: ${rules.length} rules checked, ${by.size} broken this session`,
    ...rows,
    ...(unchecked > 0 ? [`➖ ${unchecked} more rules it cannot check automatically`] : []),
  ].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: NAME,
      description: 'Rules from CLAUDE.md as live lights: status, block, reload, replay',
      argumentHint: '[block | reload | replay [--all]]',
    })
    const loaded = await load($)
    $.ui.toast(`Rulelight: ${loaded.rules.length} rules armed`)

    return next(e)
  })

  on('command.run', { command: NAME }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'block') {
      const now = !(await read($, isBlocking))
      await update($, isBlocking, () => now)
      return { text: now ? 'Rulelight now blocks calls that break a rule.' : 'Rulelight only flags again.' }
    }
    if (arg === 'reload') {
      const { rules, unchecked } = await load($)
      return { text: `Rulelight read ${rules.length} checkable rules (${unchecked} not checkable).` }
    }
    if (arg.startsWith('replay')) {
      const argv = ['node', '--experimental-strip-types', '--no-warnings', `${$.plugin.root}/scripts/replay.ts`]
      const ran = await $.process.run([...argv, ...(arg.includes('--all') ? ['--all'] : [])], { timeoutMs: 120_000 })
      return { text: ran.exitCode === 0 ? ran.stdout : `Replay failed: ${ran.stderr.slice(0, 400)}` }
    }
    return { text: scorecard(await read($, parsed), await read($, trips)) }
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
    const hits = rules.flatMap((rule, i): Trip[] => {
      const what = check(rule, call)
      return what === null ? [] : [{ rule: i, label: rule.label, what }]
    })
    const first = hits[0]
    if (first === undefined) return next(e)

    await update($, trips, list => [...list, ...hits].slice(-200))
    $.ui.toast(`Rule broken: ${first.label}`)

    return (await read($, isBlocking))
      ? { deny: `${NAME}: this call breaks the project rule "${first.label}" (${first.what}). Do not retry it; tell the user.` }
      : next(e)
    // A light that fails must never stop work: the call goes on.
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const state = await read($, parsed)
    if (e.props.hasSurvey || state.rules.length === 0) return next(e)

    const list = await read($, trips)
    const by = counts(list)
    const open = await read($, isOpen)
    const blocking = await read($, isBlocking)
    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        <Box>
          <Text weight="bold">Rulelight </Text>
          {state.rules.map((_, i) => (
            <Text color={by.has(i) ? 'error' : 'success'}>● </Text>
          ))}
          <Text color={by.size > 0 ? 'error' : undefined} dimColor={by.size === 0}>
            {by.size === 0 ? `${state.rules.length} rules kept` : `${by.size} of ${state.rules.length} rules broken`}
            {state.unchecked > 0 ? ` · ${state.unchecked} not checkable` : ''}{' '}
          </Text>
          <Button key="open" label={open ? 'Hide' : 'Rules'} onPress={() => update($, isOpen, now => !now)} />
          <Text> </Text>
          <Button
            key="block"
            label={blocking ? 'Blocking' : 'Flag only'}
            onPress={() => update($, isBlocking, now => !now)}
          />
          <Text> </Text>
          <Button
            key="copy"
            label="Copy scorecard"
            onPress={async () => {
              const done = await $.ui.copy({ text: scorecard(state, list), surface: e.surface })
              $.ui.toast(done.isCopied ? 'Scorecard copied' : 'Could not copy the scorecard')
            }}
          />
        </Box>
        {open &&
          state.rules.map((rule, i) => {
            const hits = by.get(i) ?? []
            return (
              <Text color={hits.length > 0 ? 'error' : undefined} dimColor={hits.length === 0}>
                {hits.length > 0 ? '●' : '○'} {rule.label}
                {hits.length > 0 ? ` · ${hits.length}× · ${hits.at(-1)?.what}` : ''}
              </Text>
            )
          })}
      </Box>
    )
  })
}
