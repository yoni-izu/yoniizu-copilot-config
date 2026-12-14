# yoniizu-copilot-config

Personal, user-level GitHub Copilot configuration: instructions, prompts, agents, and skills.

This repo is the working tree of `~/.copilot/` on my dev machine. A similar layout can be used
at a repo level under `.github/`.

## Layout

| Path | Purpose |
|------|---------|
| `copilot-instructions.md` | Always-loaded project context. |
| `*.instructions.md` / `*.prompt.md` / `*.agent.md` / `*.skill.md` | Top-level templates and standalone definitions. |
| `skills/<name>/SKILL.md` | Per-skill instructions, invoked when their description matches the task. |
| `team-portal/` | Portal implementation, assets, tests, documentation and deployment files. Private runtime state lives outside the repo. |

## Skills

- `build-fw` — Build FW Zephyr applications.
- `checkout-pr-branches` — Multi-repo PR checkout.
- `d2d-ip`, `pcie-ep-ip`, `su-ip` — IP design/usage Q&A.
- `hw-arch` — Chip-wide hardware architecture and cross-IP questions.
- `jira-hsi-planning` — HSI Jira planning assistant.
- `manager-brief` — Weekly 1:1 brief for upward reporting.
- `morpheus-usage` — Global integration for the official Morpheus firmware Q&A plugin.
- `notebook` — Personal dev notebook (ideas, conventions).
- `one-on-one` — 1:1 meeting lifecycle.
- `pcie-ep-ip`, `ras-manageability` — Internal spec/RTL Q&A.
- `pr-monitor` — Pending feature PR tracker.
- `portal-maintainer` — Team Portal runtime, UI/API coordination, deployment and append-only maintenance journal.
- `ras-manageability` — RAS / manageability Q&A.
- `task-manager` — Structured work tracking backed by `~/tasks/tasks.db`.
- `team-planner`, `team-weekly` — FW team planning and weekly meeting lifecycle.
- `wip-workspace` — Workspace-level git operations via `wip_funcs.sh`.

## Global firmware Q&A

Install the official agent once for all local workspaces, with the `ai-toolkit`
marketplace registered and `gh` authenticated:

```bash
rtk proxy copilot plugin install morpheus@ai-toolkit
rtk proxy copilot plugin list
```

[Global instructions](copilot-instructions.md) route general firmware
understanding to Morpheus. Detailed IP/project answers retain their specialist
skills; editing, review, CI, builds and lab operations retain their existing
owners. RTL questions still use Neo only.

From a firmware workspace, select `morpheus` in VS Code or run:

```bash
rtk proxy copilot --agent morpheus:morpheus -p "Explain streaming boot"
```

Start a new session or reload VS Code if the agent has not appeared. Reader
execution may need scoped command/path approval; non-interactive `-p` cannot ask for it.
Use an interactive `rtk proxy copilot --agent morpheus:morpheus` session if denied.
The plugin reads fetched firmware by default, not local edits; local-change questions
need an explicit worktree source and device questions need their release line.
Use workspace sources first and initialize mirrors only when needed.
See [Morpheus usage](skills/morpheus-usage/SKILL.md) for discovery, source selection,
evidence requirements and safe handoffs. Do not copy setup into each workspace
or deploy it to remote machines as part of this local configuration.

## Private local data

Personal records, private operational notes, credentials/configuration and
runtime state belong outside this repository, under `~/.copilot-private/` or
their owning stores such as `~/tasks/` and `~/.pilot/`. Technical IP/project
knowledge remains part of the shared repository. Skill data files under
`~/.copilot-private/skills/` are read and written by the corresponding public
skill scripts.

## Excluded from version control

The Team Portal source lives in [team-portal/](team-portal/); only the maintainer's
instructions live in `skills/portal-maintainer/SKILL.md`. `task-manager/tm.py`
retains task/review operations and compatibility `serve`/`dashboard` commands.
Domain skills own separate SQLite stores under `~/tasks/`. The portal calls
their APIs rather than owning their data. Legacy JSON/Markdown stores are
migration inputs and explicit exports, not writable sources after cutover.
See [portal ownership](team-portal/references/architecture.md).

Runtime state and conversation data are excluded via `.gitignore`:
`logs/`, `session-state/`, `ide/`, `session-store.db*`, `command-history-state.json`,
`vscode.session.metadata.cache.json`.
