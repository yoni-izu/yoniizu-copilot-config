# desc: GitHub Copilot CLI in ~/.local/bin (official installer; no node needed)
# where: remote
check() { [ -x ~/.local/bin/copilot ] || command -v copilot >/dev/null 2>&1; }
install() {
  curl -fsSL https://gh.io/copilot-install | PREFIX="$HOME/.local" bash
  if ! grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' ~/.bashrc 2>/dev/null; then
    [ ! -s ~/.bashrc ] || [ -z "$(tail -c1 ~/.bashrc)" ] || printf '\n' >> ~/.bashrc
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
  fi
}
todo() {
  # The CLI has written this key as logged_in_users and, later, loggedInUsers.
  grep -q -E '"(loggedInUsers|logged_in_users)"' ~/.copilot/config.json 2>/dev/null ||
    echo "Copilot CLI is not logged in: ssh -t $MCTL_DEST '~/.local/bin/copilot login'"
}
