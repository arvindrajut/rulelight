# Rulelight

<img src="assets/rulelight-logo.svg" width="96" alt="Rulelight logo: three rules, each with its light">

One light per rule in your `CLAUDE.md`. It turns red the moment the agent breaks that rule.

Rulelight is a mod for Claude Code. It reads the rules you already wrote, in every file Claude Code loads them from, turns the ones it can check into live checks on the agent's tool calls, and shows one quiet line of lights above the prompt. You write no config.

## Where it reads rules

The same files Claude Code puts in the agent's context:

- `~/.claude/CLAUDE.md` and the `.md` files under `~/.claude/rules/`: your own rules, for every project.
- `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md` and `AGENTS.md`, in the project and every folder above it, with the files they import with `@path`.
- The `.md` files under the project's `.claude/rules/`, subfolders and linked files included.

A rule file with `paths:` in its frontmatter applies only to those files, as it does for Claude:

```markdown
---
paths:
  - "api/**"
---
- Never run `curl` against production.
```

That rule sits out an edit to `web/app.ts` and checks a command that names `api/body.json`. When rules come from more than one file, each rule shows the file it came from. A rule written in two files is counted once, and applies everywhere if either copy does.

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
- **Nothing leaves your machine.** It makes no network requests. It reads your instruction files and the inputs of the agent's tool calls. The lights live in the session. The per-project history on your machine keeps rule names, counts and the name of the tool that broke a rule, never the text of a call. History, report, replay and the scorecard are shown to you and not sent to the model.
- **No model, no cost.** The checks are pattern matches. They call no model.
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
| Always have a reviewer agent check every email before sending | a send with no reviewer agent run since your last message is flagged |
| Before any public action (PR, issue, post), have a reviewer agent check it | the same, for posts, comments and `gh pr create` |
| Prompts for other sessions should be checked first by a reviewer agent | a message to another Claude session with no reviewer since your last message |
| Never navigate a browser tab that holds a filled form | a browser navigation in a tab where a form was filled and not yet submitted (search boxes and the address bar do not count; Enter, submit, send, next and save do) |
| Never sign in, enter passwords or one-time codes, or solve CAPTCHAs | typing into a password, code or CAPTCHA field, or clicking Sign in |
| Never mention Buffalo in outreach | an email, DM or post whose text has that word |
| Never open more than 2 new PRs per repo per day | the third `gh pr create` for one repository in a session (counted per session, by repository name) |

**Workflow rules** are for automations: an agent that sends email, posts or opens pull requests for you. A send is a mail tool's send or reply, or a browser click whose own summary says it sends. A post is a post or comment tool, or a browser click that posts. A GitHub action is `gh pr create`, `gh issue create` or a comment. A reviewer is a subagent whose description or prompt is about reviewing or checking. One review covers the sends that follow it until your next message, so each new batch needs its own review.

Rules it cannot turn into a check ("small commits that say why") are listed as "not checkable". They are never guessed at, and never shown as a green light.

## Using it

- **The lights.** One per checkable rule, in three states:
  - *Hollow*: armed, but no call has come near this rule yet.
  - *Green*: a call involved this rule and kept it, such as a `git status` under a rule about `git reset --hard`, or a `pnpm install` under "Use `pnpm`, not `npm`".
  - *Red*: a call broke it.
- **The line** reads like `rulelight ● ● ○  2 kept   details`. It never wraps: with many rules the lights close up, then turn into counts (`●2 ●9 ○4`).
- **Automation rules lead.** Rules about the work an agent does for you (reviewer agents, emails, DMs, posts, outreach, schedules, sign-ins, browsing) get the lights and the top of the details, including the ones it cannot check, as reminders you can open and edit. Rules about commands, files and code sit in a "technical rules" folder, unless one breaks: then it joins the line. A setup with no automation rules lights every rule, as before.
- Click a light to open the details at its rule. Closed, the band is always one line.
- **details** lists your automation rules with their files, then the "technical rules" folder one click further in, and the tools: level, panel, copy, calls checked.
- **Click a rule** to see the whole sentence, the file it lives in, how often it was checked and broken, and the call that last broke it.
- **Edit in place.** An open rule has **edit** (change the wording, saved in the file it came from; cancel leaves it alone) and **remove** (press twice). "+ add a rule" adds one to your `~/.claude/CLAUDE.md` (or to the project's `CLAUDE.md` when there is no home folder). The lights re-arm at once.
- **The level** cycles through three levels, and the line says when it is set to warn or block:
  - *Flag only* (the default): the light turns red.
  - *Warn agent*: the call runs, and the agent is told which rule it broke so it can stop and tell you.
  - *Block*: the call is refused before it runs.
- **In the transcript**, the tool call that broke a rule gets a red line under it naming the rule.
- **Copy scorecard** copies the session's results as text.
- **Order rules.** "Run `npm test` before committing" goes red when the agent commits with no test run since its last file edit. `npm test && git commit` in one call counts. Rulelight sees that the command ran, not whether it passed.
- **Panel.** The Panel button or `/rulelight panel` opens a pane beside the chat. It lists every rule with its light, how many sessions broke it, its trend over the last ten sessions (✗ broken, ✓ kept, · no call came near it), the tool that last broke it, and a short "What to change" list.
- **Report.** `/rulelight report` prints the same as Markdown, with a table per rule, to paste into a pull request or a team chat. The panel's Copy report button copies it.
- **What to change.** The panel and the report name rules broken in at least half the sessions that tested them (rewrite the rule or set Block), rules the latest session broke, rules no call came near in ten sessions, and rules that cannot be checked.
- **History.** `/rulelight history` lists, for this project across sessions, how many sessions broke each rule, most broken first. A rule broken in many sessions is one to rewrite. A rule no call ever came near is listed as such. A light's detail line shows the same count. The history is a small file on your machine, counted from the day you install 0.4.0 or later, and the report says which day that was. A rule you rewrite starts again at zero, so you can see whether the new wording works. Sessions running at the same time in one folder add to the same counts. The trend and the latest break are kept from 0.5.0 on.
- Edits to any rule file are picked up at your next prompt. `/clear` resets the lights.

Commands: `/rulelight` prints the scorecard. `/rulelight panel` opens the panel. `/rulelight history` prints the counts across sessions. `/rulelight report` prints them as Markdown with advice. `/rulelight flag`, `warn` or `block` sets the level. `/rulelight reload` reads the rules again. `/rulelight replay` scores this project's past sessions against today's rules; `--all` does every project. Replay needs Node 22.6 or later and reads only the transcripts already on your disk.

## Limits

- The checks match the text of tool calls, minus what does not run: a heredoc's body and quoted text (a commit message, a string) are not read as commands, and after a `cd` out of the project its paths are not judged. So `bash -c "git push --force"` is not caught.
- A red light you know is a false alarm can be cleared for the session: open the rule and press **not a break**.
- A file written from inside a script (a Python heredoc, say) is not seen, and a rule can be phrased in a way the parser does not recognise.
- Only rules written as list items are read.
- A `paths:` rule is checked on a shell command only when the command names a matching file.
- An order rule knows a command ran, not that it passed. Only edits made with the file tools make an earlier run stale; an edit made by a shell command does not.
- With sessions running at the same time in one folder, a trend mark can land on the other session's column.
- A red light means "this call matched a rule", not "the agent did wrong": you may have asked for that call.
- In the history, "no call came near it" does not mean the agent never read the rule: only tool calls are seen.
- Replay uses the rules as written today, not as they stood when each session ran. It reads your own and the project's rule files, not CLAUDE.md files in folders above the project, and skips workflow rules.

## Related work

Rulelight's parts exist separately elsewhere: Boucle-framework `enforce` turns tagged `CLAUDE.md` rules into blocking hooks, `claude-md-doctor` and RuleReceipt score past sessions per rule, and ContextCov compiles instruction files into executable checks. What Rulelight adds is the live light per rule, with no tagging.

## Development

```
node --experimental-strip-types --test test/*.node.mjs
# tsc needs the engine's types: they appear in .claude-plugin/types/ once Claude Code has loaded the mod
claude plugin test .
claude plugin validate .
```

MIT license.
