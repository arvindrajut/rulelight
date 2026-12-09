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
    expect((await ui.find({ type: 'Text', text: /rules kept/ }))?.text).toContain('2 rules kept · 0 calls checked · 1 not checkable')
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
  expect((await ui.find({ type: 'Text', text: /broken/ }))?.text).toContain('1 of 2 rules broken · 3 calls checked')

  // A light is a button: pressing it names its rule.
  await ui.press({ key: 'rule-0' })
  expect((await ui.find({ type: 'Text', text: /Never run/ }))?.text).toContain('broken 1×')
  expect((await ui.find({ type: 'Text', text: /Never run/ }))?.text).toContain('all sessions: broken in 3 of 4')
  await ui.press({ key: 'rule-1' })
  expect((await ui.find({ type: 'Text', text: /Do not touch/ }))?.text).toContain('kept · tested 1×')

  // The list names the rule it cannot check.
  await ui.press({ key: 'open' })
  expect((await ui.find({ type: 'Text', text: /tidy/ }))?.text).toContain('not checkable')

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
  expect(warned.context?.[0]).toContain('broke the project rule "Never run ./deploy"')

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
  expect(text).toContain('no npm test since the last edit')
  expect(text).toContain('## What to change')
  expect((await run('history')).text).toContain('latest break')
})
