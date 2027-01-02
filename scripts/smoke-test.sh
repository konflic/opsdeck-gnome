#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Boot a throw-away headless GNOME Shell with OpsDeck installed, let the
# test-only driver extension (scripts/smoke-driver) open the window on every
# tab and cycle disable/enable, then fail on any OpsDeck JS error.
#
# Runs on a private D-Bus session with a temporary HOME, so it never touches
# your real shell or settings.
#
#   scripts/smoke-test.sh [path/to/opsdeck.zip] [screenshot-dir]
#   SMOKE_LOG=/path/to/shell.log scripts/smoke-test.sh   # keep the full log

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UUID="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["uuid"])' "$ROOT/extension/metadata.json")"
DRIVER="opsdeck-smoke-driver@local"
ZIP="${1:-}"
ZIP="${ZIP:-$ROOT/dist/$UUID.shell-extension.zip}"
[[ -f "$ZIP" ]] || { echo "missing $ZIP (run: make pack)"; exit 2; }

SANDBOX="$(mktemp -d -t opsdeck-smoke.XXXXXX)"
LOG="$SANDBOX/shell.log"
trap '[[ -n "${SMOKE_LOG:-}" ]] && cp "$LOG" "$SMOKE_LOG" 2>/dev/null; rm -rf "$SANDBOX" 2>/dev/null || true' EXIT

export HOME="$SANDBOX/home" XDG_DATA_HOME="$SANDBOX/data" XDG_CONFIG_HOME="$SANDBOX/config" \
       XDG_CACHE_HOME="$SANDBOX/cache" XDG_RUNTIME_DIR="$SANDBOX/run" XDG_STATE_HOME="$SANDBOX/state"
mkdir -p "$HOME/Desktop" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

# Same path a real install takes (this also compiles the GSettings schema).
gnome-extensions install --force "$ZIP"
gjs -m "$ROOT/scripts/icons.js" install "$XDG_DATA_HOME"
cp -r "$ROOT/scripts/smoke-driver" "$XDG_DATA_HOME/gnome-shell/extensions/$DRIVER"

cp "$ROOT/scripts/window-smoke.js" "$XDG_DATA_HOME/gnome-shell/extensions/$UUID/ui/main.js"
mkdir "$HOME/bin"
install -m 755 "$ROOT/tests/fixtures/kubectl" "$HOME/bin/kubectl"
mkdir "$HOME/clusters"
printf 'admin\n' > "$HOME/clusters/dev-kubeconfig"
printf 'offline\n' > "$HOME/clusters/old-kubeconfig"
printf 'timeout\n' > "$HOME/clusters/test-kubeconfig"
cat > "$HOME/bin/flatpak" <<'MOCK'
#!/bin/sh
case "$1" in
  list) if [ ! -e "$HOME/purge.log" ]; then
      printf 'org.example.Demo\tx86_64\tstable\tuser\tflathub\tDemo\t1.0\t25 MB\n'
  fi ;;
  info) echo 'org.example.Platform' ;;
  uninstall) echo "$*" > "$HOME/purge.log" ;;
  *) exit 1 ;;
esac
MOCK
chmod +x "$HOME/bin/flatpak"
cat > "$HOME/bin/docker" <<'MOCK'
#!/bin/sh
if [ "$1" = stats ]; then
    echo "$*" >> "$HOME/stats.log"
    [ "$#" = 5 ] && [ "$5" = aaaaaaaaaaaa ] || exit 1
    echo '{"ID":"aaaaaaaaaaaa","CPUPerc":"2%","MemUsage":"12MiB / 1024MiB","MemPerc":"1%"}'
elif [ "$1 $2" = "image ls" ]; then
    echo '{"ID":"sha256:1111111111111111111111111111111111111111111111111111111111111111","Repository":"sample","Tag":"latest","Digest":"<none>"}'
elif [ "$*" = "context show" ]; then
    echo smoke
elif [ "$2" = inspect ]; then
    printf '[{"Kind":"%s","Target":"%s"}]\n' "$1" "$4"
elif [ "$1" != ps ]; then
    echo "$*" >> "$HOME/docker.log"
    if [ "$*" = "system prune --force" ]; then
        echo 'Total reclaimed space: 123MB'
    fi
fi
MOCK
cat > "$HOME/bin/xdg-terminal-exec" <<'MOCK'
#!/bin/sh
[ "$1" = "$HOME/bin/docker" ] || exit 1
shift
echo "terminal $*" >> "$HOME/docker.log"
echo "Launcher output"
MOCK
chmod +x "$HOME/bin/docker" "$HOME/bin/xdg-terminal-exec"
export PATH="$HOME/bin:$PATH"

# A noisy HTTP handler must never write to the window's JSON channel.
mkdir -p "$XDG_DATA_HOME/applications" "$XDG_CONFIG_HOME"
cat > "$HOME/bin/mock-browser" <<'MOCK'
#!/bin/sh
echo "$1" > "$HOME/browser.log"
echo "Opened $1"
MOCK
chmod +x "$HOME/bin/mock-browser"
cat > "$XDG_DATA_HOME/applications/opsdeck-browser.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=OpsDeck test browser
Exec=$HOME/bin/mock-browser %u
MimeType=x-scheme-handler/http;
EOF
printf '[Default Applications]\nx-scheme-handler/http=opsdeck-browser.desktop;\n' > "$XDG_CONFIG_HOME/mimeapps.list"

export DASH_UUID=""
if [[ -n "${OPSDECK_TEST_DASH:-}" ]]; then
    DASH_UUID=dash-to-panel@jderose9.github.com
    cp -r "$OPSDECK_TEST_DASH" "$XDG_DATA_HOME/gnome-shell/extensions/$DASH_UUID"
fi

export OPSDECK_UUID="$UUID" OPSDECK_SHOTS="${2:-}" LOG DRIVER
dbus-run-session -- bash -euo pipefail -c '
    if [[ -z "${PANEL_ONLY:-}" && -z "${PANEL_BOOT:-}" ]]; then
        export GNOME_KEYRING_CONTROL="$XDG_RUNTIME_DIR/keyring"
        printf "%s" "smoke-test" | gnome-keyring-daemon --unlock --components=secrets --control-directory="$GNOME_KEYRING_CONTROL"
    fi
    gsettings --schemadir "$XDG_DATA_HOME/gnome-shell/extensions/$OPSDECK_UUID/schemas" set org.gnome.shell.extensions.opsdeck update-checks false
    gsettings set org.gnome.shell disable-user-extensions false
    if [[ -n "${PANEL_BOOT:-}" ]]; then
        gsettings --schemadir "$XDG_DATA_HOME/gnome-shell/extensions/$OPSDECK_UUID/schemas" set org.gnome.shell.extensions.opsdeck panel-profile "$PANEL_BOOT"
        gsettings --schemadir "$XDG_DATA_HOME/gnome-shell/extensions/$OPSDECK_UUID/schemas" set org.gnome.shell.extensions.opsdeck show-panel-counters false
    fi
    if [[ -n "${PANEL_ONLY:-}" || -n "${PANEL_BOOT:-}" ]]; then
        gsettings set org.gnome.shell disabled-extensions "[\"ubuntu-dock@ubuntu.com\",\"ding@rastersoft.com\",\"tiling-assistant@ubuntu.com\",\"ubuntu-appindicators@ubuntu.com\"]"
    fi
    if [[ -n "$DASH_UUID" ]]; then
        gsettings set org.gnome.shell enabled-extensions "[\"$DASH_UUID\", \"$OPSDECK_UUID\", \"$DRIVER\"]"
    else
        gsettings set org.gnome.shell enabled-extensions "[\"$OPSDECK_UUID\", \"$DRIVER\"]"
    fi
    gnome-shell --headless --wayland --no-x11 --virtual-monitor 1600x1000 --virtual-monitor 1280x900 >"$LOG" 2>&1 &
    SHELL_PID=$!
    for _ in $(seq 300); do
        grep -qE "SMOKE (DONE|FAIL)" "$LOG" && break
        kill -0 "$SHELL_PID" 2>/dev/null || break
        sleep 0.5
    done
    kill "$SHELL_PID" 2>/dev/null || true
    wait "$SHELL_PID" 2>/dev/null || true
' >/dev/null 2>&1 || true

echo "── smoke log ──"
grep -E 'SMOKE|OpsDeck|opsdeck' "$LOG" | grep -vE 'Activating service|Successfully activated' || true

# GJS prints the error text and its stack (with the file path) on separate
# lines, so judge each error line together with the stack frames under it.
ERRORS="$(awk '
    { line[NR] = $0 }
    END {
        for (i = 1; i <= NR; i++) {
            if (line[i] !~ /JS ERROR|JS WARNING|TypeError|ReferenceError|already disposed|was not found when attempting|CRITICAL/)
                continue
            # The error line plus the stack frames ("fn@file.js:12:3") under it.
            block = line[i]
            for (j = i + 1; j <= NR && line[j] ~ /@.*\.js:[0-9]+|^== Stack trace|^#[0-9]+ .*\.js:[0-9]+/; j++)
                block = block "\n" line[j]
            if (tolower(block) ~ /opsdeck/)
                print block "\n---"
        }
    }
' "$LOG")"
if ! grep -q 'SMOKE DONE' "$LOG"; then
    echo "FAIL: driver did not finish"
    exit 1
fi
if [[ -n "$ERRORS" ]]; then
    echo "FAIL: OpsDeck errors in shell log:"
    echo "$ERRORS"
    exit 1
fi
echo "PASS"
