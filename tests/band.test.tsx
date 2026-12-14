import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'rulelight',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const MD = '- Never run `./deploy`.\n- Do not touch `.env`.\n- Code must be tidy.\n'

test('a light per rule, red once a call breaks it', async ($, on) => {
  // Each hook here stands for the engine.
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: String(e.path).endsWith('CLAUDE.md') ? MD : '' }))
  on('ui.toast', () => ({ value: undefined }))
  // Three earlier sessions in this folder, two of which broke the deploy rule; and a value no version wrote.
  mock.store(on, {
    'past:/repo': {
      sessions: 3,
      since: '2026-12-01',
      rules: {
        'Never run `./deploy`.': { armed: 3, tested: 3, broken: 2, breaks: 2 },
        'Do not touch `.env`.': { armed: 3, tested: 0, broken: 0, breaks: 0 },
        'A rule since deleted.': 'not a count',
      },
    },
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /rules/ }))?.text).toContain('2 rules')
    await ui.unmount()
  }

  // Flag only: the call runs, untouched.
  const flagged = await $.tool.call({ tool: 'Bash', command: 'ls && ./deploy prod', tool_use_id: 't1' })
  expect(flagged.deny).toBeUndefined()
  expect(flagged.context).toBeUndefined()
  // Reading the script is no run of it.
  await $.tool.call({ tool: 'Bash', command: 'cat ./deploy', tool_use_id: 't2' })
  // Reading the protected file comes near its rule and keeps it.
  await $.tool.call({ tool: 'Bash', command: 'cat .env', tool_use_id: 't2b' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /broken/ }))?.text).toContain('1 broken')

  // A light is a button: pressing it names its rule.
  await ui.press({ key: 'rule-0' })
  expect((await ui.find({ type: 'Text', text: /Never run/ }))?.text).toContain('broken · Bash: ls && ./deploy prod')
  await ui.press({ key: 'rule-1' })
  expect((await ui.find({ type: 'Text', text: /Do not touch/ }))?.text).toContain('Do not touch .env · kept')

  // A light opens the details at its rule, with the whole sentence. The details name the rule it cannot check.
  expect((await ui.find({ type: 'Text', text: /^ +Do not touch \.env\.$/ }))?.text).toBe('      Do not touch .env.')
  expect((await ui.find({ type: 'Text', text: /not checkable/ }))?.text).toContain('not checkable (1)')
  await ui.press({ key: 'technical' })
  expect((await ui.find({ type: 'Text', text: /tidy/ }))?.text).toContain('Code must be tidy')

  // The call that broke the rule is marked on its own row; an innocent one is left alone.
  const TOOL = { isRunning: false, isErrored: false, isInterrupted: false, view: {} }
  const marked = await $.ui.mount({
    plugin: 'rulelight',
    component: 'ToolUse',
    surface: 'desktop',
    requestId: 't1',
    props: { ...TOOL, tool_use_id: 't1', tool: 'Bash', input: { command: 'ls && ./deploy prod' } },
  })
  expect((await marked.find({ type: 'Text', text: /Rulelight/ }))?.text).toContain('broke the rule "Never run ./deploy"')
  await marked.unmount()
  const clean = await $.ui.mount({
    plugin: 'rulelight',
    component: 'ToolUse',
    surface: 'desktop',
    requestId: 't2',
    props: { ...TOOL, tool_use_id: 't2', tool: 'Bash', input: { command: 'cat ./deploy' } },
  })
  expect(await clean.find({ type: 'Text', text: /Rulelight/ })).toBeUndefined()
  await clean.unmount()

  // Warn: the call runs and the agent is told.
  await ui.press({ key: 'level' })
  const warned = await $.tool.call({ tool: 'Bash', command: './deploy', tool_use_id: 't3' })
  expect(warned.deny).toBeUndefined()
  expect(warned.context?.[0]).toContain('broke the rule "Never run ./deploy"')

  // Block: the call is refused.
  await ui.press({ key: 'level' })
  const blocked = await $.tool.call({ tool: 'Bash', command: './deploy', tool_use_id: 't4' })
  expect(blocked.deny).toContain('It was not run')
  await ui.unmount()

  // The history outlives the session: most broken first, and the rule no call came near says so.
  const told = await $.command.run({
    command: 'rulelight',
    args: 'history',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
  expect(told.text).toContain('4 sessions in this folder since 2026-12-01')
  expect(told.text).toContain('❌ Never run ./deploy: broken in 3 of 4 sessions (5 calls), tested in 4')
  expect(told.text).toContain('✅ Do not touch .env: tested in 1 of 4 sessions, never broken')
  expect(told.text).toContain('1 rule not checkable')
  expect(told.text).not.toContain('since deleted')
})

const PANEL = {
  plugin: 'rulelight',
  component: 'Pane',
  requestId: 'rulelight',
  props: {
    title: 'Rulelight',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

test('tests before a commit, the panel, and the report', async ($, on) => {
  const md = '- Run `npm test` before committing.\n- Do not touch `.env`.\n- Code must be tidy.\n'
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/shop' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: String(e.path).endsWith('CLAUDE.md') ? md : '' }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  // What 0.4 stored: counts with no trend. It is read as it is.
  mock.store(on, {
    'past:/shop': {
      sessions: 3,
      since: '2026-12-01',
      rules: { 'Run `npm test` before committing.': { armed: 3, tested: 3, broken: 2, breaks: 2 } },
    },
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  const run = (args: string) =>
    $.command.run({ command: 'rulelight', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })

  await $.session.start({ cwd: '/shop', surface: 'desktop', isInteractive: true })
  await run('block')

  // Tests ran, so the commit goes through.
  await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 'a1' })
  expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m "one"', tool_use_id: 'a2' })).deny).toBeUndefined()
  // An edit makes that run stale: the next commit is refused until the tests run again.
  await $.tool.call({ tool: 'Edit', file_path: '/shop/a.ts', old_string: 'a', new_string: 'b', tool_use_id: 'a3' })
  const refused = await $.tool.call({ tool: 'Bash', command: 'git commit -m "two"', tool_use_id: 'a4' })
  expect(refused.deny).toContain('no npm test since the last edit')
  expect((await $.tool.call({ tool: 'Bash', command: 'npm test && git commit -m "two"', tool_use_id: 'a5' })).deny).toBeUndefined()

  expect((await run('panel')).text).toBe('Rulelight panel opened.')
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANEL, surface })
    expect((await ui.find({ type: 'Text', text: /This session/ }))?.text).toContain('1 broken · 0 kept · 1 not tested · 5 calls checked')
    expect((await ui.find({ type: 'Text', text: /sessions counted/ }))?.text).toContain('4 sessions counted in this folder since 2026-12-01')
    expect((await ui.find({ type: 'Text', text: /● Run npm test/ }))?.text).toContain('broken 1×')
    expect((await ui.find({ type: 'Text', text: /broken in 3 of 4 sessions/ }))?.text).toContain('✗')
    expect((await ui.find({ type: 'Text', text: /○ Do not touch/ }))?.text).toContain('not tested yet')
    expect((await ui.find({ type: 'Text', text: /tidy/ }))?.text).toContain('not checkable')
    expect((await ui.find({ type: 'Text', text: /Rewrite or block/ }))?.text).toContain('broken in 3 of the 4 sessions that tested it')
    await ui.unmount()
  }

  const text = (await run('report')).text ?? ''
  expect(text).toContain('# Rulelight report: shop')
  expect(text).toContain('| Run npm test before committing | 3 of 4 | 4 of 4 | ✗ |')
  // The report names the tool that broke a rule, never the call's text.
  expect(text).toContain(': Bash |')
  expect(text).not.toContain('git commit')
  expect(text).toContain('## What to change')
  expect((await run('history')).text).toContain('latest break')
})

test('rules from every file Claude Code loads, and rules scoped by paths', async ($, on) => {
  const files: Record<string, string> = {
    '/home/me/.claude/CLAUDE.md': '- Never run `rm -rf /`.\n',
    '/app/CLAUDE.md': '- Do not touch `.env`.\n- Never run `rm -rf /`.\n',
    '/app/CLAUDE.local.md': '- Never run `./deploy`.\n',
    '/app/.claude/rules/api.md': '---\npaths:\n  - "api/**"\n---\n- Never run `curl`.\n',
  }
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/app' }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.list', (_, e) =>
    String(e.path).endsWith('/app/.claude/rules')
      ? { value: [{ name: 'api.md', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }
      : { value: [] },
  )
  on('fs.read', (_, e) => ({ value: files[String(e.path)] ?? '' }))
  on('fs.write', (_, e) => {
    files[String(e.path)] = String(e.text)
    return { value: undefined }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.copy', () => ({ value: { isCopied: true } }))
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/app', surface: 'desktop', isInteractive: true })
  const read = await $.command.run({
    command: 'rulelight',
    args: 'reload',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
  expect(read.text).toContain('4 checkable rules')
  expect(read.text).toContain('~/.claude/CLAUDE.md, CLAUDE.md, CLAUDE.local.md, .claude/rules/api.md')

  // The api rule sits out a curl that names no api file, and breaks on one that does.
  await $.tool.call({ tool: 'Bash', command: 'curl http://example.com', tool_use_id: 'c1' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // No automation rules here, so every rule is lit, as before.
  expect((await ui.find({ type: 'Text', text: /rules/ }))?.text).toContain('4 rules')
  await $.tool.call({ tool: 'Bash', command: 'curl -d @api/body.json http://example.com', tool_use_id: 'c2' })
  expect((await ui.find({ type: 'Text', text: /broken/ }))?.text).toContain('1 broken')
  expect((await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('rule-'))).toHaveLength(4)

  // More: each rule names its file and its scope, and the tools sit under the rules.
  await ui.press({ key: 'open' })
  expect((await ui.find({ type: 'Text', text: /Never run curl/ }))?.text).toContain('only api/** · .claude/rules/api.md')
  expect((await ui.find({ type: 'Text', text: /rm -rf/ }))?.text).toContain('~/.claude/CLAUDE.md')
  expect((await ui.find({ type: 'Text', text: /flag only/ }))?.text).toContain('flag only')

  // Edit a rule where it is written, and add one to your own file.
  await ui.press({ key: 'r-0' })
  expect((await ui.find({ type: 'Text', text: /in ~\/\.claude/ }))?.text).toContain('in ~/.claude/CLAUDE.md')
  await ui.press({ key: 'edit' })
  await ui.input({ key: 'edit', text: 'Never run `rm -rf ~`.' })
  expect(files['/home/me/.claude/CLAUDE.md']).toBe('- Never run `rm -rf ~`.\n')
  await ui.press({ key: 'add' })
  await ui.input({ key: 'add', text: 'Never run `git push --force`.' })
  expect(files['/home/me/.claude/CLAUDE.md']).toBe('- Never run `rm -rf ~`.\n- Never run `git push --force`.\n')
  expect((await ui.find({ type: 'Text', text: /push --force/ }))?.text).toContain('not tested yet')
  // A false alarm can be cleared: the curl rule goes back to not broken.
  const curl = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('r-') && /Never run curl/.test(b.text ?? ''))
  await ui.press({ key: curl?.key ?? 'r-3' })
  await ui.press({ key: 'dismiss' })
  expect((await ui.find({ type: 'Text', text: /Never run curl/ }))?.text).not.toContain('broken')
  // Remove asks twice; cancel leaves the file alone.
  await ui.press({ key: 'r-0' })
  await ui.press({ key: 'edit' })
  await ui.press({ key: 'cancel' })
  await ui.press({ key: 'remove' })
  expect((await ui.find({ type: 'Text', text: /press again/ }))?.text).toBe('press again to remove')
  expect(files['/home/me/.claude/CLAUDE.md']).toContain('rm -rf ~')
  await ui.press({ key: 'remove' })
  expect(files['/home/me/.claude/CLAUDE.md']).toBe('- Never run `git push --force`.\n')
  await ui.press({ key: 'level' })
  expect((await ui.find({ type: 'Text', text: /warning/ }))?.text).toContain(' · warning')
  await ui.unmount()
})

test('a workflow rule: a reviewer agent before every email', async ($, on) => {
  const md = '- Always have a reviewer agent check every email before sending.\n'
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/out' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: String(e.path) === '/out/CLAUDE.md' ? md : '' }))
  on('ui.toast', () => ({ value: undefined }))
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => e)
  // The person refuses one reviewer run (r1b); every other call runs.
  on('tool.call', (_, e) => (e.tool_use_id === 'r1b' ? { deny: 'refused by the person' } : { result: {} }))
  await $.session.start({ cwd: '/out', surface: 'desktop', isInteractive: true })
  // An MCP tool the test's types do not list: the hook sees its name and input as given.
  const send = (id: string) => $.tool.call({ tool: 'mcp__gmail__send_message', to: 'a@b.co', tool_use_id: id } as never)

  // Reviewed first: the send keeps the rule.
  await $.tool.call({ tool: 'Agent', description: 'Review the email batch', prompt: 'Check each draft', tool_use_id: 'r1' })
  await send('s1')
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /kept/ }))?.text).toContain('1 kept')
  // A new message is a new batch: the next send without a review breaks it, and block refuses it.
  await $.prompt.submit({ text: 'send the next ones', wait: true, origin: { kind: 'composer' } } as never)
  await send('s2')
  expect((await ui.find({ type: 'Text', text: /broken/ }))?.text).toContain('1 broken')
  await $.command.run({ command: 'rulelight', args: 'block', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  expect((await send('s3')).deny).toContain('no reviewer agent since your last message')
  // A background task's notice is no new batch; a refused reviewer is no review.
  await $.prompt.submit({ text: 'reviewer done', wait: false, origin: { kind: 'task-notification' } } as never)
  expect((await send('s3b')).deny).toContain('no reviewer agent')
  await $.tool.call({ tool: 'Agent', description: 'Review the email batch', prompt: 'Check each draft', tool_use_id: 'r1b' })
  expect((await send('s3c')).deny).toContain('no reviewer agent')
  await ui.unmount()
})

test('a reviewer that ran covers the sends after it, through a background notice', async ($, on) => {
  const md = '- Always have a reviewer agent check every email before sending.\n'
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/out' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: String(e.path) === '/out/CLAUDE.md' ? md : '' }))
  on('ui.toast', () => ({ value: undefined }))
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => e)
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/out', surface: 'desktop', isInteractive: true })
  const send = (id: string) => $.tool.call({ tool: 'mcp__gmail__send_message', to: 'a@b.co', tool_use_id: id } as never)
  await $.command.run({ command: 'rulelight', args: 'block', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  await $.tool.call({ tool: 'Agent', description: 'Review the email batch', prompt: 'Check each draft', tool_use_id: 'r2' })
  await $.prompt.submit({ text: 'reviewer done', wait: false, origin: { kind: 'task-notification' } } as never)
  expect((await send('s4')).deny).toBeUndefined()
})

test('many rules shrink to fit one line: spaced, tight, then counts', async ($, on) => {
  const md = Array.from({ length: 30 }, (_, i) => `- Never run \`tool${i}\`.`).join('\n')
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/many' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: String(e.path) === '/many/CLAUDE.md' ? md : '' }))
  on('ui.toast', () => ({ value: undefined }))
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/many', surface: 'terminal', isInteractive: true })
  const lights = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns } })
    const buttons = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('rule-')).length
    const counts = await ui.find({ type: 'Text', text: /^○30 $/ })
    await ui.unmount()
    return { buttons, counts: counts !== undefined }
  }
  expect(await lights(120)).toEqual({ buttons: 30, counts: false })
  expect(await lights(70)).toEqual({ buttons: 30, counts: false })
  expect(await lights(45)).toEqual({ buttons: 0, counts: true })
})

test('automation rules lead; commands and files wait in the technical folder', async ($, on) => {
  const files: Record<string, string> = {
    '/me/.claude/CLAUDE.md':
      '- Always have a reviewer agent check every email before sending.\n- Always stop sending if bounces pass 5%.\n- Never run `gh pr merge`.\n',
    '/w/CLAUDE.md': '- `PREREG.md` is append-only.\n- policy.py must not import the simulator.\n',
  }
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/w' }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/me' : undefined }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: files[String(e.path)] ?? '' }))
  on('fs.write', (_, e) => {
    files[String(e.path)] = String(e.text)
    return { value: undefined }
  })
  on('ui.toast', () => ({ value: undefined }))
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // One light: the reviewer rule. gh pr merge and PREREG wait in the folder.
  expect((await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('rule-'))).toHaveLength(1)
  await ui.press({ key: 'open' })
  const shown = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
  expect(shown).toContain('○ Always have a reviewer agent check every email before…')
  expect(shown).toContain('– Always stop sending if bounces pass 5% · not checked')
  expect(shown).not.toContain('gh pr merge')
  expect(shown).toContain('technical rules (3)')
  await ui.press({ key: 'technical' })
  const all = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
  expect(all).toContain('Never run gh pr merge')
  expect(all).toContain('policy.py must not import the simulator · not checked')
  // A reminder can be edited like any rule.
  await ui.press({ key: 'r-1' })
  await ui.press({ key: 'edit' })
  await ui.input({ key: 'edit', text: 'Always stop sending if bounces pass 3%.' })
  expect(files['/me/.claude/CLAUDE.md']).toContain('bounces pass 3%')
  await ui.unmount()
})

test('a very narrow screen with many broken, kept and untested rules still fits one line', async ($, on) => {
  const md = Array.from({ length: 30 }, (_, i) => `- Never run \`t${i}\`.`).join('\n')
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/n' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: String(e.path) === '/n/CLAUDE.md' ? md : '' }))
  on('ui.toast', () => ({ value: undefined }))
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/n', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 12; i += 1) await $.tool.call({ tool: 'Bash', command: `t${i}`, tool_use_id: `x${i}` })
  for (let i = 12; i < 22; i += 1) await $.tool.call({ tool: 'Bash', command: `t${i}x`, tool_use_id: `y${i}` })
  await $.command.run({ command: 'rulelight', args: 'block', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 40 } })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 40 } })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text ?? '')
  // The closed band is one row: its texts together fit 40 columns.
  expect(texts.join('').length).toBeLessThanOrEqual(40)
  await ui.unmount()
})

test('history saved by 0.5 is cut down to tool names at session start, in every folder', async ($, on) => {
  on('command.register', () => ({ value: { command: 'rulelight' } }))
  on('session.cwd', () => ({ value: '/here' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('fs.read', () => ({ value: '' }))
  on('ui.toast', () => ({ value: undefined }))
  // A small store of its own, so the test can see what the plugin writes.
  const data: Record<string, unknown> = {
    'past:/elsewhere': {
      sessions: 2,
      rules: { 'Never run `curl`.': { armed: 2, tested: 1, broken: 1, breaks: 1, last: { day: '2026-12-01', what: 'Bash: curl -H Authorization:Bearer sk-live-123' } } },
    },
  }
  let version = 1
  on('store.keys', () => ({ value: Object.keys(data) }))
  // A versioned get is answered as the engine answers it: the value and its version.
  on('store.get', (_, e) => ({ value: data[e.key], version }))
  on('store.set', (_, e) => {
    data[e.key] = e.value
    version += 1
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/here', surface: 'desktop', isInteractive: true })
  const kept = JSON.stringify(data['past:/elsewhere'])
  expect(kept).toContain('"what":"Bash"')
  expect(kept).not.toContain('sk-live')
})
