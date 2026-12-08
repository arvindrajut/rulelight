import { expect, test } from 'claude-code/testing'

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
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /rules kept/ }))?.text).toContain('2 rules kept · 1 not checkable')
    await ui.unmount()
  }

  await $.tool.call({ tool: 'Bash', command: 'ls && ./deploy prod' })
  await $.tool.call({ tool: 'Bash', command: 'cat ./deploy' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /broken/ }))?.text).toContain('1 of 2 rules broken')
  await ui.unmount()
})
