#!/usr/bin/env bash
# cutover-push.sh — WSL side of the Team Portal cut-over to the personal VM.
#
# Run this ON WSL (the machine that hosts the portal today). It:
#   1. refuses to run if portal actions are still running (FORCE=1 overrides)
#   2. journals the cut-over as `started` in the local maintenance journal
#   3. stops and disables the local portal service and maintenance timer
#   4. checkpoints every SQLite store (WAL -> main file) and records hashes
#   5. rsyncs the stores and private state to the VM, keeping any VM file it
#      would overwrite under ~/.cutover-backup/<timestamp>/ on the VM
#   6. verifies hashes and SQLite integrity on the VM
#   7. commits and pushes the local config repo over HTTPS (snapshot commit)
#   8. leaves a MOVED-TO-VM marker locally
# It never deletes local data. Safe to re-run until the portal is started on
# the VM; after that it refuses, because a re-sync would replace the VM's live
# stores with this machine's frozen copies.
#
#   bash cutover-push.sh                 # DEST defaults to `mctl -t vm dest`
#   DEST=yoni.izutskiver@172.31.52.94 bash cutover-push.sh
#   FORCE=1 bash cutover-push.sh         # ignore running portal actions
set -euo pipefail

TS=$(date +%Y%m%d_%H%M%S)
LOG=$HOME/.copilot-private/team-portal/state/cutover-push-$TS.log
mkdir -p "$(dirname "$LOG")"
exec > >(tee -a "$LOG") 2>&1
say() { printf '\n== %s\n' "$*"; }
die() { echo "cutover-push: $*" >&2; exit 1; }

say "preconditions"
grep -qi microsoft /proc/version 2>/dev/null || die "this must run on WSL (kernel is not a Microsoft/WSL kernel)"
command -v rsync >/dev/null || die "rsync is missing locally (sudo apt-get install rsync)"
[ -d "$HOME/tasks" ] || die "$HOME/tasks does not exist here; is this the portal host?"
DEST=${DEST:-$(timeout 90 mctl -t vm dest)} || die "cannot resolve the VM (mctl -t vm dest)"
echo "destination: $DEST"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 "$DEST")
"${SSH[@]}" 'command -v rsync >/dev/null && echo "remote rsync ok: $(hostname)"' || die "VM unreachable over ssh or rsync missing there"
if "${SSH[@]}" 'systemctl --user is-active --quiet task-dashboard.service 2>/dev/null || curl -s -m 3 http://127.0.0.1:8787/health >/dev/null 2>&1'; then
  die "the portal is already running on the VM; a re-sync would overwrite its live stores (stop it there first if that is really intended)"
fi
REMOTE_HOME=$("${SSH[@]}" 'printf %s "$HOME"')
echo "remote home: $REMOTE_HOME"
BK="$REMOTE_HOME/.cutover-backup/$TS"
"${SSH[@]}" "mkdir -p '$BK'"

say "portal actions"
if curl -s -m 5 http://127.0.0.1:8787/health >/dev/null 2>&1; then
  actions=$(curl -s -m 10 http://127.0.0.1:8787/api/actions || true)
  running=$(printf '%s' "$actions" | python3 -c '
import json,sys
try: d=json.load(sys.stdin)
except Exception: print(0); sys.exit()
# Only the actions themselves: their result payloads carry unrelated status and
# state fields (a pull request that is "pending", a machine that is "running").
acts=d.get("actions",[]) if isinstance(d,dict) else []
print(sum(1 for a in acts if isinstance(a,dict)
          and str(a.get("status") or "").lower() in ("running","queued","pending","approval_required")))')
  echo "queued/running portal actions: $running"
  if [ "${running:-0}" != 0 ] && [ "${FORCE:-0}" != 1 ]; then
    die "portal actions are queued or running; wait for them or re-run with FORCE=1"
  fi
else
  echo "portal not answering on 8787 (already stopped?)"
fi

say "journal: started"
STARTED_ID=$(python3 "$HOME/.copilot/team-portal/maintenance.py" record --status started \
  --component portal \
  --summary "Cut-over: move the portal, its state and the owner stores from WSL to the personal VM (i-070931bc12a6f30df)" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])') \
  || die "could not record the journal started event; nothing was stopped"
echo "journal started event: $STARTED_ID"

say "stop and disable the local portal"
systemctl --user disable --now portal-maintenance.timer 2>&1 || true
systemctl --user disable --now task-dashboard.service 2>&1 || true
sleep 2
if curl -s -m 3 http://127.0.0.1:8787/health >/dev/null 2>&1; then die "something still answers on 8787; stop it before continuing"; fi
systemctl --user is-active task-dashboard.service portal-maintenance.timer 2>&1 || true

say "checkpoint SQLite stores and hash them"
# Every database in the trees synced below under the same relative path, not
# only the live stores: rsync skips *.db-wal, so a database with pages still in
# its WAL would arrive incomplete. (~/.mctl lands under another name; it holds
# no database.)
cd "$HOME"
mapfile -t DBS < <(find tasks .jobs .pilot .wip .copilot-private -type f -name '*.db' 2>/dev/null | sort)
LOCAL_SUMS=$(python3 - "${DBS[@]}" <<'PY'
import hashlib, sqlite3, sys
bad = 0
for p in sys.argv[1:]:
    with open(p, "rb") as f:
        if f.read(16) != b"SQLite format 3\x00":
            continue
    c = sqlite3.connect(p)
    try:
        busy = c.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]
        ok = "checkpoint-busy" if busy else c.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        c.close()
    bad += ok != "ok"
    h = hashlib.sha256(open(p, "rb").read()).hexdigest()[:16]
    print(f"{p}: integrity={ok} sha256={h}")
sys.exit(1 if bad else 0)
PY
) || { echo "$LOCAL_SUMS"; die "a local database is damaged or still in use; the portal is stopped and nothing was copied"; }
echo "$LOCAL_SUMS"

say "rsync stores and private state to the VM"
RS=(rsync -aH --info=stats1,flist0 --backup --exclude='*.db-wal' --exclude='*.db-shm' --exclude='.dashboard.pid' --exclude='__pycache__')
sync_dir() { # sync_dir <local dir> <remote relative dir>
  local src=$1 dst=$2
  [ -d "$src" ] || { echo "skip (absent): $src"; return 0; }
  echo "-- $src -> $DEST:~/$dst"
  "${SSH[@]}" "mkdir -p ~/'$dst'"   # rsync creates only the last path component
  "${RS[@]}" --backup-dir="$BK/$(echo "$dst" | tr '/' '_')" "$src/" "$DEST:$dst/"
}
sync_dir "$HOME/tasks"            "tasks"
sync_dir "$HOME/.jobs"            ".jobs"
sync_dir "$HOME/.pilot"           ".pilot"
sync_dir "$HOME/.wip"             ".wip"
sync_dir "$HOME/.copilot-private" ".copilot-private"
sync_dir "$HOME/.mctl"            ".mctl-wsl"      # merged on the VM by hand; its own ~/.mctl stays
if [ -d "$HOME/.config/systemd/user/portal-maintenance.timer.d" ]; then
  sync_dir "$HOME/.config/systemd/user/portal-maintenance.timer.d" ".config/systemd/user/portal-maintenance.timer.d"
fi

say "verify on the VM"
REMOTE_SUMS=$("${SSH[@]}" python3 - "${DBS[@]}" <<'PY'
import hashlib, os, sqlite3, sys
os.chdir(os.path.expanduser("~"))
for p in sys.argv[1:]:
    if not os.path.exists(p):
        print(f"{p}: MISSING"); continue
    with open(p, "rb") as f:
        if f.read(16) != b"SQLite format 3\x00":
            continue
    c = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    ok = c.execute("PRAGMA integrity_check").fetchone()[0]; c.close()
    h = hashlib.sha256(open(p, "rb").read()).hexdigest()[:16]
    print(f"{p}: integrity={ok} sha256={h}")
PY
)
echo "$REMOTE_SUMS"
if [ "$LOCAL_SUMS" = "$REMOTE_SUMS" ]; then
  echo "all $(printf '%s\n' "$LOCAL_SUMS" | grep -c .) databases on the VM match the local ones"
else
  diff <(printf '%s\n' "$LOCAL_SUMS") <(printf '%s\n' "$REMOTE_SUMS") || true
  die "the VM copy differs from the local stores; do not start the portal on the VM"
fi

say "config repo snapshot commit + push over HTTPS"
cd "$HOME/.copilot"
URL=https://github.com/yoni-izu/yoniizu-copilot-config.git
G=(git -c credential.helper= -c 'credential.helper=!gh auth git-credential')
if [ -n "$(git status --porcelain)" ]; then
  git add -A
  git -c user.useConfigOnly=false commit -q -m "cut-over snapshot: WSL working tree before moving the portal to the VM

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>" || true
fi
timeout 120 "${G[@]}" pull --rebase --autostash "$URL" main || echo "WARN: pull --rebase failed; resolve by hand, then push"
timeout 120 "${G[@]}" push "$URL" HEAD:main && git update-ref refs/remotes/origin/main HEAD || echo "WARN: push failed; the VM will not see the latest WSL config until it is pushed"
git log -1 --format='local HEAD now %h %s'

say "local marker"
cat > "$HOME/.copilot-private/team-portal/state/MOVED-TO-VM.txt" <<EOF
The Team Portal moved to the personal VM on $(date -Is).
VM: $DEST (instance i-070931bc12a6f30df, mctl target vm)
Local units task-dashboard.service and portal-maintenance.timer are disabled here on purpose.
View it through an SSH port forward: ssh -L 8787:127.0.0.1:8787 $DEST  ->  http://localhost:8787
Journal started event: $STARTED_ID   push log: $LOG
EOF
cat "$HOME/.copilot-private/team-portal/state/MOVED-TO-VM.txt"

say "done on WSL"
echo "Now, on the VM, the coordinator runs the finish step (merge ~/.mctl-wsl, install units, start the portal, verify, journal completed)."
echo "Journal started event id for the VM side: $STARTED_ID"
