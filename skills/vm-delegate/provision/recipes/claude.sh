# desc: Claude Code CLI in ~/.local/bin (official native installer; no node needed) + ai-run detached launcher
# where: remote
# needs: tmux
check() {
  { [ -x ~/.local/bin/claude ] || command -v claude >/dev/null 2>&1; } &&
    { [ -x ~/bin/ai-run ] || command -v ai-run >/dev/null 2>&1; }
}
install() {
  if ! { [ -x ~/.local/bin/claude ] || command -v claude >/dev/null 2>&1; }; then
    curl -fsSL https://claude.ai/install.sh | bash -s -- stable
  fi
  if ! grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' ~/.bashrc 2>/dev/null; then
    [ ! -s ~/.bashrc ] || [ -z "$(tail -c1 ~/.bashrc)" ] || printf '\n' >> ~/.bashrc
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
  fi
  # ai-run ships with the dotfiles repo's local CLIs; link it when the repo is present.
  if [ -x ~/.copilot/bin/ai-run ] && ! { [ -x ~/bin/ai-run ] || command -v ai-run >/dev/null 2>&1; }; then
    mkdir -p ~/bin && ln -s ~/.copilot/bin/ai-run ~/bin/ai-run
  fi
}
todo() {
  # Ignore a hosting agent session's proxy token: a detached run will not have it.
  if ! env -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL ~/.local/bin/claude auth status 2>/dev/null |
       grep -q '"loggedIn": *true'; then
    echo "Claude Code CLI is not logged in: ssh -t $MCTL_DEST '~/.local/bin/claude auth login'"
  fi
  grep -q '"hasCompletedOnboarding": *true' ~/.claude.json 2>/dev/null ||
    echo "Claude Code TUI onboarding not done (needed only for 'ai-run start -i'): ssh -t $MCTL_DEST '~/.local/bin/claude' once, finish the wizard, /exit"
  { [ -x ~/bin/ai-run ] || command -v ai-run >/dev/null 2>&1; } ||
    echo "ai-run launcher missing: clone the dotfiles repo to ~/.copilot and run ~/.copilot/bin/install.sh"
}
