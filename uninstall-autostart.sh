#!/bin/bash
# Stops Skills Hub and removes it from login items. Your installed plugins are untouched.
set -euo pipefail
LABEL="local.skills-hub"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Skills Hub stopped and removed from login. Run ./install-autostart.sh to bring it back."
