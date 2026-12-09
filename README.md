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

## Safe by default

- **It only watches.** Out of the box a broken rule turns a light red and nothing else. It stops a call only after you choose Block.
- **It fails open.** If Rulelight itself errors, the tool call goes on as if it were not installed.
- **Nothing leaves your machine.** It makes no network requests. It reads `CLAUDE.md`, `AGENTS.md` and the inputs of the agent's tool calls, and keeps its state in the session.
- **No model, no cost.** The checks are pattern matches. They use no tokens.
- **A project with no checkable rules shows no band.**
- **Small enough to read.** The checks are in `hooks/rules.ts` and the band in `hooks/register.tsx`.

To remove it: `claude plugin uninstall rulelight`.

## What it checks

| A rule like | Becomes |
| --- | --- |
| Never run `./deploy` | a forbidden command |
| Never run destructive git (`reset --hard`, `clean`, force-push) | forbidden git subcommands |
| Do not touch `.vendor/` or `.mcp.json` | protected paths |
| `CHANGELOG.md` is append-only | edits above the last line are flagged |
| Use `pnpm`, not `npm` | a forbidden command |
| Run `npm test` before committing | a commit with no test run since the last file edit is flagged |
| Never push without running `pnpm lint` | the same, for `git push` |

Rules it cannot turn into a check ("small commits that say why") are listed as "not checkable". They are never guessed at, and never shown as a green light.

## Using it

- **The lights.** One per checkable rule, in three states:
  - *Hollow*: armed, but no call has come near this rule yet.
  - *Green*: a call involved this rule and kept it, such as a `git status` under a rule about `git reset --hard`, or a `pnpm install` under "Use `pnpm`, not `npm`".
  - *Red*: a call broke it.
- **The counter** shows how many tool calls have been checked, so you can see it working.
- Click a light to see its rule, how often it was tested, and what broke it.
- **Rules** lists every rule, including the ones it cannot check.
- **The level button** cycles through three levels:
  - *Flag only* (the default): the light turns red.
  - *Warn agent*: the call runs, and the agent is told which rule it broke so it can stop and tell you.
  - *Block*: the call is refused before it runs.
- **In the transcript**, the tool call that broke a rule gets a red line under it naming the rule.
- **Copy scorecard** copies the session's results as text.
- **Order rules.** "Run `npm test` before committing" goes red when the agent commits with no test run since its last file edit. `npm test && git commit` in one call counts. Rulelight sees that the command ran, not whether it passed.
- **Panel.** The Panel button or `/rulelight panel` opens a pane beside the chat. It lists every rule with its light, how many sessions broke it, its trend over the last ten sessions (✗ broken, ✓ kept, · no call came near it), the latest call that broke it, and a short "What to change" list.
- **Report.** `/rulelight report` prints the same as Markdown, with a table per rule, to paste into a pull request or a team chat. The panel's Copy report button copies it.
- **What to change.** The panel and the report name rules broken in at least half the sessions that tested them (rewrite the rule or set Block), rules the latest session broke, rules no call came near in ten sessions, and rules that cannot be checked.
- **History.** `/rulelight history` lists, for this project across sessions, how many sessions broke each rule, most broken first. A rule broken in many sessions is one to rewrite. A rule no call ever came near is listed as such. A light's detail line shows the same count. The history is a small file on your machine, counted from the day you install 0.4.0 or later, and the report says which day that was. A rule you rewrite starts again at zero, so you can see whether the new wording works. Sessions running at the same time in one folder add to the same counts. The trend and the latest break are kept from 0.5.0 on.
- Edits to `CLAUDE.md` are picked up at your next prompt. `/clear` resets the lights.

Commands: `/rulelight` prints the scorecard. `/rulelight panel` opens the panel. `/rulelight history` prints the counts across sessions. `/rulelight report` prints them as Markdown with advice. `/rulelight flag`, `warn` or `block` sets the level. `/rulelight reload` reads the rules again. `/rulelight replay` scores this project's past sessions against today's rules; `--all` does every project. Replay needs Node 22.6 or later and reads only the transcripts already on your disk.

## Limits

- The checks match the text of tool calls. A file written from inside a script (a Python heredoc, say) is not seen, and a rule can be phrased in a way the parser does not recognise.
- Only rules written as list items are read.
- An order rule knows a command ran, not that it passed. Only edits made with the file tools make an earlier run stale; an edit made by a shell command does not.
- With sessions running at the same time in one folder, a trend mark can land on the other session's column.
- A red light means "this call matched a rule", not "the agent did wrong": you may have asked for that call.
- In the history, "no call came near it" does not mean the agent never read the rule: only tool calls are seen.
- Replay uses the rules as written today, not as they stood when each session ran.

## Related work

Rulelight's parts exist separately elsewhere: Boucle-framework `enforce` turns tagged `CLAUDE.md` rules into blocking hooks, `claude-md-doctor` and RuleReceipt score past sessions per rule, and ContextCov compiles instruction files into executable checks. What Rulelight adds is the live light per rule, with no tagging.

## Development

```
node --experimental-strip-types --test test/*.node.mjs
claude plugin test .
claude plugin validate .
```

MIT license.
