#!/bin/bash
# Starts Skills Hub (if it isn't running yet) and opens it in your browser. macOS and Linux.
#
#   ./start.sh               start in the background and open the page
#   ./start.sh --foreground  run in this terminal (Ctrl-C to stop)
#   ./start.sh --stop        stop a copy that start.sh started
#
# To start it automatically at login on macOS, use ./install-autostart.sh instead.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PORT="${SKILLS_HUB_PORT:-4177}"
URL="http://localhost:$PORT"
PID_FILE="$HERE/data/server.pid"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

running() { curl -fsS -o /dev/null --max-time 2 "$URL/api/status" 2>/dev/null; }

open_page() {
  if command -v open >/dev/null 2>&1; then open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 &
  else echo "Open $URL in your browser."
  fi
}

if [ "${1:-}" = "--stop" ]; then
  if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    kill "$(cat "$PID_FILE")" && rm -f "$PID_FILE"
    echo "Skills Hub stopped."
  elif launchctl print "gui/$(id -u)/local.skills-hub" >/dev/null 2>&1; then
    echo "Skills Hub is running as a login item. Stop it with ./uninstall-autostart.sh"
  else
    echo "Skills Hub isn't running from start.sh."
  fi
  exit 0
fi

if running; then
  echo "Skills Hub is already running at $URL"
  open_page
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Skills Hub needs Node.js 18 or newer. Install it from https://nodejs.org (macOS: brew install node), then run this again." >&2
  exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  echo "Skills Hub needs Node.js 18 or newer; this computer has $(node -v)." >&2
  exit 1
fi
if ! command -v claude >/dev/null 2>&1; then
  echo "Warning: the claude command wasn't found, so installs won't work. Install Claude Code first." >&2
fi

mkdir -p "$HERE/data"

# Optional: the Anthropic SDKs that power "Write it with AI". Everything else works without them.
if [ ! -d "$HERE/node_modules/@anthropic-ai/sdk" ] && command -v npm >/dev/null 2>&1; then
  echo "Installing the optional AI packages (one time)..."
  (cd "$HERE" && npm install --no-audit --no-fund --silent) || echo "Couldn't install them; Skills Hub will run without AI." >&2
fi

if [ "${1:-}" = "--foreground" ] || [ "${1:-}" = "-f" ]; then
  echo "Skills Hub is starting at $URL (Ctrl-C to stop)"
  exec node "$HERE/server.mjs" --port "$PORT"
fi

nohup node "$HERE/server.mjs" --port "$PORT" >> "$HERE/data/server.log" 2>&1 &
echo $! > "$PID_FILE"

for _ in $(seq 1 30); do
  running && break
  sleep 0.5
done

if running; then
  echo "Skills Hub is running at $URL"
  echo "Logs: $HERE/data/server.log   Stop: ./start.sh --stop"
  open_page
else
  echo "Skills Hub didn't start. The end of the log says why:" >&2
  tail -n 15 "$HERE/data/server.log" >&2
  exit 1
fi
