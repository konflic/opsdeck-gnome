#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
mkdir -p "$1"
gnome-extensions pack extension --force --out-dir "$1" \
    --extra-source=lib --extra-source=sources --extra-source=ui --extra-source=icons
