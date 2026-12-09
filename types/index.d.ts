export type Check =
  /** `prefer` is the command the rule asks for instead: running it keeps the rule. */
  | { kind: 'command'; fragment: string; prefer?: string }
  | { kind: 'pattern'; label: string; source: string }
  | { kind: 'path'; path: string }
  | { kind: 'appendOnly'; path: string }
  /** `then` may run only after `first` has run since the last file edit. */
  | { kind: 'before'; first: string; then: string }

export type Rule = { label: string; text: string; checks: Check[] }
export type Parsed = { rules: Rule[]; skipped: string[] }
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
      home: string | null
      isCounted: boolean
      level: Level
      isOpen: boolean
      selected: string | null
    }
  }
}
