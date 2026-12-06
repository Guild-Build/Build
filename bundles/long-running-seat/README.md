# Long-Running Seat

For people who keep a Claude Code session open across days of work. Keep the next decision in the conversation and the long output in a file.

- **lean-start-playbook** — Use the [playbook](playbooks/lean-start.md) on demand or put its rules in the project instructions.
- **context-budget** — Measure the cost of a fresh start and record the conditions needed to compare it.
- **handoff-note** — Leave the next person the change, checks, gaps and next step.
- **errand-seat** — Write the task, working folder and fact you need in a fresh letter, then give the agent its path. It returns a one-line knock pointing to the full result beside the letter.
- **one-reviewed-door** — Ask before running a shell command that matches the project’s production list outside its reviewed command.

Installing this build changes no settings. A plug-in cannot set the session’s compaction size or switch off plug-ins and connectors. The errand seat uses Read and Bash. Its instructions forbid pushing, merging and changing settings. Bash retains the permissions of the session.

## Install in Claude Code

```sh
claude plugin marketplace add https://buildguild.gg/.claude-plugin/marketplace.json
claude plugin install long-running-seat@buildguild
```

## Choose the reviewed door

Projects with production commands can put a plain-text file named `.reviewed-door` at the project root where Claude Code starts. A project that releases through `./ops/release --live` can use this file.

```text
door ./ops/release --live
match --live
match service publish
```

Set `door` to the complete invocation of the reviewed script or command, using plain words separated by spaces. Each `match` is a case-sensitive, literal fragment of the shell text. Choose fragments that cover the production spellings your project uses. A quoted mention also matches. Blank lines and lines beginning with `#` are ignored.

Run the door exactly as written from the project root. An extra shell command or argument on a matching invocation triggers confirmation. A malformed file also triggers confirmation. With no file the hook stays silent.

The [original Lean Start playbook](https://github.com/Guild-Build/Build/blob/main/bundles/lean-start/playbooks/lean-start.md) includes the background to the rules.
