# PR upstream and VS Code review detection

**Pitfall:** a script/skill can check out the exact PR branch and commit without setting its
upstream. Without a saved PR association, the GitHub Pull Requests extension uses branch
tracking information to discover the PR; the review view can therefore be missing even
though the GitHub icon is visible. Rechecking out through the extension is not required.

1. **Resolve identity from live PR metadata**, not a branch-name guess. Use
   `gh pr view <N> --repo <base-owner>/<base-repo> --json headRefName,headRefOid,headRepository,headRepositoryOwner,baseRefName,state`
   (or REST `head.repo` / `head.ref` when clone URLs are needed). Match configured remote
   fetch URLs to the PR's **head repository**, normalizing SSH/HTTPS forms. The intended
   upstream is `<head-remote>/<headRefName>`: the author's source branch, **not** the PR
   base branch, `main`, or the workspace revision. Explain the selected remote/ref and why.
2. **Handle same-repo and fork PRs deliberately.** `origin/<headRefName>` is correct only
   when `origin` points to that head repository. For a fork PR, use a verified remote for
   the author's fork; if none exists, explain and obtain approval before adding one from
   the PR's clone URL. A same-named branch on the base repository is not equivalent.
   If multiple remotes match, prefer an already-correct tracking remote; otherwise resolve
   the choice explicitly. Do not silently replace a conflicting existing upstream.
3. **Verify the actual remote branch and local ref.** Confirm
   `refs/heads/<headRefName>` exists on the selected head remote, then fetch explicitly:
   `git -C <path> fetch <head-remote> refs/heads/<headRefName>:refs/remotes/<head-remote>/<headRefName>`.
   Compare the fetched tip and local HEAD with `headRefOid`; report stale/diverged
   checkouts rather than pulling, resetting, or moving HEAD merely to repair detection.
   In a dedicated review workspace, first align to the latest verified PR head
   (review workspaces are disposable, see "Aligning a workspace by hand" in
   SKILL.md), then verify tracking and detection.
   Fetching `pull/<N>/head` into a local branch alone does **not** create proper upstream
   tracking. If the head branch/repository was deleted, renamed, or is inaccessible,
   re-read metadata and report the limitation; do not invent a tracking ref or set the
   upstream to the base branch. PR-ref fallback can supply review content, but automatic
   recognition remains unverified; use the extension's explicit PR workflow if needed.
4. **Set and verify tracking**, once the mapping is established:
   `git -C <path> branch --set-upstream-to=<head-remote>/<headRefName> <local-branch>`.
   Verify with `git -C <path> rev-parse --abbrev-ref --symbolic-full-name '<local-branch>@{upstream}'`
   and inspect `branch.<local-branch>.remote` / `.merge`. This changes the default target
   of future plain pull/push commands: explain that effect and respect approval gates.
   Do not hand-write the extension's private PR-association metadata as a shortcut.
5. **Verify detection separately from checkout.** In the affected VS Code window, check
   the GitHub Pull Request output log for association with the intended PR; refresh Git
   state or reload that window if necessary. Do not claim recognition or visible UI
   success based only on Git configuration. Ordinary external checkouts need not
   auto-focus the review layout; use **Go to Review** once recognition succeeds.
   If the window/logs cannot be checked, explicitly report recognition as unverified.

Apply this to PR repos only, and revalidate after snapshot restoration: a composite branch
snapshot is not proof of valid tracking metadata. Keep all other repos on the workspace
revision and continue to use `wip` for multi-repo operations, never raw Git shell loops.
