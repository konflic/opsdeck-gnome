# OpsDeck

A top-bar menu for your dev machine on GNOME Shell 46 and 50.

This edition adds a resizable menu, process browser, status area controls, clipboard history and GNOME 46 compatibility to [OpsDeck 1.1.0 by Nasif Naseef](https://github.com/nasif-naseef/opsdeck).

![OpsDeck: System, Ports and Docker tabs](docs/screenshots/overview.png)

- **System** shows processor history, per-core usage, memory, swap, temperature, GPUs, network rates, disks and battery. The panel can show CPU usage, memory usage or CPU temperature.
- **CPU** lists all processes visible to your account. Search by name, user or PID. Select a column to sort the whole list by name, PID, user, CPU or resident memory. Select it again to reverse the order. The sort is saved.
- **Ports** shows listening TCP sockets and optional UDP sockets. Expand a port to see every bind address, visible processes and container mappings. Copy the port or details, open localhost or stop an owned process.
- **SSH** lists incoming logins, outgoing clients and tunnels. Expand a session for its endpoints and forwarding rules. Ending a tunnel closes its entire SSH session.
- **Docker** shows containers, Compose projects, published ports and live resource use. Expand a row to copy the ID, start, stop, restart, open a shell or follow logs.
- **Clipboard** keeps a searchable, in-memory history of copied text. The module is optional and has no external dependencies.

In the Ports tab, ports published by Docker show the container that owns them, and ports held by an `ssh` client are tagged as tunnels.

Destructive actions need a second click to confirm. Kill is only offered for your own processes, and never for desktop-session processes (gnome-shell, Xwayland, pipewire, …). Each module has its own switch. CPU only samples while open and shows its count in the sidebar. Clipboard listens for changes. The other modules use adjustable refresh intervals.

The extension reads local system information and uses your active Docker context. A remote Docker context connects to its configured host. The extension includes no account integrations or HTTP client.

## Menu and status area

Drag the corner grip to resize the menu. With the grip focused, arrow keys resize and Home resets the size. The menu and Preferences window remember their sizes independently.

In **Settings → General → Status Area**, turn on **Custom horizontal spacing** to set 0–12 pixels of padding on each side of status buttons. Disable the standalone Status Area Horizontal Spacing extension when using this option. Turning the option off restores theme defaults.

## Processes

![Expanded CPU row with sort controls](docs/screenshots/cpu.png)

The CPU module uses `ps` and `top` from procps. It displays 25 processes per page. Expand a process to see the parent PID, owner, state, thread count, start time, CPU time and resident memory. The row stays in place during updates while expanded. One fully used core counts as 100%. When a current sample is unavailable, the details identify the lifetime average from `ps`.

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
  sources/          system, cpu, ports, ssh, docker, clipboard
  ui/               indicator, deck (dropdown), views/*
  prefs.js          Adwaita preferences
tests/              gjs unit tests and fixtures
scripts/            smoke-test.sh and a test-only driver extension
```
