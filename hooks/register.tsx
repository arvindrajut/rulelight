import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Level, Parsed, Past, Seen, Trip } from '../types'
import { NO_PAST, advice, asPast, markdown, report, tally, trend } from './history'
import type { News } from './history'
import { check, editRule, redact, toolOf, firstsRun, inScope, isAutomation, isEdit, isReviewer, parseSources, prsOpened, tabsAfter, touches } from './rules'
import type { Step } from './rules'
import type { Source } from './rules'

const NAME = 'rulelight'
const PANE = 'rulelight'
const PANE_TITLE = 'Rulelight'
const NONE: Parsed = { rules: [], skipped: [] }
const UNSEEN: Seen = { calls: 0, touched: {} }
const LEVELS: Level[] = ['flag', 'warn', 'block']
const LEVEL_LABEL: Record<Level, string> = { flag: 'Flag only', warn: 'Warn agent', block: 'Block' }
// A band has a size limit its rows share: past this many lights the rest are counted.
const MAX_SKIPPED = 8
// Change a tag when the value's fields change: it declines what an earlier version stored.
const parsed = atom({ plugin: 'rulelight', key: 'parsed' } as const, NONE, { shape: 'parsed-5' })
const trips = atom({ plugin: 'rulelight', key: 'trips' } as const, [], { shape: 'trips-2' })
const seen = atom({ plugin: 'rulelight', key: 'seen' } as const, UNSEEN, { shape: 'seen-1' })
const past = atom({ plugin: 'rulelight', key: 'past' } as const, NO_PAST, { shape: 'past-2' })
// The "run this first" commands that have run since the last file edit.
const done = atom({ plugin: 'rulelight', key: 'done' } as const, [])
// Whether a reviewer agent has run since the person's last message: workflow rules ask for one before a send.
const reviewed = atom({ plugin: 'rulelight', key: 'reviewed' } as const, false)
// Browser tabs with a filled form not yet sent, and new pull requests per repository, this session.
const filledTabs = atom({ plugin: 'rulelight', key: 'filledTabs' } as const, [])
const prs = atom({ plugin: 'rulelight', key: 'prs' } as const, {})
// The folder the session started in names its history; a later `cd` does not move it.
const home = atom({ plugin: 'rulelight', key: 'home' } as const, null)
const isCounted = atom({ plugin: 'rulelight', key: 'isCounted' } as const, false)
const level = atom({ plugin: 'rulelight', key: 'level' } as const, 'flag')
const isOpen = atom({ plugin: 'rulelight', key: 'isOpen' } as const, false)
const isProjectOpen = atom({ plugin: 'rulelight', key: 'isProjectOpen' } as const, false)
// The rule being edited in the band, by its text; NEW for a rule being added.
const editing = atom({ plugin: 'rulelight', key: 'editing' } as const, null)
const NEW = '\u0000new'
// The rule whose removal waits for a second press.
const confirming = atom({ plugin: 'rulelight', key: 'confirming' } as const, null)
const selected = atom({ plugin: 'rulelight', key: 'selected' } as const, null)

// Every instruction file Claude Code loads, in each folder from the root down to the project.
const NAMES = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md']

/** The `.md` files under a rules folder, subfolders and links included, in name order. */
const ruleFiles = async ($: EngineInterface, dir: string, visited = new Set<string>()): Promise<string[]> => {
  const entries = await $.fs.list(dir).catch(() => [])
  const found: string[] = []
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${dir}/${entry.name}`
    let kind: string = entry.kind
    if (entry.isLink) {
      // A linked rules file or folder counts, once: a link loop ends at a folder already read.
      const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
      if (stat?.realPath === undefined || visited.has(stat.realPath)) continue
      visited.add(stat.realPath)
      kind = stat.kind
    }
    if (kind === 'dir') found.push(...(await ruleFiles($, path, visited)))
    else if (kind === 'file' && entry.name.endsWith('.md')) found.push(path)
  }
  return found
}

/**
 * Reads the rules as the engine reads them: the user's own (`~/.claude/CLAUDE.md`, `~/.claude/rules/`),
 * every CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md and AGENTS.md from the root down to here with
 * their `@` imports, and the project's `.claude/rules/`.
 */
const load = async ($: EngineInterface): Promise<Parsed> => {
  const cwd = (await $.session.cwd()).replace(/\/+$/, '')
  const home = (await $.env.get('HOME').catch(() => undefined))?.replace(/\/+$/, '')
  const shown = (path: string) =>
    path.startsWith(`${cwd}/`)
      ? path.slice(cwd.length + 1)
      : home && path.startsWith(`${home}/`)
        ? `~/${path.slice(home.length + 1)}`
        : path
  const sources: Source[] = []
  const add = async (path: string) => {
    const text = await $.fs.read(path).catch(() => '')
    if (text.trim()) sources.push({ name: shown(path), text, path })
  }
  if (home) {
    await add(`${home}/.claude/CLAUDE.md`)
    for (const path of await ruleFiles($, `${home}/.claude/rules`)) await add(path)
  }
  const above = await $.fs.ancestors({ names: NAMES }).catch(() => [])
  for (const file of above) {
    const parts = file.parts?.length ? file.parts : [{ path: `${file.dir.replace(/\/+$/, '')}/${file.name}`, content: file.content }]
    for (const part of parts) sources.push({ name: shown(part.path), text: part.content, path: part.path })
  }
  for (const name of NAMES) {
    const isRead = above.some(file => file.name === name && file.dir.replace(/\/+$/, '') === cwd)
    if (!isRead) await add(`${cwd}/${name}`)
  }
  for (const path of await ruleFiles($, `${cwd}/.claude/rules`)) await add(path)
  const next = parseSources(sources)
  // Written only when the rules changed, so an unchanged file redraws nothing.
  if (JSON.stringify(next) !== JSON.stringify(await read($, parsed))) await update($, parsed, () => next)
  return next
}

/** The files the rules came from, in load order. */
const filesOf = ({ rules }: Parsed) => [...new Set(rules.flatMap(rule => (rule.source ? [rule.source] : [])))]
type Rule = Parsed['rules'][number]
const scopeOf = (rule: Rule) => (rule.paths?.length ? ` · only ${rule.paths.join(', ')}` : '')

/** The browser actions in a call: itself for a browser tool, or each item of a batch. */
const stepsOf = (tool: string, input: Record<string, unknown>): Step[] => {
  const one = (name: string, raw: unknown): Step => {
    const it = (raw ?? {}) as Record<string, unknown>
    const str = (k: string) => (typeof it[k] === 'string' ? (it[k] as string) : undefined)
    return {
      tool: name,
      action: str('action'),
      // Claude in Chrome numbers its tabs; the built-in browser names them.
      tabId: typeof it.tabId === 'number' || typeof it.tabId === 'string' ? it.tabId : undefined,
      newTab: it.newTab === true,
      summary: str('action_summary'),
      typed: str('text') ?? (typeof it.value === 'string' ? it.value : undefined),
    }
  }
  if (Array.isArray(input.actions)) {
    return input.actions.map(item => {
      const it = (item ?? {}) as { name?: unknown; input?: unknown }
      return one(typeof it.name === 'string' ? it.name : '', it.input)
    })
  }
  return /computer|browser|navigate|form_input|tabs_|Claude_Browser|chrome/i.test(tool) ? [one(tool, input)] : []
}

/** The history as stored, cut down to the tool for each latest break: entries from before 0.6 held call text. */
const masked = (value: unknown): Past => {
  const past = asPast(value)
  const rules = Object.fromEntries(
    Object.entries(past.rules).map(([text, one]) => [text, one.last ? { ...one, last: { ...one.last, what: toolOf(one.last.what) } } : one]),
  )
  return { ...past, rules }
}

/** Rewrites each stored project history whose breaks still hold more than a tool name. Failures are left for next time. */
const scrub = async ($: EngineInterface) => {
  for (const key of await $.store.keys()) {
    if (!key.startsWith('past:')) continue
    const held = await $.store.get(key, { isVersioned: true }).catch(() => undefined)
    if (held === undefined || held.value === undefined) continue
    const clean = masked(held.value)
    // Compared with what is stored, so an entry the reader would drop is rewritten too.
    if (JSON.stringify(clean) === JSON.stringify(held.value)) continue
    await $.store.set(key, clean, { ifVersion: held.version }).catch(() => undefined)
  }
}

/** The history is kept per project folder, in the plugin's own store on this machine. */
const pastKey = async ($: EngineInterface) => `past:${(await read($, home)) ?? (await $.session.cwd())}`
/** Adds one call's news to the project's history. Sessions share the store, so a lost race is tried again. */
const record = async ($: EngineInterface, news: News): Promise<boolean> => {
  const key = await pastKey($)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const held = await $.store.get(key, { isVersioned: true })
    const next = tally(masked(held.value), news)
    const { isSet } = await $.store.set(key, next, { ifVersion: held.version })
    if (isSet) {
      await update($, past, () => next)
      return true
    }
  }
  return false
}

/** The history read fresh: another session in this folder may have added to it. */
const fresh = async ($: EngineInterface) => {
  const held = await pastKey($).then(key => $.store.get(key)).catch(() => undefined)
  const now = held === undefined ? await read($, past) : masked(held)
  await update($, past, () => now)
  return now
}
const folder = async ($: EngineInterface) => (await read($, home)) ?? (await $.session.cwd())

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
    `Rulelight: ${rules.length} rules, ${broken} broken, ${calls} ${calls === 1 ? 'call' : 'calls'} checked this session`,
    `Read from: ${filesOf({ rules, skipped }).join(', ') || 'no files'}`,
    ...rows,
    ...skipped.map(label => `➖ ${label} (not checkable)`),
  ].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: NAME,
      description: 'Rules from CLAUDE.md as live lights: scorecard, panel, history, report, level, reload, replay',
      argumentHint: '[panel | history | report | flag | warn | block | reload | replay [--all]]',
    })
    const state = await load($)
    const files = filesOf(state).length
    if (state.rules.length > 0) $.ui.toast(`Rulelight: ${state.rules.length} rules armed from ${files} ${files === 1 ? 'file' : 'files'}`)
    // History written before 0.6 kept call text: cut every project's down to tool names, once per session.
    await scrub($).catch(() => undefined)
    // The history is extra: a store that cannot be read leaves the lights working.
    if (typeof e.cwd === 'string') await update($, home, now => now ?? e.cwd.replace(/\/+$/, ''))
    const held = await pastKey($).then(key => $.store.get(key)).catch(() => undefined)
    await update($, past, () => masked(held))

    return next(e)
  })

  // The rules are read again at each prompt, so an edit to CLAUDE.md is live by the next turn.
  on('prompt.submit', async ($, e, next) => {
    await load($).catch(() => undefined)
    // A new message from the person starts a new batch: its sends need a review of their own.
    // A background task's notice or a peer's message does not.
    if (['composer', 'bridge', 'sdk'].includes(e.origin?.kind ?? 'composer')) await update($, reviewed, () => false)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, trips, () => [])
      await update($, seen, () => UNSEEN)
      await update($, selected, () => null)
      await update($, isCounted, () => false)
      await update($, done, () => [])
      await update($, reviewed, () => false)
      await update($, filledTabs, () => [])
      await update($, prs, () => ({}))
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
      const state = await load($)
      return {
        text: `Rulelight read ${state.rules.length} checkable rules (${state.skipped.length} not checkable) from ${filesOf(state).join(', ') || 'no files'}.`,
      }
    }
    if (arg === 'panel') {
      const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })
      return { text: opened.isPlaced ? 'Rulelight panel opened.' : 'This screen has no room for the panel. /rulelight report prints the same.' }
    }
    if (arg === 'history' || arg === 'report') {
      const now = await fresh($)
      const state = await read($, parsed)
      // Shown to the person, not sent to the model.
      return { text: arg === 'history' ? report(state, now) : markdown(state, now, await folder($)), isTextDisplayOnly: true }
    }
    if (arg.startsWith('replay')) {
      const argv = ['node', '--experimental-strip-types', '--no-warnings', `${$.plugin.root}/scripts/replay.ts`]
      try {
        const ran = await $.process.run([...argv, ...(arg.includes('--all') ? ['--all'] : [])], { timeoutMs: 120_000 })
        return { text: ran.exitCode === 0 ? ran.stdout : `Replay failed: ${ran.stderr.slice(0, 400)}`, isTextDisplayOnly: true }
      } catch {
        return { text: 'Replay needs Node 22.6 or later on your PATH.' }
      }
    }
    return { text: scorecard(await read($, parsed), await read($, trips), await read($, seen)), isTextDisplayOnly: true }
  })

  on('tool.call', async ($, e, next) => {
    const all = (await read($, parsed)).rules
    if (all.length === 0) return next(e)

    const input = e as unknown as Record<string, unknown>
    const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : undefined)
    const file_path = text('file_path') ?? text('notebook_path')
    const hasAppendOnly = all.some(rule => rule.checks.some(c => c.kind === 'appendOnly'))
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
      done: await read($, done),
      // A browser batch keeps each action's summary inside its items.
      summary: [
        text('action_summary'),
        ...(Array.isArray(input.actions) ? input.actions : []).map(item => {
          const inner = (item as { input?: { action_summary?: unknown } } | null)?.input?.action_summary
          return typeof inner === 'string' ? inner : undefined
        }),
      ]
        .filter(Boolean)
        .join(' · '),
      agent: [text('description'), text('subagent_type')].filter(Boolean).join(' · '),
      reviewed: await read($, reviewed),
      steps: stepsOf(String(e.tool), input),
      outgoing: String(e.tool).startsWith('mcp__')
        ? ['subject', 'body', 'content', 'text', 'message', 'html', 'comment'].map(text).filter(Boolean).join('\n')
        : undefined,
      filledTabs: await read($, filledTabs),
      target: text('to'),
      prs: await read($, prs),
    }
    // A rule with `paths:` sits out calls on other files.
    const rules = all.filter(rule => inScope(rule, call))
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
        // The history on disk keeps only the tool that broke the rule, never the call's text.
        return { rule: hit.rule, isFirst, what: toolOf(hit.what) }
      })
      const today = new Date().toISOString().slice(0, 10)
      // The history is extra: a store that cannot be written leaves the lights working, and the session is counted on a later call.
      const isSaved = await record($, { rules: all.map(rule => rule.text), isNewSession, tested, broken, today }).catch(() => false)
      if (isSaved && isNewSession) await update($, isCounted, () => true)
    }
    await update($, seen, now => ({
      calls: now.calls + 1,
      touched: { ...now.touched, ...Object.fromEntries(near.map(rule => [rule.text, (now.touched[rule.text] ?? 0) + 1])) },
    }))
    // A reviewer counts once it has run: not when refused, denied or failed. One started in the background counts when it starts.
    const isRev = isReviewer(call)
    const counted = async <R extends { deny?: string }>(result: R): Promise<R> => {
      const isRun = result.deny === undefined && !(result as { isError?: boolean }).isError
      if (isRev && isRun) await update($, reviewed, () => true)
      // What the call changed in the browser and on GitHub, once it ran.
      if (isRun && call.steps.length > 0) await update($, filledTabs, now => tabsAfter(now, call.steps))
      if (isRun) {
        const opened = prsOpened(call)
        if (opened.length > 0)
          await update($, prs, now => opened.reduce((acc, repo) => ({ ...acc, [repo]: (acc[repo] ?? 0) + 1 }), { ...now }))
      }
      return result
    }
    const first = hits[0]
    const mode = await read($, level)
    // Ordering rules: a run of the first command counts until the next file edit. A refused call did neither.
    if (first === undefined || mode !== 'block') {
      const ran = firstsRun(all, call)
      if (isEdit(call)) await update($, done, () => [])
      else if (ran.length > 0) await update($, done, now => [...new Set([...now, ...ran])])
    }
    if (first === undefined) return counted(await next(e))

    await update($, trips, list => [...list, ...hits].slice(-200))
    $.ui.toast(`Rule broken: ${first.label}`)

    const rule = `the rule "${first.label}" (${first.what})`
    if (mode === 'block') {
      return { deny: `${NAME}: this call breaks ${rule}. It was not run. Do not retry it; tell the user.` }
    }
    const result = await counted(await next(e))
    if (mode !== 'warn' || result.deny !== undefined) return result

    return {
      ...result,
      context: [...(result.context ?? []), `${NAME}: that call broke ${rule}. Tell the user, and do not repeat it.`],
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

  // The band: one line of lights that never wraps. Your own rules lead; the project's sit one click away.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const state = await read($, parsed)
    if (e.props.hasSurvey || state.rules.length === 0) return next(e)

    const list = await read($, trips)
    const tally = await read($, seen)
    const by = byRule(list)
    const open = await read($, isOpen)
    const mode = await read($, level)
    const showProject = await read($, isProjectOpen)
    const expanded = await read($, selected)
    const confirmText = await read($, confirming)
    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const cols = Math.max(40, e.props.bodyColumns || 80)
    const editingText = await read($, editing)

    // Edits go back into the file the rule came from; a new rule goes to your own ~/.claude/CLAUDE.md.
    const save = async (rule: Rule | undefined, value: string, isRemove = false) => {
      const text = value.trim().replace(/^[-*+]\s+/, '')
      // Only remove deletes: saving an emptied field is not a way to drop a rule by accident.
      if (rule && !text && !isRemove) {
        $.ui.toast('Use remove to delete a rule')
        return
      }
      try {
        if (rule) {
          if (!rule.file) throw new Error('no file')
          const after = editRule(await $.fs.read(rule.file), rule.text, text)
          if (after === null) throw new Error('not found')
          await $.fs.write(rule.file, after)
        } else if (text) {
          const home = (await $.env.get('HOME'))?.replace(/\/+$/, '')
          const file = home ? `${home}/.claude/CLAUDE.md` : `${await $.session.cwd()}/CLAUDE.md`
          const before = await $.fs.read(file).catch(() => '')
          await $.fs.write(file, `${before}${before && !before.endsWith('\n') ? '\n' : ''}- ${text}\n`)
        }
        await update($, editing, () => null)
        await update($, confirming, () => null)
        await update($, selected, () => (rule && text ? text : null))
        await load($)
        $.ui.toast(rule ? (text ? 'Rule updated' : 'Rule removed') : text ? 'Rule added' : 'Nothing added')
      } catch {
        $.ui.toast('Could not save the rule')
      }
    }
    const editor = (rule: Rule | undefined) => (
      <Box flexDirection="column">
        <Box>
          <Text dimColor>{'      '}</Text>
          <Input
            key={rule ? 'edit' : 'add'}
            value={rule?.text ?? ''}
            placeholder={rule ? 'The rule, in your words' : 'e.g. Never run `git push --force`.'}
            submitLabel="Save"
            autoFocus
            onSubmit={value => void save(rule, value)}
          />
        </Box>
        <Box>
          <Text dimColor>{`      ${rule ? `saves to ${rule.source ?? 'its file'}` : 'saves to ~/.claude/CLAUDE.md'}  ·  `}</Text>
          <Button key="cancel" plain onPress={() => update($, editing, () => null)}>
            <Text dimColor>cancel</Text>
          </Button>
        </Box>
      </Box>
    )

    const isBroken = (rule: Rule) => by.has(rule.text)
    const isKept = (rule: Rule) => !isBroken(rule) && (tally.touched[rule.text] ?? 0) > 0
    // Your automation rules lead: reviewers, messages, posts, schedules. Commands and files are technical and
    // sit in a folder, unless one breaks. A setup with no automation rules lights every rule, as before.
    const notes = state.notes ?? []
    const autoRules = state.rules.filter(isAutomation)
    const autoNotes = notes.filter(isAutomation)
    const hasAuto = autoRules.length + autoNotes.length > 0
    const technical = state.rules.filter(rule => !isAutomation(rule))
    const lit = autoRules.length > 0 ? [...autoRules, ...technical.filter(isBroken)] : state.rules
    const main = hasAuto ? [...autoRules, ...technical.filter(isBroken), ...autoNotes] : state.rules
    const folder = hasAuto ? [...technical.filter(rule => !isBroken(rule)), ...notes.filter(rule => !isAutomation(rule))] : notes
    const folderName = hasAuto ? 'technical rules' : 'not checkable'
    const broken = state.rules.filter(isBroken).length
    const kept = lit.filter(isKept).length
    const summary = broken > 0 ? `${broken} broken` : kept > 0 ? `${kept} kept` : `${lit.length} ${lit.length === 1 ? 'rule' : 'rules'}`
    const stance = mode === 'block' ? ' · blocking' : mode === 'warn' ? ' · warning' : ''
    const toggle = open ? 'hide' : 'details'

    // The lights shrink to fit: spaced dots, then tight dots, then counts. The line never wraps.
    const room = cols - 'rulelight  '.length - (summary + stance).length - toggle.length - 6
    const fit = lit.length * 2 <= room ? 'spaced' : lit.length <= room ? 'tight' : 'counts'
    const dot = (rule: Rule) =>
      isBroken(rule) ? <Text color="error">●</Text> : isKept(rule) ? <Text color="success">●</Text> : <Text dimColor>○</Text>
    const counts = [
      { n: broken, color: 'error' as const, glyph: '●' },
      { n: kept, color: 'success' as const, glyph: '●' },
      { n: lit.length - kept - lit.filter(isBroken).length, color: undefined, glyph: '○' },
    ].filter(c => c.n > 0)
    // On a very narrow screen even the counts and the level may not fit: the level waits in the details.
    const countsWidth = counts.reduce((n, c) => n + String(c.n).length + 2, 0)
    const fixed = 'rulelight  '.length + toggle.length + 6
    // Counts say it already: past the width the words go, then the level, so the line stays one line.
    const shownSummary = fit === 'counts' && fixed + countsWidth + summary.length + stance.length > cols ? '' : summary
    const shownStance = fit === 'counts' && fixed + countsWidth + shownSummary.length + stance.length > cols ? '' : stance

    // One line per rule, cut to the width: its light, its name, and what happened.
    const fitLine = (text: string) => (text.length > cols - 2 ? `${text.slice(0, cols - 3)}…` : text)
    const isMixed = filesOf(state).length > 1
    const line = (rule: Rule) => {
      const hits = by.get(rule.text) ?? []
      const tested = tally.touched[rule.text] ?? 0
      // The call that broke it goes last: on a narrow screen it is what gets cut.
      const where = [scopeOf(rule).replace(/^ · /, ''), isMixed ? rule.source : ''].filter(Boolean).join(' · ')
      // A rule with no check is a reminder: listed, never lit.
      const isNote = rule.checks.length === 0
      const state = hits.length > 0 ? 'broken' : tested > 0 ? 'kept' : isNote ? 'not checked' : 'not tested yet'
      const what = `${state}${where ? ` · ${where}` : ''}${hits.length > 0 ? ` · ${hits.at(-1)?.what}` : ''}`
      const mark = hits.length > 0 || tested > 0 ? '●' : isNote ? '–' : '○'
      return (
        <Text color={hits.length > 0 ? 'error' : tested > 0 ? 'success' : undefined} dimColor={hits.length === 0 && tested === 0}>
          {fitLine(`  ${mark} ${rule.label} · ${what}`)}
        </Text>
      )
    }
    // Words wrapped to the width, for a rule shown in full.
    const wrap = (text: string, width: number) => {
      const out: string[] = []
      let now = ''
      for (const word of text.split(/\s+/)) {
        if (now && `${now} ${word}`.length > width) (out.push(now), (now = word))
        else now = now ? `${now} ${word}` : word
      }
      return now ? [...out, now] : out
    }
    // In the details a rule is a button: press it to open the whole rule, its history, and edit or remove.
    const row = (rule: Rule, key: string) => {
      const isOpenRule = expanded === rule.text
      const hits = by.get(rule.text) ?? []
      const tested = tally.touched[rule.text] ?? 0
      const facts = [
        rule.source ? `in ${rule.source}` : '',
        scopeOf(rule).replace(/^ · /, ''),
        tested > 0 ? `checked ${tested}×` : '',
        hits.length > 0 ? `broken ${hits.length}×` : '',
      ].filter(Boolean)
      return (
        <Box flexDirection="column">
          <Button key={key} plain onPress={() => update($, selected, now => (now === rule.text ? null : rule.text))}>
            {line(rule)}
          </Button>
          {isOpenRule && wrap(rule.text.replace(/`/g, ''), cols - 8).map(part => <Text>{`      ${part}`}</Text>)}
          {isOpenRule && facts.length > 0 && <Text dimColor>{fitLine(`      ${facts.join(' · ')}`)}</Text>}
          {isOpenRule && hits.length > 0 && <Text color="error">{fitLine(`      last break: ${hits.at(-1)?.what}`)}</Text>}
          {isOpenRule && editingText === rule.text && editor(rule)}
          {isOpenRule && editingText !== rule.text && (rule.file || hits.length > 0) && (
            <Box>
              <Text dimColor>{'      '}</Text>
              {hits.length > 0 && (
                <Button
                  key="dismiss"
                  plain
                  onPress={async () => {
                    // A false alarm: the light goes back to how it was before the break, for this session.
                    await update($, trips, now => now.filter(trip => trip.rule !== rule.text))
                    $.ui.toast('Marked as not a break')
                  }}
                >
                  <Text dimColor>not a break</Text>
                </Button>
              )}
              {hits.length > 0 && rule.file && <Text dimColor>{'  ·  '}</Text>}
              {rule.file && (
                <Button key="edit" plain onPress={() => update($, editing, () => rule.text)}>
                  <Text dimColor>edit</Text>
                </Button>
              )}
              {rule.file && <Text dimColor>{'  ·  '}</Text>}
              {rule.file && (
                <Button
                  key="remove"
                  plain
                  onPress={() =>
                    confirmText === rule.text ? void save(rule, '', true) : void update($, confirming, () => rule.text)
                  }
                >
                  {confirmText === rule.text ? <Text color="error">press again to remove</Text> : <Text dimColor>remove</Text>}
                </Button>
              )}
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box>
          <Text dimColor>rulelight  </Text>
          {fit === 'counts'
            ? counts.map(c => (
                <Text color={c.color} dimColor={c.color === undefined}>
                  {c.glyph}
                  {c.n}{' '}
                </Text>
              ))
            : lit.map((rule, i) => (
                <Button
                  key={`rule-${i}`}
                  plain
                  onPress={async () => {
                    // A light opens the details at its rule: the line itself stays one line.
                    await update($, isOpen, () => true)
                    await update($, selected, now => (now === rule.text ? null : rule.text))
                  }}
                >
                  {dot(rule)}
                  {fit === 'spaced' ? <Text> </Text> : null}
                </Button>
              ))}
          <Text color={broken > 0 ? 'error' : undefined} dimColor={broken === 0}>
            {fit === 'tight' ? '  ' : ' '}
            {shownSummary}
            {shownStance}
            {'   '}
          </Text>
          <Button key="open" plain onPress={() => update($, isOpen, now => !now)}>
            <Text dimColor>{toggle}</Text>
          </Button>
        </Box>
        {open && main.map((rule, i) => row(rule, `r-${i}`))}
        {open && folder.length > 0 && (
          <Button key="technical" plain onPress={() => update($, isProjectOpen, now => !now)}>
            <Text dimColor>
              {'  '}
              {showProject ? '▾' : '▸'} {folderName} ({folder.length})
            </Text>
          </Button>
        )}
        {open && showProject && folder.map((rule, i) => row(rule, `t-${i}`))}
        {open && (
          <Button key="add" plain onPress={() => update($, editing, now => (now === NEW ? null : NEW))}>
            <Text dimColor>{'  + add a rule'}</Text>
          </Button>
        )}
        {open && editingText === NEW && editor(undefined)}
        {open && (
          <Box>
            <Text dimColor>{'  '}</Text>
            <Button
              key="level"
              plain
              onPress={() => update($, level, now => LEVELS[(LEVELS.indexOf(now) + 1) % LEVELS.length] ?? 'flag')}
            >
              <Text dimColor>{LEVEL_LABEL[mode].toLowerCase()}</Text>
            </Button>
            <Text dimColor>{'  ·  '}</Text>
            <Button key="panel" plain onPress={() => void $.ui.open({ id: PANE, title: PANE_TITLE })}>
              <Text dimColor>panel</Text>
            </Button>
            <Text dimColor>{'  ·  '}</Text>
            <Button
              key="copy"
              plain
              onPress={async () => {
                const done = await $.ui.copy({ text: scorecard(state, list, tally), surface: e.surface })
                $.ui.toast(done.isCopied ? 'Scorecard copied' : 'Could not copy the scorecard')
              }}
            >
              <Text dimColor>copy</Text>
            </Button>
            <Text dimColor>{`  ·  ${tally.calls} ${tally.calls === 1 ? 'call' : 'calls'} checked`}</Text>
          </Box>
        )}
      </Box>
    )
  })

  // The panel: every rule with this session's light, its trend over the last sessions, and what to change.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const state = await read($, parsed)
    const list = await read($, trips)
    const tally = await read($, seen)
    const history = await read($, past)
    const mode = await read($, level)
    const by = byRule(list)
    const todo = advice(state, history)
    const { Box, Button, Text } = $.ui.resolve(e)

    if (state.rules.length === 0 && state.skipped.length === 0) {
      return <Text dimColor>No rules found. Write them as list items in CLAUDE.md, AGENTS.md or .claude/rules/.</Text>
    }
    const broken = state.rules.filter(rule => by.has(rule.text)).length
    const kept = state.rules.filter(rule => !by.has(rule.text) && (tally.touched[rule.text] ?? 0) > 0).length

    return (
      <Box flexDirection="column">
        <Text weight="bold">
          This session: {broken} broken · {kept} kept · {state.rules.length - broken - kept} not tested · {tally.calls}{' '}
          {tally.calls === 1 ? 'call' : 'calls'} checked
        </Text>
        <Text dimColor>
          {history.sessions} sessions counted in this folder{history.since ? ` since ${history.since}` : ''}
        </Text>
        <Text dimColor>Read from {filesOf(state).join(', ')}</Text>
        <Box>
          <Button
            key="pane-level"
            label={`Level: ${LEVEL_LABEL[mode]}`}
            onPress={() => update($, level, now => LEVELS[(LEVELS.indexOf(now) + 1) % LEVELS.length] ?? 'flag')}
          />
          <Text> </Text>
          <Button
            key="pane-copy"
            label="Copy report"
            onPress={async () => {
              const text = markdown(state, await fresh($), await folder($))
              const copied = await $.ui.copy({ text, surface: e.surface })
              $.ui.toast(copied.isCopied ? 'Report copied as Markdown' : 'Could not copy the report')
            }}
          />
        </Box>
        <Text> </Text>
        {state.rules.map(rule => {
          const hits = by.get(rule.text) ?? []
          const tested = tally.touched[rule.text] ?? 0
          const held = history.rules[rule.text]
          return (
            <Box flexDirection="column">
              <Text color={hits.length > 0 ? 'error' : tested > 0 ? 'success' : undefined} dimColor={hits.length === 0 && tested === 0}>
                {hits.length > 0 || tested > 0 ? '●' : '○'} {rule.label}
                {hits.length > 0 ? ` · broken ${hits.length}×` : tested > 0 ? ` · kept · tested ${tested}×` : ' · not tested yet'}
              </Text>
              {(rule.source || rule.paths?.length) && (
                <Text dimColor>
                  {'  '}
                  {rule.source ?? ''}
                  {scopeOf(rule)}
                </Text>
              )}
              {held !== undefined && held.armed > 0 && (
                <Text dimColor>
                  {'  '}broken in {held.broken} of {held.armed} sessions{held.recent ? ` · ${trend(held.recent)}` : ''}
                </Text>
              )}
              {hits.length > 0 && <Text dimColor>{'  '}{hits.at(-1)?.what}</Text>}
              {hits.length === 0 && held?.last !== undefined && (
                <Text dimColor>
                  {'  '}latest break {held.last.day}: {held.last.what}
                </Text>
              )}
            </Box>
          )
        })}
        {state.skipped.slice(0, MAX_SKIPPED).map(label => (
          <Text dimColor>– {label} · not checkable</Text>
        ))}
        {todo.length > 0 && <Text> </Text>}
        {todo.length > 0 && <Text weight="bold">What to change</Text>}
        {todo.slice(0, 6).map(line => (
          <Text>• {line}</Text>
        ))}
        <Text> </Text>
        <Text dimColor>✗ broken · ✓ kept · · no call came near it. Oldest session first.</Text>
      </Box>
    )
  })
}
