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
/** What a broken rule does: light only, tell the agent, or refuse the call. */
export type Level = 'flag' | 'warn' | 'block'

declare module 'claude-code' {
  interface PluginState {
    rulelight: {
      parsed: Shaped<Parsed>
      trips: Shaped<Trip[]>
      seen: Shaped<Seen>
      level: Level
      isOpen: boolean
      selected: string | null
    }
  }
}
