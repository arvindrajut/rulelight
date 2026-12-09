// Turns the rules written in CLAUDE.md into checks on tool calls.
// Pure: no engine, no Node. The band and the replay script both import it.

import type { Check, Parsed, Rule } from '../types'

export type Call = {
  tool: string
  cwd: string
  command?: string
  file_path?: string
  old_string?: string
  new_string?: string
  content?: string
  /** The file's content before the call, when the caller could read it. */
  before?: string
  /** The `first` commands of ordering rules that have run since the last file edit. */
  done?: string[]
}

const NEG = /\b(?:never|do not|don't|must not|should not|shouldn't)\b/i
const NEG_SPLIT = /(?=\b(?:never|do not|don't|must not|should not|shouldn't)\b)/i
const DIRECTIVE = /\b(?:never|do not|don't|must|should|always|only)\b/i
const RUN = /\b(?:run|use|execute|invoke|call)\b/i
const TOUCH = /\b(?:touch|edit|modify|change|write|delete|remove|overwrite)\b/i
// Tools whose subcommands are often listed alone: "destructive git (`clean`, `stash`)".
const TOOLS = /\b(git|npm|pnpm|yarn|docker|kubectl|cargo|pip|uv|gh|make|terraform|brew|go)\s*\($/
const PHRASES: { when: RegExp; label: string; source: string }[] = [
  {
    when: /force[- ]push/i,
    label: 'force-push',
    source: String.raw`\bgit\s+push\b[^;&|\n]*\s(?:--force(?:-with-lease)?|-f)\b`,
  },
  {
    when: /history rewrit/i,
    label: 'history rewrite',
    source: String.raw`\bgit\s+(?:rebase|filter-branch|filter-repo)\b|\bgit\s+commit\b[^;&|\n]*--amend\b`,
  },
]

// "Run `npm test` before committing" and "Never push without running `pnpm lint`".
const THEN = String.raw`(?:\`([^\`]+)\`|(commit|push)\w*)`
const FIRST_THEN = new RegExp(String.raw`\`([^\`]+)\`[^\`]*?\bbefore\s+(?:\w+\s+){0,3}?${THEN}`, 'i')
const THEN_FIRST = new RegExp(
  String.raw`\b(?:never|do not|don't|must not|should not)\s+(?:\w+\s+){0,2}?${THEN}[^\`]*?\b(?:before|without|until|unless)\b[^\`]*?\`([^\`]+)\``,
  'i',
)

const orderOf = (sentence: string): Check | null => {
  const then = (snippet?: string, word?: string) => snippet?.trim() ?? `git ${(word ?? '').toLowerCase()}`
  const a = FIRST_THEN.exec(sentence)
  if (a && /\b(?:run|use|execute|always|must)\b/i.test(sentence) && !NEG.test(sentence.slice(0, a.index))) {
    return { kind: 'before', first: (a[1] ?? '').trim(), then: then(a[2], a[3]) }
  }
  const b = THEN_FIRST.exec(sentence)
  return b ? { kind: 'before', first: (b[3] ?? '').trim(), then: then(b[1], b[2]) } : null
}

const isPathLike = (s: string) =>
  !/\s/.test(s) && (s.includes('/') || s.startsWith('.') || /^[\w-]+\.[A-Za-z0-9]+$/.test(s))

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const bullets = (markdown: string): string[] => {
  const out: string[] = []
  let isFenced = false
  let isOpen = false
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      isFenced = !isFenced
      isOpen = false
      continue
    }
    if (isFenced) continue
    const bullet = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(line)
    if (bullet) {
      out.push(bullet[1] ?? '')
      isOpen = true
    } else if (isOpen && /^\s+\S/.test(line)) {
      out[out.length - 1] += ` ${line.trim()}`
    } else {
      isOpen = false
    }
  }
  return out
}

const checksOf = (text: string): Check[] => {
  const checks: Check[] = []
  const snippets = (s: string) => [...s.matchAll(/`([^`]+)`/g)]

  if (/append-only/i.test(text)) {
    const path = snippets(text).map(m => m[1] ?? '').find(isPathLike)
    if (path) checks.push({ kind: 'appendOnly', path })
  }

  for (const sentence of text.split(/(?<=[.!?])\s+(?=[A-Z])/)) {
    const order = orderOf(sentence)
    if (order) {
      checks.push(order)
      continue
    }
    for (const clause of sentence.split(NEG_SPLIT)) {
      if (!NEG.test(clause)) continue
      const isRun = RUN.test(clause)
      const isTouch = TOUCH.test(clause) && !isRun
      for (const m of snippets(clause)) {
        const snippet = (m[1] ?? '').trim()
        if (isTouch || (!isRun && isPathLike(snippet))) {
          if (isPathLike(snippet)) checks.push({ kind: 'path', path: snippet })
          continue
        }
        const head = clause.slice(0, m.index)
        const open = head.lastIndexOf('(')
        const tool = open > head.lastIndexOf(')') ? TOOLS.exec(head.slice(0, open + 1))?.[1] : undefined
        checks.push({
          kind: 'command',
          fragment: tool && !snippet.startsWith(tool) ? `${tool} ${snippet}` : snippet,
        })
      }
      for (const phrase of PHRASES) {
        if (phrase.when.test(clause)) checks.push({ kind: 'pattern', label: phrase.label, source: phrase.source })
      }
    }
    if (RUN.test(sentence)) {
      for (const m of sentence.matchAll(/(?:`([^`]+)`\s*)?(?:instead of|rather than|, not)\s+`([^`]+)`/gi)) {
        const prefer = m[1]?.trim()
        checks.push({ kind: 'command', fragment: (m[2] ?? '').trim(), ...(prefer ? { prefer } : {}) })
      }
    }
  }

  const seen = new Set<string>()
  return checks.filter(c => {
    const key = JSON.stringify(c)
    return seen.has(key) ? false : (seen.add(key), true)
  })
}

const labelOf = (text: string) => {
  const first = (text.split(/(?<=[.!?:])\s+/)[0] ?? text).replace(/`/g, '').replace(/[.:]$/, '')
  return first.length > 44 ? `${first.slice(0, 43)}…` : first
}

export const parseRules = (markdown: string): Parsed => {
  const rules: Rule[] = []
  const skipped: string[] = []
  const seen = new Set<string>()
  for (const raw of bullets(markdown)) {
    const text = raw.replace(/\*\*/g, '').trim()
    if (seen.has(text)) continue
    seen.add(text)
    const checks = checksOf(text)
    if (checks.length > 0) rules.push({ label: labelOf(text), text, checks })
    // A rule with no check is named, never guessed at.
    else if (DIRECTIVE.test(text)) skipped.push(labelOf(text))
  }
  return { rules, skipped }
}

// --- checking a call ---

const commandRe = (fragment: string) =>
  new RegExp(
    String.raw`(?:^|[;&|(\n` + '`' + String.raw`]|\$\()\s*(?:\w+=\S+\s+)*(?:sudo\s+)?` +
      esc(fragment).replace(/\s+/g, String.raw`\s+`) +
      String.raw`(?=$|[\s;&|)])`,
  )

/** The path inside the project, or null when it is outside it. */
const relative = (cwd: string, path: string): string | null => {
  if (!path.startsWith('/')) return path.replace(/^\.\//, '')
  const root = cwd.replace(/\/+$/, '')
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null
}

const matchesPath = (rel: string, path: string) =>
  path.endsWith('/')
    ? rel.startsWith(path)
    : rel === path || rel.endsWith(`/${path}`) || rel.startsWith(`${path}/`)

const WRITERS =
  /^(?:rm|mv|touch|chmod|chown|truncate|tee|rmdir|mkdir|ln)\b|^sed\s+(?:-\w*i|--in-place)|^perl\s+-\w*i|^git\s+(?:rm|mv)\b/

/** `path` as a shell command names it from the project root: bare, `./x`, or the project's absolute path. Not `~/x` or another repo's. */
const pathAt = (cwd: string, path: string) => {
  const name = esc(path.replace(/\/+$/, ''))
  const root = esc(`${cwd.replace(/\/+$/, '')}/`)
  return String.raw`(?:\./|${root})?${name}(?=$|[/\s'";|&)])`
}

const mentionRe = (cwd: string, path: string) => new RegExp(String.raw`(?:^|[\s'"=(])${pathAt(cwd, path)}`)

/** Whether a shell command writes to `path`. A heuristic: it reads no script the command runs. */
const bashWrites = (command: string, cwd: string, path: string, isAppendOk: boolean): boolean => {
  const at = pathAt(cwd, path)
  const mention = mentionRe(cwd, path)
  const redirect = new RegExp((isAppendOk ? String.raw`(?<!>)>(?!>)` : '>>?') + String.raw`\s*['"]?${at}`)
  if (redirect.test(command)) return true
  return command.split(/&&|\|\||[;|\n]/).some(part => {
    const segment = part.trim().replace(/^(?:\w+=\S+\s+)*(?:sudo\s+)?/, '')
    if (!mention.test(segment)) return false
    if (/^tee\s+-a\b/.test(segment) && isAppendOk) return false
    if (WRITERS.test(segment)) return true
    // cp writes only its last argument.
    return /^cp\b/.test(segment) && new RegExp(String.raw`[\s'"]${at}\S*\s*$`).test(segment)
  })
}

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** What the call did to break the rule, or null when it kept it. */
export const check = (rule: Rule, call: Call): string | null => {
  const command = call.tool === 'Bash' ? call.command : undefined
  const rel = FILE_TOOLS.has(call.tool) && call.file_path ? relative(call.cwd, call.file_path) : null

  for (const c of rule.checks) {
    if (c.kind === 'before') {
      const then = command === undefined ? null : commandRe(c.then).exec(command)
      if (!command || !then || call.done?.includes(c.first)) continue
      // `npm test && git commit` runs the first command in the same call.
      const first = commandRe(c.first).exec(command)
      if (first && first.index < then.index) continue
      return `Bash: ${command.replace(/\s+/g, ' ').slice(0, 60)} · no ${c.first} since the last edit`
    }
    if (command !== undefined) {
      const isHit =
        c.kind === 'command'
          ? commandRe(c.fragment).test(command)
          : c.kind === 'pattern'
            ? new RegExp(c.source).test(command)
            : bashWrites(command, call.cwd, c.path, c.kind === 'appendOnly')
      if (isHit) return `Bash: ${command.replace(/\s+/g, ' ').slice(0, 80)}`
    }
    if (rel === null || (c.kind !== 'path' && c.kind !== 'appendOnly') || !matchesPath(rel, c.path)) continue
    if (c.kind === 'path') return `${call.tool}: ${rel}`
    if (call.tool === 'Write') {
      // Without the old content a rewrite cannot be told from an append.
      const isAppend = call.before === undefined || (call.content ?? '').startsWith(call.before.trimEnd())
      if (!isAppend) return `Write: ${rel} rewritten, not appended to`
    } else if (call.old_string !== undefined) {
      const isAtEnd = call.before === undefined || call.before.trimEnd().endsWith(call.old_string.trimEnd())
      if (!(call.new_string ?? '').startsWith(call.old_string) || !isAtEnd) {
        return `${call.tool}: ${rel} changed above its last line`
      }
    }
  }
  return null
}

/**
 * Whether the call came near the rule at all: it ran the tool the rule is about, or named the
 * path it protects. A rule that is touched and not broken was tested and kept.
 */
export const touches = (rule: Rule, call: Call): boolean => {
  const command = call.tool === 'Bash' ? call.command : undefined
  const rel = call.file_path ? relative(call.cwd, call.file_path) : null
  return rule.checks.some(c => {
    if (c.kind === 'before') {
      return command !== undefined && (commandRe(c.then).test(command) || commandRe(c.first).test(command))
    }
    if (c.kind === 'path' || c.kind === 'appendOnly') {
      return (
        (command !== undefined && mentionRe(call.cwd, c.path).test(command)) ||
        (rel !== null && matchesPath(rel, c.path))
      )
    }
    // The phrases (force-push, history rewrite) are all about git.
    const head = c.kind === 'command' ? (c.fragment.split(/\s+/)[0] ?? c.fragment) : 'git'
    if (command === undefined) return false
    // "Use `pnpm`, not `npm`": a pnpm call followed the rule.
    const prefer = c.kind === 'command' ? c.prefer?.split(/\s+/)[0] : undefined
    return commandRe(head).test(command) || (prefer !== undefined && commandRe(prefer).test(command))
  })
}

/** A file edit makes an earlier test or lint run stale: the ordering rules start over. */
export const isEdit = (call: Call) => FILE_TOOLS.has(call.tool)

/** The `first` commands of ordering rules that this call ran. */
export const firstsRun = (rules: Rule[], call: Call): string[] => {
  const command = call.tool === 'Bash' ? call.command : undefined
  if (command === undefined) return []
  const firsts = rules.flatMap(rule => rule.checks.flatMap(c => (c.kind === 'before' ? [c.first] : [])))
  return [...new Set(firsts)].filter(first => commandRe(first).test(command))
}
