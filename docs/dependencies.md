# Dependencies and testing

[Install OpsDeck](../README.md#install) · [User guide](guide.md)

## Ubuntu Desktop

The [Ubuntu 24.04 LTS](https://releases.ubuntu.com/noble/ubuntu-24.04.5.1-desktop-amd64.manifest) and [Ubuntu 26.04 LTS](https://releases.ubuntu.com/26.04/ubuntu-26.04.1-desktop-amd64.manifest) desktop image manifests include the tools for installation and the standard modules. Minimal installations and other distributions can differ.

Run `sh install.sh` from the extracted source tree. It packages the extension with `gnome-extensions`, installs it for the current user, and renders the app icons with GJS. It needs no administrator access, package downloads, Git, Make or Node.js.

The indicator runs in GNOME Shell. The window uses GJS, GTK 4, libadwaita and the GNOME bindings for GLib, GIO, Pango and Cairo. Icons use GdkPixbuf with SVG support. GNOME supplies `glib-compile-schemas` for settings and `gio open` for browser links.

## Module availability

OpsDeck checks local tools when it starts and when you open, refocus or refresh the window. Missing modules disappear from navigation and stop polling. **Settings → Modules** shows what is missing. Reopen Settings after installing a tool. Your saved switches still apply, so a module you disabled stays off.

| Feature | Tools and behavior |
| --- | --- |
| System | Linux procfs, sysfs and filesystem queries. GNOME reports media changes. On-demand disk analysis uses system Python 3 and its standard library. The standard `lsblk` tool from util-linux adds USB labels, physical capacity and unmounted drives. NVIDIA readings use `nvidia-smi` when available and the GPU is awake. |
| CPU | `ps` from procps. Without `top`, the view uses lifetime CPU averages. |
| Logs | `journalctl` from systemd. The GTK dashboard reads summaries on demand. Each live text window follows its source with your existing journal permissions. |
| Network | `ss` and `ip` from iproute2. Viewer reads PCAP, PCAPNG and HAR files with system Python 3 and its standard library. Firewall views use the selected local tool from nftables, iptables, UFW or firewalld. Optional `pkexec` enables a one-time authorized read. Recording first uses `dumpcap` or `tcpdump` with existing permissions. A permission denial can trigger one retry through system `pkexec`, `tcpdump` and a desktop authentication agent. |
| Ports | `ss` from iproute2. |
| SSH | `who` for incoming sessions, `ss` for outgoing connections. Hosts and Keys use system Python 3 and its standard library. Install `openssh-client` for `ssh` and `ssh-keygen`. Connecting and generating keys use a terminal. |
| Process actions | `kill` and `pkill` from procps. |
| APT | APT, system Python 3 and `python3-apt`. The helper reads local metadata on demand. |
| Docker | The `docker` client enables the view. Connection and permission errors appear inside it. Interactive actions also need a terminal. |
| Kubernetes | Requires local `kubectl`. Opt in and choose trusted folders under Modules. Checks run in the dashboard while the tab is visible. Identity requires `kubectl auth whoami` support. |
| Flatpak | The `flatpak` client enables the view even with no apps installed. |
| Clipboard | GNOME Shell clipboard APIs. Opt in under Modules. |
| Notes | Regular notes use system Python 3. Hidden notes require `python3-cryptography`. Four-digit PINs also need `python3-gi`, `gir1.2-secret-1` and an unlocked Secret Service keyring such as GNOME Keyring. |
| Autostart | GIO and GLib read desktop entries on demand. No additional startup process runs. |
| Appearance | Uses GNOME settings, system Python 3 for theme discovery and installation, and Python GIO for Trash. User Themes enables Shell selection. GIO monitors local theme folders while Appearance is open. Package lookup uses `dpkg-query`. |
| Panel | GNOME Shell supplies the taskbar, favorites and window APIs. The editor uses GTK and GioUnix. |
| Multiple monitors | The OpsDeck panel can repeat on each display. With the standard bar, OpsDeck adds secondary indicators. An optional bridge supports existing Dash to Panel installations. |

Terminal actions support GNOME Terminal on Ubuntu 24.04 and `xdg-terminal-exec` and Ptyxis on Ubuntu 26.04.

## Update packages

The updater uses system Python 3 and its standard library, GLib’s schema compiler and the Linux filesystem operation for exchanging two directories. It runs under your own account. It only updates a regular installation under `$XDG_DATA_HOME/gnome-shell/extensions` (normally `~/.local/share/gnome-shell/extensions`). The source checkout stays untouched.

Release tags must match the metadata version, for example `v1.6.0` or `v1.7.0-rc.1`. The [release workflow](../.github/workflows/release.yml) packages the tracked extension directory, runs the update tests and publishes the ZIP on GitHub Releases. Release candidates are marked as prereleases.

The helper verifies the ZIP against GitHub’s SHA-256 digest and checks the extension ID, version, Shell compatibility and schemas before replacing files. The digest protects against corruption. The repository and GitHub release permissions remain the trust boundary. The last backup lives in `$XDG_DATA_HOME/gnome-shell/opsdeck-updates/previous`. Settings remain in GSettings.

## Development

- `make test` exercises installation and rollback with a simulated GitHub API and runs the GJS tests, SVG rendering, large-message and terminal checks, and schema validation. Notes tests use temporary notebooks, a private D-Bus session and `gnome-keyring-daemon` to check encryption, resets and legacy passphrases.
- `make test-disk-window` uses Xvfb and a temporary directory to verify independent analyzer windows, manual scans, file and folder pages, duplicate checks and cancellation.
- `make test-network-window` uses Xvfb and simulated sockets, firewall commands and capture tools. It checks filtering, permission errors, private file creation, stopping and the capture viewer without recording live traffic.
- The SSH file tests use `ssh-keygen` in a temporary home. `make test-ssh-window` also uses Xvfb and a fake terminal to check the GTK dialogs, public clipboard, identity picker and config changes.
- `make test-kubernetes` runs the kubeconfig tests with a temporary home and fake client. `make test-kubernetes-window` also requires `xvfb-run` and exercises confirmation dialogs and Trash in GTK.
- `make test-appearance-window` exercises the GTK controls, profile restore and theme lifecycle with a temporary home, memory settings and Xvfb.
- `make test-prefs-window` opens GNOME extension preferences under Xvfb and checks the counter and Notes controls against the compiled schema using in-memory settings.
- `make pack` writes the installable ZIP to `dist/`.
- `make smoke` uses a temporary home and private D-Bus session to exercise two virtual displays. Docker, Flatpak, terminal and browser actions use test doubles.
- `make screenshots` captures the window in a separate GNOME session with sample data.
- `npm ci` and `make lint` run ESLint.

The Makefile uses Python 3 to read metadata. The desktop tests require Bash, `dbus-run-session` and a working headless GNOME Shell. The 1.9.0 development build passed desktop tests on GNOME Shell 46 and 50.1, including panel activation at sign-in, live layout changes, Undo and Autostart edits in a temporary configuration folder.
