# OpsDeck

A top-bar menu for your dev machine on GNOME Shell 46 and 50.

This edition adds text clipboard history and GNOME 46 compatibility to [OpsDeck 1.1.0 by Nasif Naseef](https://github.com/nasif-naseef/opsdeck).

![OpsDeck: System, Ports and Docker tabs](docs/screenshots/overview.png)

- **System**: this machine's CPU (with history and a per-core strip), memory and swap, temperature, GPUs, network rates, disks, battery and top processes. It covers what Termix's Host Metrics plugin shows, read locally from `/proc` and `/sys`. Disks, GPU, battery and processes are only read while the tab is open. A sleeping NVIDIA dGPU is never woken by polling. The top bar can show CPU %, memory % or CPU temperature.
- **Ports**: listening TCP sockets (UDP is optional) with process and PID. Actions: kill (TERM, then KILL), copy, and open in the browser.
- **SSH**: incoming logins (`who`) and outgoing `ssh` clients (`ss` plus `/proc`). You can end your own sessions. A **Tunnels** section lists the port forwards your ssh clients hold open (`-L`, `-R`, `-D` and `-o …Forward`), with open-in-browser and copy.
- **Docker**: containers via the CLI, with compose project and published ports. Running containers show CPU and memory, sampled only while the Docker tab is open. Actions: start, stop, restart, a shell in your terminal, and follow the logs.
- **Clipboard** keeps a searchable, in-memory history of copied text. The module is optional and has no external dependencies.

In the Ports tab, ports published by Docker show the container that owns them, and ports held by an `ssh` client are tagged as tunnels.

Destructive actions need a second click to confirm. Kill is only offered for your own processes, and never for desktop-session processes (gnome-shell, Xwayland, pipewire, …). Each module has its own switch and optional top-bar counter. Clipboard listens for changes. The other modules use adjustable refresh intervals.

The extension reads local system information and uses your active Docker context. A remote Docker context connects to its configured host. The extension includes no account integrations or HTTP client.

## Clipboard

Enable **Settings → Modules → Clipboard** and optionally **Open with Ctrl+F9**. The module starts with an empty history. It stores up to 15 recent entries by default, configurable from 1 to 100. Pin up to 20 more with the star button.

![Clipboard search, pinned items and recent copies](docs/screenshots/clipboard.png)

- Type to search, then press Enter for the first match or click an item to copy it. Paste with your usual shortcut.
- **Pause** stops recording new copies. You can still reuse earlier entries. **Resume** ignores text copied during the pause.
- Remove individual entries or use **Clear all** to forget history including pins. This leaves the current system clipboard alone.
- History and pins are never saved to disk by OpsDeck. Disabling the module or extension clears them. This can also happen when GNOME locks the screen.
- OpsDeck accepts plain UTF-8 text up to 64 KiB. It skips file copies and recognized sensitive clipboard formats. Some apps copy passwords as ordinary text. Pause capture before copying secrets.

## Install

```sh
make install        # pack and install into ~/.local/share/gnome-shell/extensions
# Wayland: log out and back in, then
gnome-extensions enable opsdeck@nasif-naseef.github.io
```

## Develop

```sh
npm install # once: ESLint (dev only, never shipped)
make lint   # ESLint with the gjs.guide rules
make test   # parser unit tests (gjs) and schema validation
make screenshots  # store screenshots with made-up data → docs/screenshots/
make smoke  # headless sandboxed gnome-shell: open every tab, cycle enable/disable 3x, fail on JS errors
make log    # follow OpsDeck messages in the journal
```

The smoke test runs on a private D-Bus session with a temporary HOME. It never touches your real shell, settings or credentials.

## Layout

```
extension/
  extension.js      lifecycle; one Scope cancels all I/O and timers on disable
  lib/              scope, subprocess, hub (polling and state), parsers
  sources/          ports, ssh, docker, system, clipboard
  ui/               indicator, deck (dropdown), views/*
  prefs.js          Adwaita preferences
tests/              gjs unit tests and fixtures
scripts/            smoke-test.sh and a test-only driver extension
```
