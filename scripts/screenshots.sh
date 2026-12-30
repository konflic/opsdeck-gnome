#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Store screenshots with made-up data: boots a throw-away headless GNOME Shell
# (private D-Bus, temporary HOME), lets scripts/screenshot-driver feed OpsDeck
# fake data, then crops each tab to the window into docs/screenshots/.
#
#   scripts/screenshots.sh [path/to/opsdeck.zip]

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UUID="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["uuid"])' "$ROOT/extension/metadata.json")"
DRIVER="opsdeck-screenshot-driver@local"
ZIP="${1:-$ROOT/dist/$UUID.shell-extension.zip}"
OUT="$ROOT/docs/screenshots"
[[ -f "$ZIP" ]] || { echo "missing $ZIP (run: make pack)"; exit 2; }

SANDBOX="$(mktemp -d -t opsdeck-shots.XXXXXX)"
trap 'rm -rf "$SANDBOX" 2>/dev/null || true' EXIT
export HOME="$SANDBOX/home" XDG_DATA_HOME="$SANDBOX/data" XDG_CONFIG_HOME="$SANDBOX/config" \
       XDG_CACHE_HOME="$SANDBOX/cache" XDG_RUNTIME_DIR="$SANDBOX/run" XDG_STATE_HOME="$SANDBOX/state"
mkdir -p "$HOME/Desktop" "$XDG_RUNTIME_DIR" "$SANDBOX/raw" "$OUT"
chmod 700 "$XDG_RUNTIME_DIR"

# Keep the sample modules visible on desktops without Docker or Flatpak.
mkdir -p "$HOME/bin"
for tool in docker flatpak; do
    printf '#!/bin/sh\nexit 1\n' > "$HOME/bin/$tool"
    chmod +x "$HOME/bin/$tool"
done
export PATH="$HOME/bin:$PATH"

gnome-extensions install --force "$ZIP"
cp -r "$ROOT/scripts/screenshot-driver" "$XDG_DATA_HOME/gnome-shell/extensions/$DRIVER"

cp "$ROOT/scripts/window-shots.js" "$XDG_DATA_HOME/gnome-shell/extensions/$UUID/ui/main.js"
export OPSDECK_UUID="$UUID" OPSDECK_SHOTS="$SANDBOX/raw" LOG="$SANDBOX/shell.log" DRIVER
dbus-run-session -- bash -euo pipefail -c '
    gsettings --schemadir "$XDG_DATA_HOME/gnome-shell/extensions/$OPSDECK_UUID/schemas" set org.gnome.shell.extensions.opsdeck update-checks false
    gsettings set org.gnome.shell disable-user-extensions false
    gsettings set org.gnome.shell enabled-extensions "[\"$OPSDECK_UUID\", \"$DRIVER\"]"
    gnome-shell --headless --wayland --no-x11 --virtual-monitor 1600x1000 >"$LOG" 2>&1 &
    SHELL_PID=$!
    for _ in $(seq 120); do
        grep -qE "SHOTS (DONE|FAIL)" "$LOG" && break
        kill -0 "$SHELL_PID" 2>/dev/null || break
        sleep 0.5
    done
    kill "$SHELL_PID" 2>/dev/null || true
    wait "$SHELL_PID" 2>/dev/null || true
' >/dev/null 2>&1 || true

grep -q 'SHOTS DONE' "$LOG" || { grep -E 'SHOTS|ERROR|CRITICAL|WARNING.*Gtk' "$LOG" ; echo "FAIL: driver did not finish"; exit 1; }

# Crop screenshots to the GTK window frame reported by Mutter.
IFS=, read -r left top width height < "$SANDBOX/raw/frame" || true
IFS=, read -r sx sy sw sh < "$SANDBOX/raw/stream-frame" || true
IFS=, read -r px py pw ph < "$SANDBOX/raw/indicator" || true
gjs -c "
const {GdkPixbuf} = imports.gi;
const raw = '$SANDBOX/raw', out = '$OUT';
const crop = (name, x = $left, y = $top, w = $width, h = $height) => {
    const src = GdkPixbuf.Pixbuf.new_from_file(\`\${raw}/\${name}.png\`);
    const c = src.new_subpixbuf(x, y, w, h).copy();
    c.savev(\`\${out}/\${name}.png\`, 'png', [], []);
    return c;
};
for (const tab of ['system', 'system-dark', 'ports', 'ssh', 'docker', 'clipboard', 'cpu', 'apt',
    'flatpak', 'images', 'volumes', 'sources', 'run', 'logs', 'autostart', 'editor'])
    crop(tab);
crop('stream', $sx, $sy, $sw, $sh);
crop('panel', $px, $py, $pw, $ph);

"
ls -la "$OUT"
