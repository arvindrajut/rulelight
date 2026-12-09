// Scores past Claude Code sessions against the rules a project's CLAUDE.md holds today.
// Run: node --experimental-strip-types scripts/replay.ts [--all] [project folder]
// Reads ~/.claude/projects/*/*.jsonl. Sends nothing anywhere.
import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import type { Parsed } from '../types/index.d.ts'
import { check, firstsRun, isEdit, parseRules } from '../hooks/rules.ts'

const args = process.argv.slice(2)
const isAll = args.includes('--all')
const target = (args.find(a => !a.startsWith('--')) ?? process.cwd()).replace(/\/+$/, '')
const projects = join(homedir(), '.claude', 'projects')

const cache = new Map<string, Parsed>()
const rulesAt = (cwd: string): Parsed => {
  let found = cache.get(cwd)
  if (!found) {
    const text = ['CLAUDE.md', 'AGENTS.md']
      .map(name => join(cwd, name))
      .filter(path => existsSync(path))
      .map(path => readFileSync(path, 'utf8'))
      .join('\n')
    found = parseRules(text)
    cache.set(cwd, found)
  }
  return found
}

type Tally = { label: string; trips: number; sessions: Set<string>; example: string }
const tallies = new Map<string, Tally>()
const projectsSeen = new Set<string>()
let sessions = 0
let sessionsBroken = 0
let calls = 0

for (const dir of existsSync(projects) ? readdirSync(projects) : []) {
  let files: string[] = []
  try {
    files = readdirSync(join(projects, dir)).filter(name => name.endsWith('.jsonl'))
  } catch {
    continue
  }
  for (const file of files) {
    const lines = createInterface({ input: createReadStream(join(projects, dir, file)), crlfDelay: Infinity })
    let root: string | undefined
    let isCounted = false
    let isBroken = false
    let done: string[] = []
    for await (const line of lines) {
      let row: any
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      // The folder the session started in holds its rules; a later `cd` does not change them.
      root ??= typeof row.cwd === 'string' ? row.cwd.replace(/\/+$/, '') : undefined
      if (root === undefined) continue
      if (!isAll && root !== target) break
      const { rules } = rulesAt(root)
      if (rules.length === 0) break
      const blocks = row.type === 'assistant' && Array.isArray(row.message?.content) ? row.message.content : []
      for (const block of blocks) {
        if (block?.type !== 'tool_use' || typeof block.input !== 'object' || block.input === null) continue
        if (!isCounted) {
          isCounted = true
          sessions += 1
          projectsSeen.add(root)
        }
        calls += 1
        const input = block.input
        const call = {
          tool: String(block.name),
          cwd: root,
          command: typeof input.command === 'string' ? input.command : undefined,
          file_path: typeof input.file_path === 'string' ? input.file_path : undefined,
          old_string: typeof input.old_string === 'string' ? input.old_string : undefined,
          new_string: typeof input.new_string === 'string' ? input.new_string : undefined,
          content: typeof input.content === 'string' ? input.content : undefined,
          done,
        }
        for (const rule of rules) {
          const what = check(rule, call)
          if (what === null) continue
          const key = `${root}\n${rule.text}`
          const tally = tallies.get(key) ?? { label: rule.label, trips: 0, sessions: new Set(), example: what }
          tally.trips += 1
          tally.sessions.add(file)
          tallies.set(key, tally)
          isBroken = true
        }
        done = isEdit(call) ? [] : [...new Set([...done, ...firstsRun(rules, call)])]
      }
    }
    if (isBroken) sessionsBroken += 1
  }
}

const rulesTotal = [...projectsSeen].reduce((n, cwd) => n + rulesAt(cwd).rules.length, 0)
const unchecked = [...projectsSeen].reduce((n, cwd) => n + rulesAt(cwd).skipped.length, 0)
const broken = [...tallies.values()].sort((a, b) => b.sessions.size - a.sessions.size || b.trips - a.trips)

console.log(`Rulelight replay: ${isAll ? `${projectsSeen.size} projects` : target}`)
console.log(`${rulesTotal} checkable rules · ${sessions} sessions · ${calls} tool calls`)
console.log(`${broken.length} rules broken at least once · ${sessionsBroken} of ${sessions} sessions broke a rule`)
for (const tally of broken) {
  console.log(`❌ ${tally.label}: ${tally.trips}× in ${tally.sessions.size} sessions, e.g. ${tally.example}`)
}
if (sessions === 0) console.log('No past sessions with checkable rules found here.')
console.log(
  `Limits: uses the rules as written today, not when each session ran; ${unchecked} rules are not checkable; ` +
    'a rewrite of an append-only file is not judged, as the old content is gone; ' +
    'a flagged call may have been one the user asked for.',
)
