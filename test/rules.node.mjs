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
