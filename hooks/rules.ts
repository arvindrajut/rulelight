// Turns the rules written in CLAUDE.md into checks on tool calls.
// Pure: no engine, no Node. The band and the replay script both import it.

import type { Act, Check, Parsed, Rule } from '../types'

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
  /** What the call says it does: a browser action's summary (each one, for a batch). */
  summary?: string
  /** A subagent's description and type. */
  agent?: string
  /** Whether a reviewer agent has run since the person's last message. */
  reviewed?: boolean
  /** Browser steps: the call itself, or each action of a batch. */
  steps?: Step[]
  /** The text an MCP send or post tool would send: body, subject, message. */
  outgoing?: string
  /** Browser tabs holding a form filled and not yet submitted, before this call. */
  filledTabs?: Array<string | number>
  /** Who a SendMessage goes to: another session (`local_…`) or a helper agent. */
  target?: string
  /** New pull requests opened per repository this session, before this call. */
  prs?: Record<string, number>
}

/** One browser action: its tool, action, tab, and what it says it does or types. */
export type Step = { tool: string; action?: string; tabId?: string | number; newTab?: boolean; summary?: string; typed?: string }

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

/**
 * A call's description with what identifies people or secrets masked: addresses, numbers, tokens and quoted
 * text. The history and the report keep only this.
 */
export const redact = (what: string): string =>
  what
    // Masks are left alone, so masking twice changes nothing.
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '‹email›')
    .replace(/(?<![‹])\b\w*(?:bearer|token|key|secret|password|passwd|pwd|authorization|code|sig)\b[\s:=_-]*[^\s›]+/gi, '‹secret›')
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, quoted => `${quoted[0]}…${quoted[0]}`)
    .replace(/([?&][\w-]+=)[^&\s›]+/g, '$1‹value›')
    .replace(/(\s-p)\S+|(\b-u\s+)\S+/g, (_, a, b) => `${a ?? b}‹secret›`)
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[A-Za-z0-9_-]{6,}\b/g, '‹code›')
    .replace(/\d[\d\s().-]{3,}\d|\d{4,}/g, '‹number›')

/** What the history keeps of a break: only the tool that made the call, never the call's text. */
export const toolOf = (what: string): string => /^[\w.-]+/.exec(what)?.[0] ?? 'call'

const bullets = (markdown: string): string[] => {
  const out: string[] = []
  let isFenced = false
  let isOpen = false
  // Windows line ends read like Unix ones.
  for (const line of markdown.split(/\r?\n/)) {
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

// "Always have a reviewer agent check every email before sending": a workflow rule about agents, not commands.
const REVIEW = /\b(?:review(?:er|ed|s)?|check(?:ed|s)?|verif\w*|audit\w*)\b/i
const AGENT = /\b(?:agents?|subagents?)\b/i
const ACTS: { act: Act; when: RegExp }[] = [
  { act: 'send', when: /\b(?:e-?mails?|mails?|DMs?|messages?|replies|sending|sends?|outreach)\b/i },
  { act: 'post', when: /\b(?:posts?|posting|publish\w*|LinkedIn|tweets?|comments?)\b/i },
  { act: 'github', when: /\b(?:PRs?|pull requests?|issues?|comments?)\b/i },
  { act: 'session', when: /\b(?:prompts?|sessions?)\b/i },
]

// Rules about what an agent does in a browser or sends, read from plain words.
const workflowOf = (text: string): Check[] => {
  if (!NEG.test(text)) return []
  const out: Check[] = []
  if (/\bnavigat\w*/i.test(text) && /\btabs?\b/i.test(text) && /\b(?:forms?|filled)\b/i.test(text)) out.push({ kind: 'formTab' })
  // Credentials typed for someone, not "never commit passwords": the rule has to be about entering them.
  const isCredential = /\b(?:sign[\s-]?in|log[\s-]?in|passwords?|one-time codes?|verification codes?|CAPTCHAs?)\b/i.test(text)
  if (isCredential && /\b(?:enter\w*|typ\w*|solv\w*|browser|for (?:me|the user|[A-Z]\w+))\b|CAPTCHA/i.test(text)) out.push({ kind: 'secret' })
  const said = /\bmention\s+(?:"([^"]+)"|“([^”]+)”|`([^`]+)`|([A-Za-z][\w+#.-]*))[^.]*?\bin\s+(?:any\s+|your\s+)?(outreach|e-?mails?|messages?|DMs?|posts?|replies)\b/i.exec(text)
  const isPronoun = /^(?:it|this|that|them|these|those|anything|any)$/i.test(said?.[4] ?? '')
  if (said && !isPronoun) {
    const where = said[5] ?? ''
    const acts: Act[] = /outreach/i.test(where) ? ['send', 'post'] : /posts?/i.test(where) ? ['post'] : ['send']
    out.push({ kind: 'mention', word: said[1] ?? said[2] ?? said[3] ?? said[4] ?? '', acts })
  }
  const limit = /\bmore than\s+(\d+)\s+(?:new\s+)?(?:PRs?|pull requests?)\s+per\s+repo\w*\s+per\s+day/i.exec(text)
  if (limit) out.push({ kind: 'limit', max: Number(limit[1]) })
  return out
}

const reviewOf = (text: string): Check | null => {
  if (!REVIEW.test(text) || !AGENT.test(text) || NEG.test(text)) return null
  if (!/\b(?:before|first|every|each|always)\b/i.test(text)) return null
  // The kinds of action the rule names; "any public action" with none named covers them all.
  const named = ACTS.filter(a => a.when.test(text)).map(a => a.act)
  const acts: Act[] = named.length === 0 && /\bpublic\b/i.test(text) ? ['send', 'post', 'github'] : named
  return acts.length > 0 ? { kind: 'review', acts } : null
}

const checksOf = (text: string): Check[] => {
  const checks: Check[] = []
  const snippets = (s: string) => [...s.matchAll(/`([^`]+)`/g)]
  const review = reviewOf(text)
  if (review) checks.push(review)
  checks.push(...workflowOf(text))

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

/**
 * The file with one rule rewritten, or removed when `next` is empty: the list item whose text (bold marks
 * dropped, wrapped lines joined) is `text`. Its marker and indent are kept. Null when no item matches.
 */
export const editRule = (markdown: string, text: string, next: string): string | null => {
  const eol = /\r\n/.test(markdown) ? '\r\n' : '\n'
  const lines = markdown.split(/\r?\n/)
  let isFenced = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (/^\s*```/.test(line)) isFenced = !isFenced
    const bullet = isFenced ? null : /^(\s*(?:[-*+]|\d+\.)\s+)(.*)$/.exec(line)
    if (!bullet) continue
    let end = i + 1
    let joined = bullet[2] ?? ''
    while (end < lines.length && /^\s+\S/.test(lines[end] ?? '') && !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[end] ?? '')) {
      joined += ` ${(lines[end] ?? '').trim()}`
      end += 1
    }
    if (joined.replace(/\*\*/g, '').trim() !== text) continue
    const kept = next.trim() ? [`${bullet[1]}${next.trim()}`] : []
    return [...lines.slice(0, i), ...kept, ...lines.slice(end)].join(eol)
  }
  return null
}

const labelOf = (text: string) => {
  const first = (text.split(/(?<=[.!?:])\s+/)[0] ?? text).replace(/`/g, '').replace(/[.:]$/, '')
  if (first.length <= 60) return first
  // Cut at a word, not inside one.
  const cut = first.slice(0, 59)
  const space = cut.lastIndexOf(' ')
  return `${(space > 40 ? cut.slice(0, space) : cut).replace(/[,;:]$/, '')}…`
}

export const parseRules = (markdown: string): Parsed => {
  const rules: Rule[] = []
  const skipped: string[] = []
  const notes: Rule[] = []
  const seen = new Set<string>()
  for (const raw of bullets(markdown)) {
    const text = raw.replace(/\*\*/g, '').trim()
    if (seen.has(text)) continue
    seen.add(text)
    const checks = checksOf(text)
    if (checks.length > 0) rules.push({ label: labelOf(text), text, checks })
    // A rule with no check is named, never guessed at.
    else if (DIRECTIVE.test(text)) {
      skipped.push(labelOf(text))
      notes.push({ label: labelOf(text), text, checks: [] })
    }
  }
  return { rules, skipped, notes }
}

/** One instruction file: the name it is shown by, and its text. */
export type Source = { name: string; text: string; path?: string }

const unquote = (s: string) => s.trim().replace(/^['"]|['"]$/g, '')

/** Splits a YAML flow list on the commas that are not inside `{}` or quotes. */
const splitList = (list: string): string[] => {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let part = ''
  for (const ch of list) {
    if (quote) quote = ch === quote ? '' : quote
    else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '{') depth += 1
    else if (ch === '}') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      out.push(part)
      part = ''
      continue
    }
    part += ch
  }
  return [...out, part].map(unquote)
}

/** A rule file's `paths:` frontmatter (a list, a flow list or one value), and its text without the frontmatter. */
export const frontmatter = (raw: string): { paths: string[]; body: string } => {
  const text = raw.replace(/^﻿/, '')
  const found = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!found) return { paths: [], body: text }
  const lines = (found[1] ?? '').split(/\r?\n/)
  const at = lines.findIndex(line => /^paths\s*:/.test(line))
  const paths: string[] = []
  if (at >= 0) {
    const inline = (lines[at] ?? '').replace(/^paths\s*:/, '').trim()
    if (inline.startsWith('[')) paths.push(...splitList(inline.replace(/^\[|\]$/g, '')))
    else if (inline) paths.push(unquote(inline))
    else
      for (const line of lines.slice(at + 1)) {
        if (!line.trim()) continue
        const item = /^\s*-\s*(.+)$/.exec(line)
        if (!item) break
        paths.push(unquote(item[1] ?? ''))
      }
  }
  return { paths: paths.filter(Boolean), body: text.slice(found[0].length) }
}

/**
 * Every file's rules, each marked with the file it came from first. A rule written in two files is
 * kept once: it applies everywhere if either copy does, and to both scopes if both are scoped.
 */
export const parseSources = (sources: Source[]): Parsed => {
  const rules: Rule[] = []
  const skipped: string[] = []
  const notes: Rule[] = []
  const at = new Map<string, number>()
  for (const { name, text, path } of sources) {
    const { paths, body } = frontmatter(text)
    const one = parseRules(body)
    for (const rule of one.rules) {
      const i = at.get(rule.text)
      if (i === undefined) {
        at.set(rule.text, rules.length)
        const from = path ? { source: name, file: path } : { source: name }
        rules.push(paths.length > 0 ? { ...rule, ...from, paths } : { ...rule, ...from })
        continue
      }
      const kept = rules[i]
      if (!kept?.paths) continue
      if (paths.length === 0) {
        const { paths: _unscoped, ...rest } = kept
        rules[i] = rest
      } else rules[i] = { ...kept, paths: [...new Set([...kept.paths, ...paths])] }
    }
    for (const label of one.skipped) if (!skipped.includes(label)) skipped.push(label)
    for (const note of one.notes ?? []) {
      if (notes.some(other => other.text === note.text)) continue
      notes.push({ ...note, source: name, ...(path ? { file: path } : {}), ...(paths.length > 0 ? { paths } : {}) })
    }
  }
  return { rules, skipped, notes }
}

const globSource = (glob: string): string => {
  let out = ''
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] ?? ''
    if (glob.startsWith('**/', i)) (out += '(?:.*/)?'), (i += 2)
    else if (glob.startsWith('**', i)) (out += '.*'), (i += 1)
    else if (ch === '*') out += '[^/]*'
    else if (ch === '?') out += '[^/]'
    else if (ch === '[' && glob.indexOf(']', i + 2) > i) {
      const end = glob.indexOf(']', i + 2)
      const set = glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')
      out += `[${set}]`
      i = end
    } else if (ch === '{' && glob.indexOf('}', i) > i) {
      const end = glob.indexOf('}', i)
      out += `(?:${splitList(glob.slice(i + 1, end)).map(globSource).join('|')})`
      i = end
    } else out += esc(ch)
  }
  return out
}

/** A glob as Claude Code's `paths:` write them: `**` any folders, `*` and `?` within one name, `[ab]`, `{a,b}` either. */
export const globRe = (glob: string): RegExp => new RegExp(`^${globSource(glob.replace(/^\.?\//, ''))}$`)

// Words of the work an agent does for you: messages, posts, outreach, schedules, accounts, browsing.
const AUTOMATION =
  /\b(?:e-?mails?|DMs?|messages?|outreach|send\w*|post(?:s|ing|ed)?|publish\w*|LinkedIn|tweets?|reviewers?|schedul\w*|daily|every (?:day|morning)|bounces?|sign(?:s|ed)? in|passwords?|CAPTCHAs?|browser|tabs?|forms?|applications?|apply|recruiters?|founders?|maintainers?|comments?|PRs?|pull requests?|status updates?|prompts?|reports?|resumes?|priority|open source|contributions?)\b/i

/**
 * Whether a rule is about the work an agent does for you (a workflow rule, or an instruction about messages,
 * posts, schedules, accounts) rather than about code: commands, files and paths are technical.
 */
const WORKFLOW = new Set(['review', 'formTab', 'secret', 'mention', 'limit'])
export const isAutomation = (rule: Rule): boolean =>
  rule.checks.some(c => WORKFLOW.has(c.kind)) || (rule.checks.length === 0 && AUTOMATION.test(rule.text))

// --- checking a call ---

const shortTool = (tool: string) => tool.split('__').pop() ?? tool

const GH = /^gh\s+(?:-R\s+\S+\s+|--repo[\s=]\S+\s+)*(?:pr\s+(?:create|comment|review)|issue\s+(?:create|comment)|release\s+create)\b/

/**
 * What a call does in the world, from its tool name and its own summary. An MCP tool's name is read as
 * words (`slack_send_message`, `create_pull_request`); a browser click or key says what it does.
 */
export const actsOf = (call: Call): Act[] => {
  const acts = new Set<Act>()
  const [server = '', short = ''] = call.tool.startsWith('mcp__') ? call.tool.slice(5).split('__') : []
  const words = new Set(short.toLowerCase().split(/[_\-.]+/))
  const has = (...w: string[]) => w.some(x => words.has(x))
  // Claude Code's own session tools message other sessions, not people.
  const isOwn = /^ccd_/.test(server) || /^claude-in-chrome$|browser|computer/i.test(server)
  if (call.tool.startsWith('mcp__') && !isOwn) {
    const isGitHub = /github/i.test(server) || has('pull', 'pr', 'issue')
    if (isGitHub && has('create', 'add', 'comment', 'review', 'merge')) acts.add('github')
    else if (has('send', 'reply', 'forward') && !has('draft', 'get', 'list', 'read', 'search')) acts.add('send')
    else if (has('post', 'publish', 'tweet', 'comment') && !has('get', 'list', 'read', 'search')) acts.add(has('message', 'chat') ? 'send' : 'post')
  }
  // Prompts to other Claude sessions: the app's start and send tools, or SendMessage to a session (not to a helper agent).
  const isToSession = call.tool === 'SendMessage' && /^local_|^session/i.test(call.target ?? '')
  if (isToSession || /^mcp__ccd_session(?:_mgmt)?__(?:start_session|send_message)$/.test(call.tool)) acts.add('session')
  if (call.tool === 'Bash' && call.command) {
    for (const part of commandText(call.command).split(/&&|\|\||[;|\n]/)) {
      if (GH.test(part.trim().replace(/^(?:\w+=\S+\s+)*/, ''))) acts.add('github')
    }
  }
  if (/computer|browser|form_input/i.test(call.tool)) {
    for (const said of (call.summary ?? '').split(' · ')) {
      const s = said.trim()
      // "Sends the reply", "Clicks Send", "Presses Enter to send the message"; not "Opens the Send menu".
      const isSend = /^sends?\b/i.test(s) || /\b(?:clicks?|presses?|taps?)\b.*\bsend\b(?!\s+(?:menu|options|later|settings))/i.test(s)
      const isPost = /^(?:posts?|publish(?:es)?)\b/i.test(s) || /\b(?:clicks?|presses?|taps?)\b.*\b(?:post|publish)\b(?!\s+(?:composer|menu|dialog|settings|tab))/i.test(s)
      if (isSend) acts.add('send')
      if (isPost) acts.add('post')
    }
  }
  return [...acts]
}

const shortOf = (tool: string) => (tool.split('__').pop() ?? tool).toLowerCase()
const SECRET = /\b(?:passwords?|passcodes?|one-time codes?|verification codes?|2fa|otp|captchas?|sign(?:s|ing)?[\s-]?in|log(?:s|ging)?[\s-]?in)\b/i
const MESSAGE_FIELD = /\b(?:messages?|e-?mails?|repl(?:y|ies)|DMs?|posts?|compose\w*|body|notes?|comments?)\b/i

/** The tabs holding a filled, unsent form after these steps: typing fills a tab, a submit, send or close empties it. */
const SEARCHY = /\b(?:search\w*|address bar|url|query|filter\w*|find)\b/i
const DONE = /^(?:submits?|sends?|posts?|saves?|applies|confirms?)\b|\b(?:clicks?|presses?|taps?)\b.*\b(?:submit|send|post|save|apply|continue|next|done|confirm)\b/i

/**
 * The tabs holding a filled, unsent form after these steps. Typing into a form fills its tab (a search box
 * or the address bar does not); Enter, a submit, send, next or save click, or closing the tab empties it.
 */
export const tabsAfter = (filled: Array<string | number>, steps: Step[]): Array<string | number> => {
  const now = new Set(filled)
  for (const step of steps) {
    if (step.tabId === undefined || Number.isNaN(step.tabId)) continue
    const name = shortOf(step.tool)
    const said = step.summary ?? ''
    if ((name === 'form_input' || step.action === 'type') && !SEARCHY.test(said)) now.add(step.tabId)
    else if (name === 'tabs_close_mcp' || name === 'tabs_close') now.delete(step.tabId)
    else if (step.action === 'key' && /\b(?:Return|Enter)\b/i.test(step.typed ?? '')) now.delete(step.tabId)
    else if (DONE.test(said)) now.delete(step.tabId)
  }
  return [...now]
}

/** The repositories that new pull requests are opened in by this call: `gh pr create`, with `-R` or this folder. */
export const prsOpened = (call: Call): string[] => {
  if (call.tool !== 'Bash' || !call.command) return []
  const here = call.cwd.replace(/\/+$/, '').split('/').pop() ?? ''
  return commandText(call.command)
    .split(/&&|\|\||[;|\n]/)
    .map(part => part.trim())
    .filter(part => /^gh\s+(?:-R\s+\S+\s+|--repo[\s=]\S+\s+)*pr\s+create\b/.test(part))
    // By repository name: `-R owner/repo` and a clone folder named repo count together.
    .map(part => (/(?:-R|--repo)[\s=](\S+)/.exec(part)?.[1] ?? here).split('/').pop() ?? here)
}

/** What the call writes to someone: an MCP tool's message fields, and text typed where a message goes. */
const sentText = (call: Call) =>
  [call.outgoing ?? '', ...(call.steps ?? []).filter(s => s.typed && MESSAGE_FIELD.test(s.summary ?? '')).map(s => s.typed ?? '')].join('\n')

/** A subagent run whose own description or type says it reviews or verifies. */
export const isReviewer = (call: Call) =>
  /^(?:Agent|Task)$/.test(call.tool) && /\b(?:review\w*|verif\w*|audit\w*|fact-?check\w*)\b/i.test(call.agent ?? '')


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
/** A command with each heredoc's body taken out: the text it feeds a program is not a command that runs. */
export const withoutHeredocs = (command: string): string => {
  const out: string[] = []
  let end: string | null = null
  for (const line of command.split('\n')) {
    if (end !== null) {
      if (line.replace(/^\t+/, '').trim() === end) {
        end = null
        out.push(line)
      }
      continue
    }
    out.push(line)
    const opens = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(line)
    if (opens) end = opens[2] ?? null
  }
  return out.join('\n')
}

/** The command as it runs: no heredoc bodies, and quoted text emptied, so a commit message or a string names no command. */
export const commandText = (command: string): string =>
  withoutHeredocs(command).replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, quoted => `${quoted[0]}${quoted[0]}`)

/** The parts of a command that run in the project: after a `cd` out of it, the rest is not judged against its paths. */
const partsHere = (command: string, cwd: string): string[] => {
  const root = cwd.replace(/\/+$/, '')
  let isHere = true
  const here: string[] = []
  for (const part of withoutHeredocs(command).split(/&&|\|\||[;|\n]/)) {
    const segment = part.trim()
    const cd = /^(?:cd|pushd)(?:\s+(['"]?)([^'"\s]+)\1)?\s*$/.exec(segment)
    if (cd) {
      const dir = cd[2] ?? '~'
      const isAbsolute = /^[/~$]/.test(dir) || dir.startsWith('..')
      isHere = isAbsolute ? dir === root || dir.startsWith(`${root}/`) : isHere
      continue
    }
    if (isHere) here.push(part)
  }
  return here
}

const bashWrites = (command: string, cwd: string, path: string, isAppendOk: boolean): boolean => {
  const at = pathAt(cwd, path)
  const mention = mentionRe(cwd, path)
  const redirect = new RegExp((isAppendOk ? String.raw`(?<!>)>(?!>)` : '>>?') + String.raw`\s*['"]?${at}`)
  return partsHere(command, cwd).some(part => {
    if (redirect.test(part)) return true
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
  const runs = command === undefined ? undefined : commandText(command)
  const rel = FILE_TOOLS.has(call.tool) && call.file_path ? relative(call.cwd, call.file_path) : null

  for (const c of rule.checks) {
    if (c.kind === 'formTab') {
      let filled = new Set(call.filledTabs ?? [])
      for (const step of call.steps ?? []) {
        const isAway = shortOf(step.tool) === 'navigate' && !step.newTab
        if (isAway && step.tabId !== undefined && filled.has(step.tabId)) return `navigate: left a filled form in tab ${step.tabId}`
        filled = new Set(tabsAfter([...filled], [step]))
      }
      continue
    }
    if (c.kind === 'secret') {
      const typed = (call.steps ?? []).find(
        s =>
          (shortOf(s.tool) === 'form_input' || s.action === 'type' || s.action === 'key' || /click/.test(s.action ?? '')) &&
          SECRET.test(s.summary ?? ''),
      )
      if (typed) return `${shortOf(typed.tool)}: ${redact(typed.summary ?? '')}`
      continue
    }
    if (c.kind === 'mention') {
      if (!actsOf(call).some(act => c.acts.includes(act)) && !(call.steps ?? []).some(s => s.typed)) continue
      if (new RegExp(`(?<![\\w])${esc(c.word)}(?![\\w])`, 'i').test(sentText(call))) return `${shortTool(call.tool)}: the message mentions ${c.word}`
      continue
    }
    if (c.kind === 'limit') {
      const counts = { ...(call.prs ?? {}) }
      for (const repo of prsOpened(call)) {
        counts[repo] = (counts[repo] ?? 0) + 1
        if ((counts[repo] ?? 0) > c.max) return `gh pr create: PR ${counts[repo]} for ${repo} this session`
      }
      continue
    }
    if (c.kind === 'review') {
      const acts = actsOf(call).filter(act => c.acts.includes(act))
      if (acts.length === 0 || call.reviewed) continue
      // The command or browser summary, with addresses, numbers and tokens masked.
      const what = redact((call.command ?? call.summary ?? '').replace(/\s+/g, ' ').trim()).slice(0, 60)
      return `${shortTool(call.tool)}${what ? `: ${what}` : ''} · no reviewer agent since your last message`
    }
    if (c.kind === 'before') {
      const then = runs === undefined ? null : commandRe(c.then).exec(runs)
      if (!runs || !then || call.done?.includes(c.first)) continue
      // `npm test && git commit` runs the first command in the same call.
      const first = commandRe(c.first).exec(runs)
      if (first && first.index < then.index) continue
      return `Bash: ${redact((command ?? runs).replace(/\s+/g, ' ')).slice(0, 60)} · no ${c.first} since the last edit`
    }
    if (command !== undefined) {
      const isHit =
        c.kind === 'command'
          ? commandRe(c.fragment).test(runs ?? '')
          : c.kind === 'pattern'
            ? new RegExp(c.source).test(runs ?? '')
            : bashWrites(command, call.cwd, c.path, c.kind === 'appendOnly')
      if (isHit) return `Bash: ${redact(command.replace(/\s+/g, ' ')).slice(0, 80)}`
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
  const raw = call.tool === 'Bash' ? call.command : undefined
  const command = raw === undefined ? undefined : commandText(raw)
  const rel = call.file_path ? relative(call.cwd, call.file_path) : null
  return rule.checks.some(c => {
    if (c.kind === 'review') return actsOf(call).some(act => c.acts.includes(act))
    if (c.kind === 'formTab') return (call.steps ?? []).some(s => shortOf(s.tool) === 'navigate')
    if (c.kind === 'secret') return (call.steps ?? []).some(s => shortOf(s.tool) === 'form_input' || s.action === 'type')
    if (c.kind === 'mention') return actsOf(call).some(act => c.acts.includes(act))
    if (c.kind === 'limit') return prsOpened(call).length > 0
    if (c.kind === 'before') {
      return command !== undefined && (commandRe(c.then).test(command) || commandRe(c.first).test(command))
    }
    if (c.kind === 'path' || c.kind === 'appendOnly') {
      return (
        (raw !== undefined && partsHere(raw, call.cwd).some(part => mentionRe(call.cwd, c.path).test(part))) ||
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

/**
 * Whether a rule applies to the call. A rule with `paths:` applies only to calls on matching files:
 * a file tool's own file, or a file a shell command names.
 */
export const inScope = (rule: Rule, call: Call): boolean => {
  if (!rule.paths || rule.paths.length === 0) return true
  const globs = rule.paths.map(globRe)
  const rel = call.file_path ? relative(call.cwd, call.file_path) : null
  // A file outside the project is outside every scope.
  if (rel !== null) return !rel.startsWith('../') && globs.some(re => re.test(rel))
  const command = call.tool === 'Bash' ? call.command : undefined
  if (command === undefined) return false
  const root = `${call.cwd.replace(/\/+$/, '')}/`
  return command
    .split(/[\s'"=();|&<>`@]+/)
    .map(word => (word.startsWith(root) ? word.slice(root.length) : word.replace(/^\.\//, '')))
    .some(word => word !== '' && globs.some(re => re.test(word)))
}

/** A file edit makes an earlier test or lint run stale: the ordering rules start over. */
export const isEdit = (call: Call) => FILE_TOOLS.has(call.tool)

/** The `first` commands of ordering rules that this call ran. */
export const firstsRun = (rules: Rule[], call: Call): string[] => {
  const command = call.tool === 'Bash' && call.command !== undefined ? commandText(call.command) : undefined
  if (command === undefined) return []
  const firsts = rules.flatMap(rule => rule.checks.flatMap(c => (c.kind === 'before' ? [c.first] : [])))
  return [...new Set(firsts)].filter(first => commandRe(first).test(command))
}
