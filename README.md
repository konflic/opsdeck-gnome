# OpsDeck 1.4.0

Open a resizable GTK window from the GNOME panel to inspect processes, services, containers and installed software. This edition builds on [OpsDeck 1.1.0 by Nasif Naseef](https://github.com/nasif-naseef/opsdeck) and targets GNOME Shell 46 and 50.

Click the indicator on any monitor to open or focus OpsDeck there. If the window is already open on another monitor, it moves with your current view intact. Secondary displays use the Dash to Panel status area when available or a compact button in the upper-right corner.

OpsDeck stays open when the pointer leaves. You can minimize, maximize, move and resize it like any other application. It remembers the last module, window size and maximized state. Preferences has its own saved size.

![System, Ports and Docker in OpsDeck](docs/screenshots/overview.png)

## Modules

- **System** shows CPU history, per-core usage, memory, swap, temperature, GPUs, network rates and disks. The panel can show CPU usage, memory usage or CPU temperature.
- **CPU** lists processes visible to your account. Search by name, user or PID. Select a column to sort by name, PID, user, CPU or resident memory. Select it again to reverse the order. The sort is saved.
- **Ports** shows listening TCP sockets and optional UDP sockets. Expand a port to see bind addresses, visible processes and container mappings. Copy the port or details, open localhost or stop an owned process.
- **SSH** lists incoming logins, outgoing clients and tunnels. Expand a session for its endpoints and forwarding rules. Ending a tunnel closes its entire SSH session.
- **Docker** shows containers, Compose projects, published ports and live resource use. Expand a container to copy its ID, start, stop, restart, open a shell or follow logs. The [Images](docs/screenshots/images.png) and [Volumes](docs/screenshots/volumes.png) views are read-only.
- **APT** shows installed packages and their dependencies. Search by name, version, architecture or section. Expand a row to see its dependencies and which packages require it.
- **[Flatpak](docs/screenshots/flatpak.png)** lists installed apps. **Purge** always asks for confirmation. It removes the selected app from the specified installation and deletes your local app data and permissions. Other installations of the same app may share that data. Removing a system installation affects all users.
- **Clipboard** keeps a searchable history of copied text in memory.

You can turn each module on or off in Settings. Process termination is limited to your own processes and excludes protected desktop services. OpsDeck reads local system information. Docker commands use your active context, which may connect to a remote host. The extension includes no account integrations or HTTP client.

## Trees and lists

CPU and APT each remember their own **Tree** or **List** mode. Click the mode button beside search to switch. Use the left arrow to fold a branch and click the row to inspect details. Search reveals matching entries and their ancestors. Both views show 25 entries per page.

![APT packages with an expanded shared dependency](docs/screenshots/apt.png)

APT reads the local database without updating it. Manually installed packages are roots. Each shared dependency appears under one parent at the shallowest available level. The details retain all installed links for Depends and Pre-Depends.

![CPU process tree and sort controls](docs/screenshots/cpu.png)

CPU uses `ps` and `top` from procps. Sorting applies to siblings in Tree mode and to all results in List mode. One fully used core counts as 100%. When a current sample is unavailable, the details identify the lifetime average from `ps`.

## Status area

In **Settings → General → Status Area**, turn on **Custom horizontal spacing** to set 0–12 pixels of padding on each side of status buttons. Disable the standalone Status Area Horizontal Spacing extension when using this option. Turning the option off restores theme defaults.

## Clipboard

Enable **Settings → Modules → Clipboard** and optionally **Open with Ctrl+F9**. The module starts with an empty history. It stores up to 15 recent entries by default, configurable from 1 to 100. Pin up to 20 more with the star button.

![Clipboard search, pinned items and recent copies](docs/screenshots/clipboard.png)

- Type to search, then press Enter for the first match or click an item to copy it. Paste with your usual shortcut.
- **Pause** stops recording new copies. You can still reuse earlier entries. **Resume** ignores text copied during the pause.
- Remove individual entries or use **Clear all** to forget history including pins. This leaves the current system clipboard alone.
- History and pins are never saved to disk by OpsDeck. Disabling the module or extension clears them. This can also happen when GNOME locks the screen.
- OpsDeck accepts plain UTF-8 text up to 64 KiB. It skips file copies and recognized sensitive clipboard formats. Some apps copy passwords as ordinary text. Pause capture before copying secrets.

## Install

The window uses GJS, GTK 4 and libadwaita. APT requires the system Python 3 interpreter and `python3-apt` on Debian or Ubuntu. Docker and Flatpak use their respective command-line tools.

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
make smoke  # headless sandboxed gnome-shell: exercise the window and two virtual monitors
make log    # follow OpsDeck messages in the journal
```

The smoke test runs on a private D-Bus session with a temporary HOME. It uses a mock Flatpak command to exercise the confirmation and purge flow. Set `OPSDECK_TEST_DASH` to an installed Dash to Panel extension directory to include it in the test.

## Panel compatibility

Dash to Panel is optional. Only [ui/panels.js](extension/ui/panels.js) reads its panel list or subscribes to rebuilds. It passes GNOME panels indexed by monitor to the extension. The window, data sources and settings run independently.

## Layout

```
extension/
  extension.js      lifecycle; one Scope cancels all I/O and timers on disable
  lib/              scope, subprocess, hub (polling and state), parsers
  sources/          system, cpu, ports, ssh, docker, apt, flatpak, clipboard
  ui/               panel indicators, window launcher, GTK app and module views
  prefs.js          Adwaita preferences
tests/              gjs unit tests and fixtures
scripts/            smoke-test.sh and a test-only driver extension
```
