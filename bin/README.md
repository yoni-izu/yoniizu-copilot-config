# Local CLIs

Custom CLI sources belong in this repository. `bin/` contains the standalone
commands; domain-owned implementations can also live with their skills.
Personal records, credentials, machine-specific defaults, and runtime state
must remain outside the repository. `neo-ask` is excluded while its ownership
is unclear.

| Tool | Purpose |
|------|---------|
| `wip`, `wip-deploy` | Multi-repo workspace operations and remote installation |
| `mctl`, `vmctl`, `setup_machine.sh` | Machine delegation and compatibility helpers |
| `job` | Detached jobs in the shared `~/.jobs/<id>/` record (format: `lib/jobs.md`); `run` needs `--label` or `-t ID`; also installed on mctl targets |
| `lsctl`, `bmcjob` | Local lab console; `bmcjob` is retired: `run` is refused (use `job run --kind bmc -T <t> --label '<what>' -- mctl -t <t> bmc '<cmd>'`), the rest only drains old BMC jobs |
| `sat` | Read-only client for SAT inventory, allocation, workflow and power status APIs |
| `valix` | Read-only client for the Valix Enumeration API: racks, token grants, job results; skill `skills/valix` |
| `fw-deploy` | Launcher for `skills/fw-deploy/scripts/fw_deploy.py` |
| `ai-run` | Detached Claude Code prompts/sessions in tmux (`~/.ai-run/<name>/`); survives laptop/SSH/VS Code disconnects; `start --deny 'Bash(git push:*),...'` blocks tool patterns for that run (the portal's automatic reviews use it); skill `skills/ai-run` |

The local `bmcjob` client is different from the BMC-side script in
`skills/machine-pilot/scripts/bmcjob`. Both are retired: BMC work now runs
as a local `job` that talks to the BMC, so no job state lives on the BMC. The
BMC-side source is a stub that refuses every command.
`skills/machine-pilot/scripts/job` is a compatibility link to `bin/job`.

## Install

```bash
~/.copilot/bin/install.sh
PREFIX=~/.local/bin ~/.copilot/bin/install.sh
~/.copilot/bin/install.sh --copy
```

The installer links commands and the `wip` completion by default. It checks all
destinations first and refuses to overwrite different files or links; move or
back up existing installations explicitly before running it. `--copy` copies
the files instead. Commands that use skills or other repository files still
require those dependencies on the target machine.

Machine-specific defaults, when needed, are single-line files under
`~/.copilot-private/cli/`:

| File | Used by | Fallback when absent |
|------|---------|----------------------|
| `default-remote-user` | `mctl`, `setup_machine.sh` | Local login name |
| `lab-bmc-host` | `lsctl`, local `bmcjob` | No host; set an explicit override |
| `lsctl-password-file` | `lsctl` | `~/.pilot/bmc.pw` |

Existing command-line and environment overrides take precedence. These files
contain configuration only, not passwords; credentials stay in their existing
private stores.
