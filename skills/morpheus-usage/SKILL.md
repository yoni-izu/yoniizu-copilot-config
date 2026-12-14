---
name: morpheus-usage
description: "Global integration for Morpheus firmware understanding/Q&A across local workspaces. Use for boot, reset, runtime, interrupts, logs, firmware interfaces and code-versus-spec questions; preserve detailed IP/project experts, action owners and Neo-only RTL access."
---

# Morpheus across workspaces

Use the official `morpheus` skill and its topic for general firmware questions.
This skill only supplies local integration rules; it does not replace the
upstream method, copy its topic knowledge or define another Morpheus agent.

## Routing

| Request | Owner |
| --- | --- |
| General firmware behavior, flows, logs, interfaces, implementation versus intended design | Official `morpheus` skill/agent |
| Detailed IP architecture, vendor manuals, programming model | Existing `*-ip` specialist |
| Project-specific architecture or A1/A2 context | Existing project specialist |
| Mixed firmware/IP question | Morpheus for firmware; specialist for detailed IP/spec evidence |
| Code changes, reviews, red CI, reproduction or bisect | Existing FW editing, review, CI or bug-triage workflow |
| Build/test, lab, deployment, portal, records, workspace or PR operations | Existing domain workflow |
| RTL/HDL behavior or implementation | [Neo-only policy](../rtl-vm-policy/SKILL.md), through `~/bin/neo-ask` only |

Do not route action requests to Morpheus. A log explanation is Q&A; reproducing
or bisecting the failure is bug triage. Do not run Morpheus's `neo_ask.py` or
configure its separate Neo transport. Keep firmware assumptions, spec intent
and Neo-confirmed RTL behavior distinct.

## Installation and discovery

The official plugin is installed once in this user's Copilot home:

```bash
rtk proxy copilot plugin install morpheus@ai-toolkit
rtk proxy copilot plugin list
```

The `ai-toolkit` marketplace must be registered and `gh` authenticated for
`Elmnt-Internal`. Report missing prerequisites; never put credentials here.
Copilot manages plugin files and registration. Do not hand-edit installed
plugins or client lockfiles.

In VS Code, select the `morpheus` agent when available, or ask a firmware
question so the official skill can load. After installation, start a new
session or reload the window if discovery has not updated; verify the agent
picker rather than assuming the current session's catalog has changed.

In the CLI, from the question's firmware workspace:

```bash
rtk proxy copilot --agent morpheus:morpheus -p "What happens to the PCIe link on a warm reset?"
```

Non-interactive `-p` cannot request permission. If reader execution or access
to the plugin directory is denied, use an interactive
`rtk proxy copilot --agent morpheus:morpheus` session to approve the required
reads, or provide scoped command/path grants for that invocation. Do not
enable unrestricted tools or paths globally to make Q&A work.

Use the skill's readers directly for simple lookups. Do not launch a separate
Copilot process for every question; select/delegate the official agent only
when requested or substantial separate context warrants it.

## Sources and evidence

Load the official `morpheus` skill, then the topic it selects, before searching.
Follow the installed [method](../../installed-plugins/ai-toolkit/morpheus/skills/morpheus/SKILL.md)
and [source contract](../../installed-plugins/ai-toolkit/morpheus/skills/morpheus/references/source.md).
Inspect reader help if an installed version differs from these examples.

Run readers by their full installed path **from the question's workspace**:

```bash
rtk proxy python3 ~/.copilot/installed-plugins/ai-toolkit/morpheus/skills/morpheus/scripts/fw_source.py ground
rtk proxy python3 ~/.copilot/installed-plugins/ai-toolkit/morpheus/skills/morpheus/scripts/fw_source.py ground --ref work --target code
```

- Reuse grounding already supplied by the plugin hook; do not run it twice.
- Workspace discovery uses parent `.repo/metadata.json`. Do not change directory
  into the plugin, pin a workspace slot, or set a permanent workspace override.
- **Read-only reference workspaces** are valid Morpheus FW sources, e.g. Iridium
  mainline at `~/projects/iridium/ref/fw` (the root holding `.repo/`, not
  `ref/`). Use one when outside a workspace, or when the current workspace is
  on an unrelated branch and the question is about mainline. Find others via
  [workspace-manager](../workspace-manager/SKILL.md) (`read-only` slots) or
  [task-manager](../task-manager/SKILL.md). Either run readers from inside it or
  set `MORPHEUS_WORKSPACE=<path>` for that invocation only. Read only: do not
  occupy, assign, sync, refresh, check out or write into it; say in the answer
  which reference workspace was read.
- Default reads use fetched firmware refs, not the checked-out branch.
  For an explicit question about local changes, use `--ref work` on applicable
  readers and identify the answer as worktree evidence.
- For a device/release question, resolve the reported version with `version`,
  select its `--line`, and include that line in subsequent reads and grounding.
  Never silently substitute today's firmware for an unavailable release.
- Mirrors are on demand, not initialized for every workspace. Only when needed:
  `rtk proxy python3 ~/.copilot/installed-plugins/ai-toolkit/morpheus/skills/morpheus/scripts/fw_source.py --source mirrors refresh`.
  Spec readers fetch missing sets when needed. Refreshes write caches or
  dedicated refs; do not refresh a read-only reference checkout.
- Runtime state belongs in the plugin's external domain store (normally
  `~/.morpheus`), not this repository. Keep credentials in their existing
  private stores. Do not duplicate firmware/spec mirrors in tracked skills.
- Every claim needs opened code/spec evidence and named commits. Retain
  freshness warnings, unmet targets and what was not read. Separate code from
  spec intent; notes/errata take precedence over the spec text they annotate.
- Read existing published build configuration only when relevant. Without it,
  label configuration-source evidence as not a built-image confirmation.
  Do not build or run firmware tests locally or on a VM for Q&A.
- Missing installation, authentication, workspace, ref or spec access is an
  explicit prerequisite/error. Do not answer from memory or silently switch
  sources. Do not operate hardware.

## Routing checks

- "Explain streaming boot" -> Morpheus and its streaming-boot topic.
- "Explain DWC PCIe PHY lane margining" -> `pcie-ep-ip`.
- "What does my uncommitted reset change do?" -> Morpheus readers with `--ref work`,
  not the default fetched ref; an actual review remains the reviewer's.
- "Does the firmware on this device do X?" -> resolve and read its release line.
- "Fix this driver / review this PR / diagnose this red CI run" -> action owner.
- "Which RTL signal implements this reset?" -> `~/bin/neo-ask`, not a local RTL read.
