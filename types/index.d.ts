export type Check =
  | { kind: 'command'; fragment: string }
  | { kind: 'pattern'; label: string; source: string }
  | { kind: 'path'; path: string }
  | { kind: 'appendOnly'; path: string }

export type Rule = { label: string; text: string; checks: Check[] }
export type Parsed = { rules: Rule[]; skipped: string[] }
/** One broken rule: the rule's text, and the call that broke it. */
export type Trip = { rule: string; label: string; what: string; id: string }
/** How many calls were checked, and how many of them came near each rule (by the rule's text). */
export type Seen = { calls: number; touched: Record<string, number> }
/**
 * One project's history across sessions, by the rule's text: the sessions a rule was armed in,
 * the sessions a call came near it, the sessions that broke it, and the calls that broke it.
 */
export type Past = {
  sessions: number
  rules: Record<string, { armed: number; tested: number; broken: number; breaks: number }>
  /** The day counting began, YYYY-MM-DD. */
  since?: string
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
      home: string | null
      isCounted: boolean
      level: Level
      isOpen: boolean
      selected: string | null
    }
  }
}
