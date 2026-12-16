# desc: Neo (neo-brain) for neo-ask: ~/neo + ~/ai-toolkit marketplaces, plugins, ~/.neo/config
# where: remote
# needs: git creds copilot
NEO_REPO=git@github.com:Elmnt-Internal/ip.infra.vlsi.arch.neo.git
TOOLKIT_REPO=git@github.com:Elmnt-Internal/module.infra.ai_group.toolkit.git
PLUGINS="neo-brain@neo neo-poc@neo neo-ingest@neo hwarch-specs@ai-toolkit"
MIRRORS=$HOME/projects/iridium/rtl/mirrors
CP=$HOME/.local/bin/copilot
# neo-ask and mctl run `bash -l -s`: a login shell that is not interactive. It
# reads the file below, and the stock ~/.bashrc returns early for it, so the
# exports are only seen when they are in the login file.
_login_rc() {
  local f
  for f in ~/.bash_profile ~/.bash_login; do
    if [ -f "$f" ]; then echo "$f"; return; fi
  done
  echo ~/.profile
}
# Append <line> to <file> once, on a line of its own: the file may not end in
# a newline, and a glued line breaks both the old and the new statement.
_add_line() {
  grep -qxF "$2" "$1" 2>/dev/null && return 0
  [ ! -s "$1" ] || [ -z "$(tail -c1 "$1")" ] || printf '\n' >> "$1"
  printf '%s\n' "$2" >> "$1"
}
check() {
  [ -d ~/neo/.git ] && [ -d ~/ai-toolkit/.git ] && grep -q '^NEO_MIRRORS=' ~/.neo/config 2>/dev/null || return 1
  local rc v; rc=$(_login_rc)
  for v in NEO_MIRRORS NEO_A2_MIRRORS; do grep -q "^export $v=" "$rc" 2>/dev/null || return 1; done
  local have; have=$("$CP" plugin list 2>/dev/null) || return 1
  for p in $PLUGINS; do grep -q "${p%@*}" <<<"$have" || return 1; done
}
_clone() { if [ -d "$2/.git" ]; then git -C "$2" pull --ff-only -q; else git clone -q "$1" "$2"; fi; }
install() {
  export GIT_TERMINAL_PROMPT=0
  _clone "$NEO_REPO" ~/neo
  _clone "$TOOLKIT_REPO" ~/ai-toolkit
  "$CP" plugin marketplace list 2>/dev/null | grep -qw neo || "$CP" plugin marketplace add ~/neo
  "$CP" plugin marketplace list 2>/dev/null | grep -q 'ai-toolkit' || "$CP" plugin marketplace add ~/ai-toolkit
  for p in $PLUGINS; do "$CP" plugin install "$p"; done
  mkdir -p ~/.neo
  for kv in "NEO_MIRRORS=$MIRRORS/a1" "NEO_A2_MIRRORS=$MIRRORS/a2"; do
    sed -i "/^${kv%%=*}=/d" ~/.neo/config 2>/dev/null || true; echo "$kv" >> ~/.neo/config
    _add_line "$(_login_rc)" "export $kv"
    _add_line ~/.bashrc "export $kv"
  done
}
