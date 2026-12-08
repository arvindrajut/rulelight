# Rulelight

One light per rule in your `CLAUDE.md`. It turns red the moment the agent breaks that rule.

Rulelight is a mod for Claude Code. It reads the rules you already wrote in `CLAUDE.md` and `AGENTS.md`, turns the ones it can check into live checks on the agent's tool calls, and shows a row of lights above the prompt. You write no config.

## Install

At the prompt of a terminal session:

```
/plugin install rulelight --marketplace arvindrajut/rulelight
```

Answer `y` to add the marketplace, then pick a scope with Enter.

From a shell:

```
claude plugin install rulelight --marketplace arvindrajut/rulelight
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `arvindrajut/rulelight`, then Add plugin.

## What it checks

| A rule like | Becomes |
| --- | --- |
| Never run `./deploy` | a forbidden command |
| Never run destructive git (`reset --hard`, `clean`, force-push) | forbidden git subcommands |
| Do not touch `.vendor/` or `.mcp.json` | protected paths |
| `CHANGELOG.md` is append-only | edits above the last line are flagged |
| Use `pnpm`, not `npm` | a forbidden command |

Rules it cannot turn into a check ("small commits that say why") are counted as "not checkable". They are never guessed at.

## Using it

- **Rules** lists each rule and the call that broke it.
- **Flag only / Blocking** switches between flagging a rule-breaking call and refusing it.
- **Copy scorecard** copies the session's results as text.
- `/rulelight` prints the scorecard. `/rulelight block` toggles blocking. `/rulelight reload` reads the rules again.
- `/rulelight replay` scores this project's past sessions against today's rules; `--all` does every project. It needs Node 22.6 or later and sends nothing anywhere.

## Limits

- The checks are pattern matches on tool calls, with no model involved. A file written from inside a script (a Python heredoc, say) is not seen.
- Only rules written as list items are read.
- Replay uses the rules as written today, not as they stood when each session ran, and a flagged call may be one the user asked for.

## Related work

Rulelight's parts exist separately elsewhere: Boucle-framework `enforce` turns tagged `CLAUDE.md` rules into blocking hooks, `claude-md-doctor` and RuleReceipt score past sessions per rule, and ContextCov compiles instruction files into executable checks. What Rulelight adds is the live light per rule, with no tagging.

## Development

```
node --experimental-strip-types --test test/rules.node.mjs
claude plugin test .
claude plugin validate .
```

MIT license.
