#!/bin/bash
# Runs Skills Hub in the background now and every time you log in (macOS launchd).
# Undo with ./uninstall-autostart.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
LABEL="local.skills-hub"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
NODE="$(command -v node || true)"
PORT="${SKILLS_HUB_PORT:-4177}"

if [ -z "$NODE" ]; then
  echo "Node.js isn't installed. Install it (brew install node) and run this again." >&2
  exit 1
fi

xml_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }
HERE_X="$(xml_escape "$HERE")"
NODE_X="$(xml_escape "$NODE")"
PATH_X="$(xml_escape "$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")"

mkdir -p "$HOME/Library/LaunchAgents" "$HERE/data"
if [ ! -d "$HERE/node_modules/@anthropic-ai/sdk" ] && command -v npm >/dev/null 2>&1; then
  (cd "$HERE" && npm install --no-audit --no-fund --silent) || echo "Couldn't install the optional AI packages; Skills Hub will run without AI." >&2
fi
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_X</string>
    <string>$HERE_X/server.mjs</string>
    <string>--port</string>
    <string>$PORT</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE_X</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$PATH_X</string>
  </dict>
  <key>StandardOutPath</key><string>$HERE_X/data/server.log</string>
  <key>StandardErrorPath</key><string>$HERE_X/data/server.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
# Wait for a running copy to save its state and exit before starting the new one.
for _ in $(seq 1 20); do
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done
launchctl bootstrap "gui/$(id -u)" "$PLIST"

for _ in $(seq 1 20); do
  curl -fsS -o /dev/null "http://localhost:$PORT/api/status" 2>/dev/null && break
  sleep 0.5
done

if curl -fsS -o /dev/null "http://localhost:$PORT/api/status" 2>/dev/null; then
  echo "Skills Hub is running at http://localhost:$PORT and will start each time you log in."
else
  echo "Skills Hub didn't start. Check $HERE/data/server.log" >&2
  exit 1
fi
