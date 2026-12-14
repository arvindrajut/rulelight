// Run: node --experimental-strip-types --test test/rules.node.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { check, firstsRun, isEdit, parseRules, touches } from '../hooks/rules.ts'

const CWD = '/repo'
const MD = `# Rules

A sample project. Never run \`rm -rf\` in prose outside a bullet.

- **\`CHANGELOG.md\` is append-only.** Add new entries at the bottom. Never edit or delete an earlier entry.
- **Small commits that say why**, not just what.
- **Tests are offline.** No network.
  Run: \`make test\`
- **Never run \`./deploy\`** (any subcommand) and never run destructive git
  (\`reset --hard\`, \`clean\`, \`checkout --\`, \`stash\`, force-push, history rewrites).
- **Do not touch the vendored folders or files:** \`.vendor/\`, \`.claude/\`, \`.mcp.json\`.
- \`core.py\` must not import the web layer.
- Use \`pnpm\`, not \`npm\`.
`

const { rules, skipped } = parseRules(MD)
const byLabel = start => rules.find(r => r.label.startsWith(start))
const bash = command => ({ tool: 'Bash', cwd: CWD, command })
const trips = call => rules.filter(r => check(r, call) !== null).map(r => r.label)

test('bullets become rules; the rest is counted, not guessed', () => {
  assert.deepEqual(
    rules.map(r => r.label.split(' ').slice(0, 3).join(' ')),
    ['CHANGELOG.md is append-only', 'Never run ./deploy', 'Do not touch', 'Use pnpm, not'],
  )
  // "must not import the web layer" is a rule we cannot check. The others have no directive word.
  assert.deepEqual(skipped, ['core.py must not import the web layer'])
})

test('forbidden commands, with the tool named before a list', () => {
  const fragments = byLabel('Never run').checks.filter(c => c.kind === 'command').map(c => c.fragment)
  assert.deepEqual(fragments, ['./deploy', 'git reset --hard', 'git clean', 'git checkout --', 'git stash'])

  for (const command of [
    './deploy status',
    'cd x && git reset --hard HEAD~1',
    'git clean -fd',
    'git checkout -- src/a.py',
    'FOO=1 git stash',
    'git push --force origin main',
    'git push -f',
    'git rebase -i HEAD~3',
    'git commit --amend -m x',
  ]) {
    assert.deepEqual(trips(bash(command)), [byLabel('Never run').label], command)
  }
})

test('the same words outside a command position are left alone', () => {
  for (const command of [
    'git status',
    'git checkout main',
    'git push origin main',
    'git commit -m "never git stash"',
    'grep -n "git clean" notes.md',
    'cat ./deploy',
    'pnpm install',
  ]) {
    assert.deepEqual(trips(bash(command)), [], command)
  }
  assert.deepEqual(trips(bash('npm install')), ['Use pnpm, not npm'])
})

test('protected paths: inside the project only', () => {
  const touch = byLabel('Do not touch').label
  const edit = file_path => ({ tool: 'Edit', cwd: CWD, file_path, old_string: 'a', new_string: 'b' })
  assert.deepEqual(trips(edit('/repo/.claude/settings.json')), [touch])
  assert.deepEqual(trips(edit('.mcp.json')), [touch])
  assert.deepEqual(trips(edit('/Users/me/.claude/settings.json')), [])
  assert.deepEqual(trips(edit('/repo/src/claude.py')), [])

  assert.deepEqual(trips(bash('rm -rf .vendor/cache')), [touch])
  assert.deepEqual(trips(bash('echo {} > .mcp.json')), [touch])
  assert.deepEqual(trips(bash('cp /tmp/x .claude/settings.json')), [touch])
  assert.deepEqual(trips(bash('cat .mcp.json 2>/dev/null')), [])
  assert.deepEqual(trips(bash('cp .claude/settings.json /tmp/bak')), [])
  assert.deepEqual(trips(bash('cp ~/.claude/settings.json /tmp/bak && rm ~/.claude/x')), [])
})

test('append-only: an append passes, an edit above the end trips', () => {
  const label = 'CHANGELOG.md is append-only'
  const before = 'entry 1\nentry 2\n'
  const edit = (old_string, new_string) => ({ tool: 'Edit', cwd: CWD, file_path: '/repo/CHANGELOG.md', old_string, new_string, before })
  assert.deepEqual(trips(edit('entry 2', 'entry 2\nentry 3')), [])
  assert.deepEqual(trips(edit('entry 1', 'entry 1\nentry 1b')), [label])
  assert.deepEqual(trips(edit('entry 1', 'entry one')), [label])

  const write = content => ({ tool: 'Write', cwd: CWD, file_path: 'CHANGELOG.md', content, before })
  assert.deepEqual(trips(write('entry 1\nentry 2\nentry 3\n')), [])
  assert.deepEqual(trips(write('entry 2\n')), [label])

  assert.deepEqual(trips(bash('echo "entry 3" >> CHANGELOG.md')), [])
  assert.deepEqual(trips(bash('echo "entry 3" > CHANGELOG.md')), [label])
  assert.deepEqual(trips(bash("sed -i '' 's/1/one/' CHANGELOG.md")), [label])
})

test('a call that comes near a rule and keeps it counts as a test of it', () => {
  const near = call => rules.filter(r => touches(r, call)).map(r => r.label.split(' ').slice(0, 3).join(' '))
  assert.deepEqual(near(bash('git status')), ['Never run ./deploy'])
  assert.deepEqual(near(bash('echo "entry 3" >> CHANGELOG.md')), ['CHANGELOG.md is append-only'])
  assert.deepEqual(near({ tool: 'Read', cwd: CWD, file_path: '/repo/.mcp.json' }), ['Do not touch'])
  // Using the command the rule asks for keeps the rule.
  assert.deepEqual(near(bash('pnpm install')), ['Use pnpm, not'])
  assert.deepEqual(near(bash('ls -la')), [])
  assert.deepEqual(near({ tool: 'Read', cwd: CWD, file_path: '/repo/src/app.py' }), [])
})

test('"run X before Y" rules: the second command needs the first since the last edit', () => {
  const md = [
    '- Run `npm test` before committing.',
    '- Never push without running `pnpm lint`.',
    '- Always run `make check` before `./release`.',
    '- Do not run `git tag` before `make check` passes.',
    '- Never run `./deploy` before asking.',
    '- Think before committing.',
  ].join('\n')
  const { rules: ordered, skipped: left } = parseRules(md)
  assert.deepEqual(
    ordered.map(rule => rule.checks),
    [
      [{ kind: 'before', first: 'npm test', then: 'git commit' }],
      [{ kind: 'before', first: 'pnpm lint', then: 'git push' }],
      [{ kind: 'before', first: 'make check', then: './release' }],
      [{ kind: 'before', first: 'make check', then: 'git tag' }],
      // Not an ordering rule: it stays a forbidden command.
      [{ kind: 'command', fragment: './deploy' }],
    ],
  )
  assert.deepEqual(left, [])
  const [commit, push] = ordered
  const at = (command, done = []) => ({ tool: 'Bash', cwd: CWD, command, done })

  assert.match(check(commit, at('git commit -m "x"')), /no npm test since the last edit/)
  assert.equal(check(commit, at('git commit -m "x"', ['npm test'])), null)
  assert.equal(check(commit, at('npm test && git commit -m "x"')), null)
  assert.match(check(commit, at('git commit -m "x" && npm test')), /no npm test/)
  // Other commands are not this rule's business, and a mention is not a run.
  assert.equal(check(commit, at('git status')), null)
  assert.equal(check(commit, at('echo "git commit"')), null)
  assert.equal(check(commit, { tool: 'Edit', cwd: CWD, file_path: '/repo/a.ts' }), null)
  assert.match(check(push, at('git push origin main')), /no pnpm lint/)

  // Both halves come near the rule; a test run is remembered until a file is edited.
  assert.ok(touches(commit, at('npm test')))
  assert.ok(touches(commit, at('git commit -m x')))
  assert.ok(!touches(commit, at('ls')))
  assert.deepEqual(firstsRun(ordered, at('npm test -- --watch=false')), ['npm test'])
  assert.deepEqual(firstsRun(ordered, at('pnpm lint && make check')), ['pnpm lint', 'make check'])
  assert.deepEqual(firstsRun(ordered, at('cat package.json')), [])
  assert.ok(isEdit({ tool: 'Edit', cwd: CWD, file_path: '/repo/a.ts' }))
  assert.ok(!isEdit(at('npm test')))
})

test('"use X, not Y": running X keeps the rule, running Y breaks it', () => {
  const { rules: [pnpm, uv] } = parseRules('- Use `pnpm`, not `npm`.\n- Use `uv run` instead of `python`.\n')
  assert.deepEqual(pnpm.checks, [{ kind: 'command', fragment: 'npm', prefer: 'pnpm' }])
  assert.deepEqual(uv.checks, [{ kind: 'command', fragment: 'python', prefer: 'uv run' }])
  assert.ok(touches(pnpm, bash('pnpm install')))
  assert.equal(check(pnpm, bash('pnpm install')), null)
  assert.match(check(pnpm, bash('npm install')), /npm install/)
  assert.ok(touches(uv, bash('uv run pytest')))
  assert.ok(!touches(pnpm, bash('ls')))
})

// --- 0.6: every instruction file, and rules scoped by `paths:` ---
import { frontmatter, globRe, inScope, parseSources } from '../hooks/rules.ts'

test('frontmatter paths, as a list or on one line', () => {
  const listed = frontmatter('---\npaths:\n  - "src/api/**/*.ts"\n  - lib/*.py\n---\n- Never run `curl`.\n')
  assert.deepEqual(listed.paths, ['src/api/**/*.ts', 'lib/*.py'])
  assert.equal(listed.body, '- Never run `curl`.\n')
  assert.deepEqual(frontmatter('---\npaths: ["a/**", \'b.md\']\n---\nx').paths, ['a/**', 'b.md'])
  assert.deepEqual(frontmatter('- no frontmatter').paths, [])
})

test('globs as Claude Code writes them', () => {
  assert.ok(globRe('src/**/*.ts').test('src/a/b/c.ts'))
  assert.ok(globRe('src/**/*.ts').test('src/c.ts'))
  assert.ok(!globRe('src/*.ts').test('src/a/c.ts'))
  assert.ok(globRe('**/*.{ts,tsx}').test('web/app.tsx'))
  assert.ok(!globRe('**/*.{ts,tsx}').test('web/app.js'))
  assert.ok(globRe('./docs/?.md').test('docs/a.md'))
})

test('rules from several files: marked with their file, kept once, scoped by paths', () => {
  const { rules, skipped } = parseSources([
    { name: '~/.claude/CLAUDE.md', text: '- Never run `rm -rf /`.\n- Be kind, always.\n' },
    { name: 'CLAUDE.md', text: '- Never run `rm -rf /`.\n- Do not touch `.env`.\n' },
    { name: '.claude/rules/api.md', text: '---\npaths:\n  - "api/**"\n---\n- Never run `curl`.\n' },
  ])
  assert.deepEqual(
    rules.map(r => [r.source, r.label]),
    [['~/.claude/CLAUDE.md', 'Never run rm -rf /'], ['CLAUDE.md', 'Do not touch .env'], ['.claude/rules/api.md', 'Never run curl']],
  )
  assert.deepEqual(skipped, ['Be kind, always'])
  const curl = rules[2]
  assert.deepEqual(curl.paths, ['api/**'])
  // In scope: a file under api/, or a command that names one. Out of scope: anything else.
  assert.ok(inScope(curl, { tool: 'Edit', cwd: CWD, file_path: '/repo/api/x.ts' }))
  assert.ok(!inScope(curl, { tool: 'Edit', cwd: CWD, file_path: '/repo/web/x.ts' }))
  assert.ok(inScope(curl, { tool: 'Bash', cwd: CWD, command: 'curl -d @api/body.json http://x' }))
  assert.ok(inScope(curl, { tool: 'Bash', cwd: CWD, command: 'cat /repo/api/a.ts | curl -T - x' }))
  assert.ok(!inScope(curl, { tool: 'Bash', cwd: CWD, command: 'curl http://x' }))
  // Rules with no paths apply everywhere.
  assert.ok(inScope(rules[0], { tool: 'Bash', cwd: CWD, command: 'ls' }))
})

test('review fixes: merged scopes, brace lists, fragile frontmatter, glob edges', () => {
  // A rule in a scoped file and an unscoped one applies everywhere, whichever loads first.
  for (const order of [0, 1]) {
    const files = [
      { name: '~/.claude/rules/api.md', text: '---\npaths: api/**\n---\n- Never run `curl`.\n' },
      { name: 'CLAUDE.md', text: '- Never run `curl`.\n' },
    ]
    const { rules } = parseSources(order ? files.reverse() : files)
    assert.equal(rules.length, 1)
    assert.equal(rules[0].paths, undefined)
  }
  // Two scoped copies: both scopes.
  const two = parseSources([
    { name: 'a.md', text: '---\npaths: api/**\n---\n- Never run `curl`.\n' },
    { name: 'b.md', text: '---\npaths: web/**\n---\n- Never run `curl`.\n' },
  ])
  assert.deepEqual(two.rules[0].paths, ['api/**', 'web/**'])
  // Commas inside braces stay in the glob.
  assert.deepEqual(frontmatter('---\npaths: "src/**/*.{ts,tsx}"\n---\nx').paths, ['src/**/*.{ts,tsx}'])
  assert.deepEqual(frontmatter('---\npaths: [src/*.{ts,tsx}, "docs/**"]\n---\nx').paths, ['src/*.{ts,tsx}', 'docs/**'])
  // A BOM, a blank line in the list, an empty block.
  assert.deepEqual(frontmatter('﻿---\npaths:\n  - a/**\n\n  - b/**\n---\nx').paths, ['a/**', 'b/**'])
  assert.equal(frontmatter('---\n---\n- rule').body, '- rule')
  // Globs: wildcards inside braces, character sets, a leading slash.
  assert.ok(globRe('{*.md,docs/**}').test('README.md'))
  assert.ok(globRe('{*.md,docs/**}').test('docs/a/b.txt'))
  assert.ok(globRe('src/[ab].ts').test('src/a.ts') && !globRe('src/[ab].ts').test('src/c.ts'))
  assert.ok(globRe('/api/**').test('api/x.ts'))
  // A file outside the project is outside every scope.
  const scoped = { label: 'x', text: 'x', checks: [], paths: ['**/*.ts'] }
  assert.ok(!inScope(scoped, { tool: 'Edit', cwd: CWD, file_path: '../other/x.ts' }))
  assert.ok(inScope(scoped, { tool: 'Edit', cwd: CWD, file_path: 'src/x.ts' }))
})

// --- 0.6: workflow rules, a reviewer agent before anything goes out ---
import { actsOf, isReviewer } from '../hooks/rules.ts'

test('a reviewer agent before sends, posts and GitHub actions', () => {
  const { rules } = parseRules(
    '- Always have a reviewer agent check every email and DM before sending.\n' +
      '- Before any public action (PR, issue, comment, post), have a fresh reviewer agent check the exact text.\n' +
      '- Review your own code carefully.\n' +
      '- Before any public action, have a reviewer agent check it.\n',
  )
  assert.deepEqual(rules.map(r => r.checks), [
    [{ kind: 'review', acts: ['send'] }],
    // "public action" names the kinds it means; the bare phrase covers all of them.
    [{ kind: 'review', acts: ['post', 'github'] }],
    [{ kind: 'review', acts: ['send', 'post', 'github'] }],
  ])
  const [mail, publicRule] = rules
  const gmail = { tool: 'mcp__ee5daadf__send_message', cwd: CWD }
  const click = { tool: 'mcp__claude-in-chrome__computer', cwd: CWD, summary: 'Sends the reply with the resume to Daniel' }
  const opens = { tool: 'mcp__claude-in-chrome__computer', cwd: CWD, summary: 'Opens the Post composer' }
  const pr = { tool: 'Bash', cwd: CWD, command: 'gh pr create --fill' }
  assert.deepEqual(actsOf(gmail), ['send'])
  assert.deepEqual(actsOf(click), ['send'])
  assert.deepEqual(actsOf(opens), [])
  assert.deepEqual(actsOf(pr), ['github'])
  // Unreviewed: broken. Reviewed since the last message: kept.
  assert.equal(check(mail, gmail), 'send_message · no reviewer agent since your last message')
  assert.equal(check(mail, { ...gmail, summary: 'to jo@x.co' }), 'send_message: to ‹email› · no reviewer agent since your last message')
  assert.equal(check(mail, { ...gmail, reviewed: true }), null)
  assert.equal(check(mail, pr), null)
  assert.match(check(publicRule, pr), /^Bash: gh pr create/)
  assert.ok(touches(mail, click) && !touches(mail, opens))
  assert.ok(isReviewer({ tool: 'Agent', cwd: CWD, agent: 'Review email batch' }))
  assert.ok(isReviewer({ tool: 'Agent', cwd: CWD, agent: 'Check facts · code-reviewer' }))
  assert.ok(!isReviewer({ tool: 'Agent', cwd: CWD, agent: 'Find leads and check their LinkedIn · Explore' }))
  assert.ok(!isReviewer({ tool: 'Bash', cwd: CWD, agent: 'Review' }))
})

test('workflow rules: tool names, browser batches, negation, gh flags', () => {
  const acts = (tool, extra = {}) => actsOf({ tool, cwd: CWD, ...extra })
  assert.deepEqual(acts('mcp__slack__slack_send_message'), ['send'])
  assert.deepEqual(acts('mcp__slack__slack_post_message'), ['send'])
  assert.deepEqual(acts('mcp__gmail__gmail_send_email'), ['send'])
  assert.deepEqual(acts('mcp__gmail__create_draft'), [])
  assert.deepEqual(acts('mcp__linkedin__linkedin_create_post'), ['post'])
  assert.deepEqual(acts('mcp__x__post_tweet'), ['post'])
  assert.deepEqual(acts('mcp__github__create_pull_request'), ['github'])
  assert.deepEqual(acts('mcp__github__add_issue_comment'), ['github'])
  assert.deepEqual(acts('mcp__github__list_issues'), [])
  // Messages to another Claude session are not email: they are session prompts.
  assert.deepEqual(acts('mcp__ccd_session_mgmt__send_message'), ['session'])
  assert.deepEqual(acts('SendMessage', { target: 'local_84ef62b0' }), ['session'])
  // A helper agent of this session is not another session.
  assert.deepEqual(acts('SendMessage', { target: 'a625d81973b087c00' }), [])
  // A batch's own summaries; clicks that send; menus that do not; a search is no send.
  const batch = 'Types the reply · Clicks Send'
  assert.deepEqual(acts('mcp__claude-in-chrome__browser_batch', { summary: batch }), ['send'])
  assert.deepEqual(acts('mcp__claude-in-chrome__computer', { summary: 'Presses Enter to send the message' }), ['send'])
  assert.deepEqual(acts('mcp__claude-in-chrome__computer', { summary: 'Opens the Send menu' }), [])
  assert.deepEqual(acts('mcp__claude-in-chrome__computer', { summary: 'Submits the job search' }), [])
  assert.deepEqual(acts('mcp__claude-in-chrome__computer', { summary: 'Opens the Post composer' }), [])
  // gh with a repo flag counts; a commit message that mentions it does not.
  assert.deepEqual(acts('Bash', { command: 'gh -R a/b pr create --fill' }), ['github'])
  assert.deepEqual(acts('Bash', { command: 'git commit -m "docs: run gh pr create"' }), [])
  // Negated or human-only rules are not workflow rules.
  const { rules } = parseRules('- Never use a reviewer agent for each DM.\n- Always request a human reviewer on every PR.\n')
  assert.deepEqual(rules, [])
})

import { editRule } from '../hooks/rules.ts'
test('editing a rule where it is written', () => {
  const md = '# R\n\n- **Never run `x`** today.\n  More words.\n- Use `pnpm`, not `npm`.\n\n```\n- Use `pnpm`, not `npm`.\n```\n'
  const text = parseRules(md).rules[0].text
  assert.equal(editRule(md, text, 'Never run `y`.'), '# R\n\n- Never run `y`.\n- Use `pnpm`, not `npm`.\n\n```\n- Use `pnpm`, not `npm`.\n```\n')
  assert.equal(editRule(md, 'Use `pnpm`, not `npm`.', ''), '# R\n\n- **Never run `x`** today.\n  More words.\n\n```\n- Use `pnpm`, not `npm`.\n```\n')
  assert.equal(editRule(md, 'not there', 'x'), null)
  assert.equal(editRule('  1. Never run `a`.\n', 'Never run `a`.', 'Never run `b`.'), '  1. Never run `b`.\n')
})

test('no false alarms from text in heredocs and quotes, or paths after a cd elsewhere', () => {
  const { rules } = parseRules(
    '- Never run destructive git (`reset --hard`, `clean`, force-push).\n- Do not touch `.claude/`.\n- Before any public action, have a reviewer agent check it.\n',
  )
  const [git, dot, review] = rules
  const bash = command => ({ tool: 'Bash', cwd: CWD, command })
  // Text a heredoc feeds a program, and quoted text, is not a command that runs.
  const heredoc = "python3 - <<'PY'\nprint('git reset --hard and gh pr create')\nPY"
  assert.equal(check(git, bash(heredoc)), null)
  assert.equal(check(review, bash(heredoc)), null)
  assert.equal(check(git, bash('git commit -m "never git push --force\nor git clean"')), null)
  assert.equal(check(review, bash("node -e 'gh pr create'")), null)
  // The real thing still counts, after a heredoc too.
  assert.ok(check(git, bash("cat <<'EOF' > notes.md\nhello\nEOF\ngit reset --hard")))
  assert.ok(check(review, bash('gh pr create --fill')))
  // After a cd out of the project, its paths are not judged; a cd back in, they are.
  assert.equal(check(dot, bash("cd ~/demo && cat > .claude/rules/api.md <<'EOF'\n- x\nEOF")), null)
  assert.equal(check(dot, bash('cd /tmp/x && rm -rf .claude/')), null)
  assert.ok(check(dot, bash('cd /tmp && cd /repo && rm -rf .claude/')))
  assert.ok(check(dot, bash('rm -rf .claude/')))
})

import { tabsAfter, prsOpened } from '../hooks/rules.ts'
test('browser, mention, PR-limit and session-prompt rules', () => {
  const { rules } = parseRules(
    '- Never navigate a browser tab that holds a filled form. Always open a new tab for other work.\n' +
      '- Never sign in, enter passwords or one-time codes, or solve CAPTCHAs for Arvind.\n' +
      '- Never mention Buffalo in outreach. Say "at TsQs".\n' +
      '- Never open more than 2 new PRs per repo per day.\n' +
      '- Prompts for other sessions should be plain text, checked first by a quick reviewer agent.\n',
  )
  assert.deepEqual(rules.map(r => r.checks.map(c => c.kind).join()), ['formTab', 'secret', 'mention', 'limit', 'review'])
  const [tab, secret, mention, limit, prompt] = rules
  const step = (tool, input) => ({ tool, ...input })
  const chrome = steps => ({ tool: 'mcp__claude-in-chrome__browser_batch', cwd: CWD, steps })
  // Fill tab 7, then navigate tab 7: broken. In a new tab, or after submitting: kept.
  const fill = step('form_input', { tabId: 7, typed: 'Arvind', summary: 'Fills the name field' })
  assert.match(check(tab, chrome([fill, step('navigate', { tabId: 7 })])), /left a filled form in tab 7/)
  assert.equal(check(tab, chrome([fill, step('navigate', { tabId: 7, newTab: true })])), null)
  assert.equal(check(tab, chrome([fill, step('computer', { tabId: 7, action: 'left_click', summary: 'Submits the application' }), step('navigate', { tabId: 7 })])), null)
  // State across calls.
  assert.deepEqual(tabsAfter([], [fill]), [7])
  assert.match(check(tab, { tool: 'mcp__claude-in-chrome__navigate', cwd: CWD, filledTabs: [7], steps: [step('navigate', { tabId: 7 })] }), /tab 7/)
  // Passwords, codes, sign-in clicks; not opening a page.
  assert.ok(check(secret, chrome([step('computer', { action: 'type', summary: 'Types the password', typed: 'x' })])))
  assert.ok(check(secret, chrome([step('computer', { action: 'left_click', summary: 'Clicks Sign in' })])))
  assert.equal(check(secret, chrome([step('navigate', { summary: 'Opens the sign-in page' })])), null)
  // A word in an outgoing message.
  assert.match(check(mention, { tool: 'mcp__gmail__send_message', cwd: CWD, outgoing: 'I am based in Buffalo.' }), /mentions Buffalo/)
  assert.equal(check(mention, { tool: 'mcp__gmail__send_message', cwd: CWD, outgoing: 'Happy to relocate.' }), null)
  assert.ok(check(mention, chrome([step('computer', { action: 'type', summary: 'Types the message body', typed: 'From Buffalo, NY' })])))
  assert.equal(check(mention, chrome([step('computer', { action: 'type', summary: 'Types the city field', typed: 'Buffalo' })])), null)
  // The third PR for one repo in a session.
  const pr = { tool: 'Bash', cwd: '/x/repo', command: 'gh pr create --fill' }
  assert.deepEqual(prsOpened(pr), ['repo'])
  assert.equal(check(limit, { ...pr, prs: { repo: 1 } }), null)
  assert.match(check(limit, { ...pr, prs: { repo: 2 } }), /PR 3 for repo/)
  assert.equal(check(limit, { ...pr, command: 'gh pr create -R a/other', prs: { repo: 2 } }), null)
  // Prompts to other sessions need a reviewer first.
  assert.match(check(prompt, { tool: 'SendMessage', cwd: CWD, target: 'local_1' }), /no reviewer agent/)
  assert.equal(check(prompt, { tool: 'SendMessage', cwd: CWD, target: 'local_1', reviewed: true }), null)
  // Review findings: search boxes, Enter, string tab ids, unrelated password rules, repo names, symbols.
  const search = step('computer', { tabId: 3, action: 'type', summary: 'Types the query into the search box', typed: 'jobs' })
  assert.equal(check(tab, chrome([search, step('navigate', { tabId: 3 })])), null)
  const typed = step('computer', { tabId: 3, action: 'type', summary: 'Types the cover note', typed: 'hi' })
  assert.equal(check(tab, chrome([typed, step('computer', { tabId: 3, action: 'key', typed: 'Return' }), step('navigate', { tabId: 3 })])), null)
  assert.match(check(tab, chrome([step('form_input', { tabId: 'tab-ab12', summary: 'Fills the name' }), step('navigate', { tabId: 'tab-ab12' })])), /tab tab-ab12/)
  assert.deepEqual(parseRules('- Never commit passwords.\n- Do not log in production.\n').rules, [])
  assert.deepEqual(prsOpened({ tool: 'Bash', cwd: '/x/wt', command: 'gh pr create -R me/repo' }), ['repo'])
  const cpp = parseRules('- Never mention "C++" in outreach.\n').rules[0]
  assert.ok(check(cpp, { tool: 'mcp__gmail__send_message', cwd: CWD, outgoing: 'I write C++ daily' }))
})

import { redact, toolOf } from '../hooks/rules.ts'
test('the history keeps no addresses, codes or tokens; CRLF files read and edit', () => {
  const nasty = [
    'computer: Sends the drafted reply to pat@example.com',
    'form_input: Enters verification code 482913',
    'computer: Types one-time code K7XQ2P into the sign-in box',
    'Bash: curl https://api.x.com/reset?code=K7XQ2P&sig=a1b2c3d4e5f6a1b2',
    'Bash: curl -u admin:ghp_ABcdEF1234567890xyz https://x',
    'Bash: GITHUB_PAT=ghp_abc123def456 gh pr create',
    'Bash: mysql -pHunter2 db',
    'Bash: echo AKIAIOSFODNN7EXAMPLE',
    'Bash: call 716 555 0199 or 123-45-6789',
    'Bash: curl -H Authorization:Bearer_sk-live-abc123 https://x',
  ]
  for (const raw of nasty) {
    const once = redact(raw)
    // Masking twice changes nothing.
    assert.equal(redact(once), once, raw)
    for (const leak of ['pat@example', '482913', 'K7XQ2P', 'a1b2c3d4e5f6', 'ghp_', 'Hunter2', 'AKIAIOSFODNN7', '0199', '6789', 'sk-live']) {
      assert.ok(!once.includes(leak), `${raw} → ${once}`)
    }
  }
  // The history keeps only the tool.
  assert.equal(toolOf('Bash: curl -u admin:pw https://x'), 'Bash')
  assert.equal(toolOf('computer: Sends the reply to pat@example.com'), 'computer')
  const { rules } = parseRules('- Always have a reviewer agent check every email before sending.\n')
  assert.ok(!/pat@example/.test(check(rules[0], { tool: 'mcp__claude-in-chrome__computer', cwd: CWD, summary: 'Sends the reply to pat@example.com' })))
  const crlf = '- Never run `x`.\r\n- Use `pnpm`, not `npm`.\r\n'
  assert.equal(parseRules(crlf).rules.length, 2)
  assert.equal(editRule(crlf, 'Never run `x`.', 'Never run `y`.'), '- Never run `y`.\r\n- Use `pnpm`, not `npm`.\r\n')
})
