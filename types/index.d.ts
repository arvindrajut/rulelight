export type Check =
  /** `prefer` is the command the rule asks for instead: running it keeps the rule. */
  | { kind: 'command'; fragment: string; prefer?: string }
  | { kind: 'pattern'; label: string; source: string }
  | { kind: 'path'; path: string }
  | { kind: 'appendOnly'; path: string }
  /** `then` may run only after `first` has run since the last file edit. */
  | { kind: 'before'; first: string; then: string }
  /** A send, post or GitHub action may happen only after a reviewer agent ran since the person's last message. */
  | { kind: 'review'; acts: Act[] }
  /** No browser navigation away from a tab whose form was filled and not yet submitted. */
  | { kind: 'formTab' }
  /** No typing passwords or codes, signing in, or solving CAPTCHAs in the browser. */
  | { kind: 'secret' }
  /** An outgoing message or post must not contain `word`. */
  | { kind: 'mention'; word: string; acts: Act[] }
  /** At most `max` new pull requests per repository in a session. */
  | { kind: 'limit'; max: number }

/** What an automation does in the world: sends a message, posts publicly, or acts on GitHub. */
export type Act = 'send' | 'post' | 'github' | 'session'

export type Rule = {
  label: string
  text: string
  checks: Check[]
  /** The file the rule was read from, as shown: `CLAUDE.md`, `~/.claude/CLAUDE.md`, `.claude/rules/api.md`. */
  source?: string
  /** From a rule file's `paths:` frontmatter: the rule applies only to calls on these files. */
  paths?: string[]
  /** The file's absolute path, so the rule can be edited where it is written. */
  file?: string
}
export type Parsed = {
  rules: Rule[]
  skipped: string[]
  /** The rules it cannot check, kept whole so they can be shown, opened and edited. */
  notes?: Rule[]
}
/** One broken rule: the rule's text, and the call that broke it. */
export type Trip = { rule: string; label: string; what: string; id: string }
/** How many calls were checked, and how many of them came near each rule (by the rule's text). */
export type Seen = { calls: number; touched: Record<string, number> }
/**
 * One project's history across sessions, by the rule's text: the sessions a rule was armed in,
 * the sessions a call came near it, the sessions that broke it, and the calls that broke it.
 * `recent` holds one letter per session, oldest first, at most ten: b broken, k kept, u untested.
 */
export type Past = {
  sessions: number
  rules: Record<string, PastRule>
  /** The day counting began, YYYY-MM-DD. */
  since?: string
}
export type PastRule = {
  armed: number
  tested: number
  broken: number
  breaks: number
  recent?: string
  /** The latest call that broke it. */
  last?: { day: string; what: string }
}
/** What a broken rule does: light only, tell the agent, or refuse the call. */
export type Level = 'flag' | 'warn' | 'block'

declare module 'claude-code' {
  interface PluginState {
    rulelight: {
      parsed: Shaped<Parsed>
      trips: Shaped<Trip[]>
      seen: Shaped<Seen>
      past: Shaped<Past>
      done: string[]
      reviewed: boolean
      filledTabs: Array<string | number>
      prs: Record<string, number>
      home: string | null
      isCounted: boolean
      level: Level
      isOpen: boolean
      isProjectOpen: boolean
      editing: string | null
      confirming: string | null
      selected: string | null
    }
  }
}
