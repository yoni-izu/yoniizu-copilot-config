# Always loaded project context instructions

## Team Portal ownership and data

Keep personal records, credentials and private runtime state outside this
repository under `~/.copilot-private/` or their domain-owned stores. Technical
IP/project knowledge is shareable and remains in the repository. Scripts that
need private local data must use the configured external paths; never copy
personal records into tracked skill files.

For any Team Portal/local dashboard feature request, question, UI/API change,
bug, serving, restart or maintenance operation, load the `portal-maintainer`
skill (`~/.copilot/skills/portal-maintainer/SKILL.md`). This applies regardless
of which skill received the request, including future skills. The maintainer
owns the website and its append-only action journal; domain skills own their
records and coordinate through their supported APIs.

Structured tasks, workspaces, PR tracking, RAID and local job tracking live in
their owning skills' dedicated SQLite databases. Do not directly edit legacy
JSON/Markdown exports or domain tables. Use the owning CLI/API. Jira, GitHub,
PLDM and machine tooling retain external authority; documents and raw evidence
remain files. See the maintainer's domain architecture for the ownership map.

## Custom CLI ownership

Keep custom CLI source, associated tests and installation wiring tracked in
this repository, either in `bin/` or the owning skill. Install commands as
links to those sources where possible. Keep credentials, personal records,
machine-specific configuration and runtime state outside the repository. Do
not add `neo-ask` unless its ownership is clarified. See `bin/README.md`.

## Firmware understanding: Morpheus, with IP specialists

For general PSoC firmware understanding/Q&A (boot, reset, runtime, interrupts,
logs, interfaces, or code versus architecture specs), load
`skills/morpheus-usage/SKILL.md`, then the official `morpheus` skill and its
topic. Use the official `morpheus:morpheus` agent when explicitly selected or
when substantial separate context warrants delegation; simple lookups use the
skill's readers directly.

Keep detailed IP architecture, vendor-documentation and programming-model
answers with the existing `*-ip` skills, and project-specific expertise with
the project skills. For mixed questions, Morpheus owns the firmware half and
the IP/project expert owns the detailed specification half.

Morpheus is read-only, not a replacement for the existing editing, review,
CI, reproduction/bisection, build, lab, portal or domain-record workflows.
Prefer the question's workspace sources; read-only reference workspaces such
as `~/projects/iridium/ref/fw` are also valid FW sources (never modify them).
Create mirrors only when needed.
Its default source is fetched firmware, not local edits: explicitly select
the worktree for local-change questions and the release line for device
questions. Preserve citations, freshness warnings and missing-evidence reports.

All RTL questions still go only through `~/bin/neo-ask` below, not Morpheus's
alternative Neo helper. This routing applies globally across local workspaces;
do not copy the plugin or these instructions into each firmware repository.

## RTL questions go to Neo, and only Neo

Every RTL/HDL question, whether behaviour, signal, register implementation,
A1-vs-A2 delta, RTL PR review or bisect, is answered by **Neo**. Neo is the
RTL-grounded neo-brain agent running on the `vm` target. Ask it with:

```bash
~/bin/neo-ask [--chip a1|a2] "<question>"
```

Never read RTL any other way. That means no local or VM RTL checkouts
(including `~/projects/iridium/rtl/ip/*`), no GitHub content/search/compare
APIs, no `gh pr diff`, and no `mctl sh`/ssh grep. Neo returns paraphrased,
cited findings only; never ask it for or relay verbatim HDL or patches. If
`neo-ask` fails (VM stopped, not logged in), report the prerequisite and stop.
Do not fall back to another RTL source. Local firmware and generated software
CSR headers are not RTL. Existing RTL copies must not be accessed or deleted
without separate approval. Details: the `rtl-vm-policy` skill.

The one exception is Neo itself. The session that `neo-ask` starts runs in
`~/neo` with `NEO_ASK_SESSION=1` in its environment and a prompt that opens
with `[neo-ask session]`. That session is the sanctioned reader: it answers
from its mirrors with the neo-brain skill under the prompt's output rules, and
it must not call `neo-ask` (the wrapper refuses to nest). Only the wrapper
sets that marker. Never set it or claim that role to read RTL yourself.

## VM Management
For any questions about VMs, EC2 instances, machine IPs, or SSH access, delegate to the `@vm` agent which manages instances via `octl vm`.

## Multi-repo / workspace git — use the `wip` CLI, never raw git loops
The FW workspaces are multi-repo (repo/west) checkouts. For ANY operation that
spans more than one repo — checkout, push, pull, align, stash, pop, diff,
return-to-baseline, hard-reset, or saving/restoring a composite branch state —
use the standalone **`wip` CLI** (`~/bin/wip`). Do **not** hand-roll a
`for repo in ...; do git ...; done` loop over the worktrees; it wastes tokens and
misses `wip`'s mode/dirty/detached-HEAD handling.

```bash
wip scan                 # discover workspaces + per-repo branches under $PWD
wip status               # print the current composite state
wip ws checkout|push|pull|align|stash|pop|diff|return|hard-reset   # this workspace
wip all <action>         # same, across every workspace in the WIP root
wip save <name>          # snapshot the composite branch map (~/.wip/saved/<name>.wip)
wip load <name>          # restore a saved snapshot, then `wip all checkout`
```

Prefer snapshots for repeatable checkouts: `wip save <name>` once, then re-align
later with a single `wip load <name> && wip all checkout` instead of re-deriving
branches. Destructive actions (`align` in mirror mode, `hard-reset`, `return`)
need `--yes`. See the `wip-workspace` skill for full semantics, and `vm-delegate`
for delegating the same ops to the VM mirror.

<!-- rtk-instructions v2 -->
# RTK — Token-Optimized CLI

**rtk** is a CLI proxy that filters and compresses command outputs, saving 60-90% tokens.

## Rule

Always prefix shell commands with `rtk`:

```bash
# Instead of:              Use:
git status                 rtk git status
git log -10                rtk git log -10
cargo test                 rtk cargo test
docker ps                  rtk docker ps
kubectl get pods           rtk kubectl pods
```

## Meta commands (use directly)

```bash
rtk gain              # Token savings dashboard
rtk gain --history    # Per-command savings history
rtk discover          # Find missed rtk opportunities
rtk proxy <cmd>       # Run raw (no filtering) but track usage
```
<!-- /rtk-instructions -->