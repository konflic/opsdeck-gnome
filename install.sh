#!/bin/sh
# SPDX-License-Identifier: MIT
# Install from an extracted source archive using the tools shipped with Ubuntu Desktop.
set -eu
cd "$(dirname "$0")"
for tool in gjs gnome-extensions glib-compile-schemas; do
    if ! command -v "$tool" >/dev/null; then
        echo "OpsDeck requires $tool. Check your GNOME desktop installation." >&2
        exit 1
    fi
done
bundle=$(mktemp -d)
trap 'rm -rf "$bundle"' EXIT
sh scripts/pack.sh "$bundle"
gnome-extensions install --force "$bundle"/*.shell-extension.zip
gjs -m scripts/icons.js install "${XDG_DATA_HOME:-$HOME/.local/share}"
echo "OpsDeck installed. Log out and back in, then run gnome-extensions enable opsdeck@nasif-naseef.github.io"
