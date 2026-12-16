---
name: ai-run
description: "Run a Claude Code prompt or whole session detached in tmux on the current machine (or an mctl target) so it survives laptop shutdown, SSH drops and VS Code disconnects, then inspect, answer, stop or resume it. Use when: run this unattended, run to completion, detach this work, start a background Claude session, keep working after I close my laptop, long AI task on the VM, check on / tail / resume a detached run, ai-run."
argument-hint: "start [-n NAME] [-C DIR] [-i] PROMPT | list | status NAME | log NAME | report NAME | attach NAME | send NAME TEXT | stop NAME | resume NAME | talk NAME | doctor"
---

# ai-run — detached Claude Code runs

`~/bin/ai-run` (source: `~/.copilot/bin/ai-run`) launches Claude Code inside a
detached **tmux** session on *this* machine. The run is independent of the
terminal, SSH connection or VS Code window that started it, so a laptop
shutdown does not stop it. Each run keeps its state in `~/.ai-run/<name>/`.

Why not the VS Code Agents window or vm-delegate:

- The VS Code agent host finishes the *current turn* after a disconnect, then
  exits after a 5 minute idle timeout. Anything that pauses for a question or a
  permission prompt sits blocked until you reconnect.
- `mctl` (vm-delegate) detaches deterministic FW jobs (build/test/scripts) on a
  mirror workspace. It has no notion of an interactive AI session.

## Prerequisites (one-time, per machine)

| Need | How | Checked by |
|---|---|---|
| Claude Code CLI | `curl -fsSL https://claude.ai/install.sh \| bash` (→ `~/.local/bin/claude`) | `ai-run doctor` |
| Standalone login | `~/.local/bin/claude auth login` (browser step, must be done by the user) | `ai-run doctor`, refused by `start` otherwise |
| tmux | system package | `ai-run doctor` |
| TUI onboarding (only for `-i`) | run `claude` once in a terminal, finish the wizard, `/exit` | `ai-run doctor` |

On the Main VM all of this is installed by `mctl provision vm` (recipe
`claude` in `skills/vm-delegate/provision/`); the login and onboarding steps are
reported as `todo` items because they need a human in a browser.

**Login caveat.** Inside a VS Code agent session the environment carries
`ANTHROPIC_BASE_URL=http://127.0.0.1:<port>` and `ANTHROPIC_AUTH_TOKEN`: a
per-session proxy that dies with the agent host. `claude auth status` reports
*logged in* there even when the CLI has no credentials of its own. `ai-run`
scrubs these variables (and the `CLAUDE_*` harness markers) before launching
and before its login check, so it tells the truth. `--keep-env` disables the
scrub for a shell whose gateway config is permanent (for example a LiteLLM
gateway exported from `.bashrc`).

## Commands

```bash
ai-run start [-n NAME] [-C DIR] [-m MODE] [-i] [--model M] [--allow TOOLS] [--raw] [--keep-env] \
             [--resume SESSION_ID | --continue] [-f FILE | PROMPT | -]
ai-run list                      # every run: name, state, started, dir
ai-run status NAME               # state, rc, session id, paths, last assistant output
ai-run log NAME [N]              # last N assistant messages/tool calls from the transcript
ai-run tail NAME [N]             # follow the raw output (headless) or terminal (-i) log
ai-run report NAME               # cat ~/.ai-run/NAME/report.md
ai-run attach NAME               # attach to the live tmux (Ctrl-b d detaches)
ai-run send NAME "text"          # type into a live -i session (answer a question, steer)
ai-run stop NAME                 # Ctrl-C twice, then kill; rc=130, resumable
ai-run resume NAME [PROMPT]      # new detached run continuing the same Claude session
ai-run talk NAME                 # open the finished run's session interactively in this terminal
ai-run rm NAME                   # delete a finished run's record
ai-run doctor                    # claude, login, onboarding, tmux, env check
ai-run -t TARGET <cmd …>         # run any of the above on an mctl target (ai-run must exist there)
```

States: `running` · `finished-idle` (an `-i` run that wrote its report and is
waiting for input) · `done` · `failed rc=N` · `stopped` · `dead` (tmux gone
without an rc: reboot or external kill).

### Modes

- **Headless (default)**: `claude -p`. No dialogs, exits when the task ends,
  `rc` recorded, clean `output.log`. Best for "run to completion".
- **Interactive (`-i`)**: the TUI. Stays alive after the task so you can
  `attach`/`send` and keep working in the same session. Needs the one-time
  onboarding; `ai-run` pre-marks the directory as trusted so the trust dialog
  does not block the start.

### Permission mode (`-m`)

Default `dontAsk` with the allowlist
`Bash,Read,Edit,MultiEdit,Write,NotebookEdit,Glob,Grep,Agent,Skill,TodoWrite,WebFetch,WebSearch`
(override with `--allow` or `AI_RUN_ALLOW`). Allowed tools run; anything else is
*denied* instead of prompting, so a run can never hang on a permission dialog.
Deny rules from `~/.claude/settings.json` still apply. `auto` is accepted but
its server-side check is refused through the VS Code proxy; verify it works with
a standalone login before relying on it. `bypassPermissions` adds
`--dangerously-skip-permissions`.

### The unattended preamble

Unless `--raw`, the prompt is prefixed with instructions to: decide routine
things alone and state assumptions; never stop to ask; write anything truly
blocking to `~/.ai-run/<name>/BLOCKED.md`; bound every wait; and as the last
step write a standalone `report.md` (asked, done, verification output,
remaining). `status` surfaces BLOCKED/report, `report` prints it. The run dir is
passed with `--add-dir` so writing there is in scope.

## Run record `~/.ai-run/<name>/`

| File | Content |
|---|---|
| `prompt.md` | preamble + task as sent |
| `run.sh` | exact command; `bash -l run.sh` reproduces the run by hand |
| `meta.env` | name, dir, mode, interactive, session_id, model, host, started/ended, keep_env |
| `output.log` | headless stdout/stderr (`tee`) |
| `tty.log` | raw terminal capture (`tmux pipe-pane`) |
| `rc` | exit code (130 = stopped by `ai-run stop`) |
| `report.md`, `BLOCKED.md` | written by the agent per the preamble |

The Claude transcript itself lives under `~/.claude/projects/*/<session_id>.jsonl`;
`log` reads it, and `resume`/`talk` continue it by session id.

## Typical flows

```bash
# long FW task on the VM, from any shell on the VM
cd ~/projects/iridium/one/fw
ai-run start -n pcie-ep-refactor -f ~/tasks/pcie-ep-refactor.md
ai-run status pcie-ep-refactor        # later, from a fresh SSH session
ai-run report pcie-ep-refactor

# from WSL, on the Main VM (auto-wakes it; ai-run + login must exist there)
ai-run -t vm start -C ~/projects/iridium/one/fw -n nightly-triage -f triage.md
ai-run -t vm status nightly-triage

# interactive: start detached, peek, steer, leave
ai-run start -i -n explore "Investigate why L0 fails on PR 1234; do not push."
ai-run attach explore                 # Ctrl-b d to detach
ai-run send explore "also check the merge-queue logs"

# it got stuck or you want more
ai-run stop explore
ai-run resume explore "Skip the Palladium part; finish the rest and report."
ai-run talk explore                   # discuss the result in the same session
```

## Agent guidance

- When the user asks for long or unattended work and you are in a session that
  may be disconnected, propose `ai-run start` rather than running it inline.
  Prefer headless unless they want to keep talking to it.
- Put the task in a file (`-f`) when it is more than a few lines; include
  acceptance criteria and what *not* to do (push, flash, delete).
- Report back with `status` and `report`, not by attaching, unless asked.
- `start` refuses when the CLI has no standalone login. Do not work around it
  with `--keep-env` inside a VS Code agent session: that run dies with the
  session. Ask the user to run `claude auth login` on that machine.
- Keep the VM alive for the duration (`mctl -t vm lease`); a stopped instance
  ends the run and leaves it `dead`.
