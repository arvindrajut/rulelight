export type Check =
  | { kind: 'command'; fragment: string }
  | { kind: 'pattern'; label: string; source: string }
  | { kind: 'path'; path: string }
  | { kind: 'appendOnly'; path: string }

export type Rule = { label: string; text: string; checks: Check[] }
export type Parsed = { rules: Rule[]; unchecked: number }
/** One broken rule: which rule (its place in the list) and the call that broke it. */
export type Trip = { rule: number; label: string; what: string }

declare module 'claude-code' {
  interface PluginState {
    rulelight: { parsed: Parsed; trips: Trip[]; isBlocking: boolean; isOpen: boolean }
  }
}
