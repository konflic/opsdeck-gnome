<img align="right" width="72" alt="OpsDeck" src="extension/icons/io.github.konflic.OpsDeck.svg">

# OpsDeck

Monitor your system, follow live logs, and manage containers and packages from the GNOME panel.

**Ubuntu 24.04 and 26.04 LTS** · **GNOME Shell 46 and 50** · [Install](#install) · [User guide](docs/guide.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/system-dark.png">
  <img src="docs/screenshots/system.png" alt="OpsDeck showing CPU and network activity, memory, GPU usage and three disk tiles">
</picture>

## What’s new in [1.18.1](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.18.1)

Extension preferences open again with Notes enabled. New hidden notebooks use a four-digit PIN and your GNOME keyring. Existing PINs and passphrases still work. Choosing **[Notes](docs/guide.md#notes) → Hidden → Reset PIN…** and confirming permanently deletes all hidden notes. Regular notes are unaffected.

## What’s new in [1.18.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.18.0)

Open [Taskbar settings](docs/guide.md#taskbar-settings) from the gear beside **Taskbar** in **Panel → Layout**. Choose a marker and color for running, active and focused apps, adjust icon spacing and padding, and set what appears on hover. Changes apply immediately across displays.

## What’s new in [1.17.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.17.0)

Open [Notes](docs/guide.md#notes) to write, edit and search local notes. Choose **Hidden** to encrypt titles and text with a PIN or passphrase. Hidden notes lock when you leave the section or close the dashboard.

## What’s new in [1.16.1](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.16.1)

The [disk analyzer](docs/guide.md#disk-space-analyzer) opens in its own window so you can keep using OpsDeck during a scan. **Files & Folders** lists individual files alongside folders, largest first, with their size on disk and share of the current folder.

## What’s new in [1.16.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.16.0)

Click a disk in **System** and choose **Analyze** to [explore its folders](docs/guide.md#disk-space-analyzer), find large files and compare duplicates. Opening or refreshing System never starts a scan.

## What’s new in [1.15.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.15.0)

Open [Network → Viewer](docs/guide.md#viewing-captures) to search local PCAP, PCAPNG and HAR files. Filter packets by protocol, address or port and expand a packet to inspect its bytes. You can also open a recording directly from **Recorder**.

In [Docker](docs/guide.md#docker-terminals-and-images), expand a container, image or volume to **Inspect** its JSON or **Remove** it. The toolbar’s **Prune** action cleans up unused resources across the active Docker context, keeps volumes and reports the space reclaimed.

## What’s new in [1.14.6](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.14.6)

Changing **Horizontal padding** in **Settings → General → Status Area** now updates the spacing around tray icons and status buttons immediately on both the GNOME and OpsDeck panels.

## What’s new in [1.14.5](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.14.5)

In [Kubernetes](docs/guide.md#kubernetes), click the folder icon on any row to open the kubeconfig’s folder in your file manager. Hover over the icon to see the full folder path.

## What’s new in [1.14.4](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.14.4)

In [Kubernetes](docs/guide.md#kubernetes), use the trash icon on any row to review and remove the entire kubeconfig file, even when the cluster is reachable or its status is unknown. **Clean unreachable** still skips your default kubeconfig and requires every context in a file to be unreachable.

OpsDeck now reports **DNS lookup failed** when the resolver returns “server misbehaving” and marks the cluster **Unreachable**.

## What’s new in [1.14.3](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.14.3)

[Network → Recorder](docs/guide.md#optional-packet-recording) now requests one-time authorization through GNOME if your account lacks capture access. The retry keeps your selected interface and filter. Cancelling leaves no empty capture file.

## What’s new in [1.14.2](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.14.2)

In [Kubernetes](docs/guide.md#kubernetes), click the terminal icon beside a **Reachable** cluster to open your default shell with `KUBECONFIG` set to that file. Existing terminals stay unchanged. For files with several contexts, hover over the icon to see which context `kubectl` will use.

## What’s new in [1.14.1](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.14.1)

Open [Appearance](docs/guide.md#appearance) to [compare icon themes](docs/screenshots/icon-picker.png) before applying one. The User Themes control stays visible and shows the saved Shell theme before you enable it. Changes revert after 15 seconds unless you choose **Keep**.

Appearance now watches standard theme folders. Local installation replaces Discover and remote downloads. Drop a folder or archive onto Appearance and review the variants and destinations before installing.

## What’s new in [1.14.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.14.0)

[Appearance](docs/guide.md#appearance) lets you preview installed icons and cursors, choose Shell and GTK themes, and adjust fonts, sounds and wallpapers. Save profiles to switch between setups or export them for another computer.

## What’s new in [1.13.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.13.0)

Open [Network](docs/guide.md#network) to filter live connections by process, port or subnet. See which TCP connections are moving data, check interface rates and routes, and inspect local firewall rules.

The optional **Recorder** saves filtered captures with `dumpcap` or `tcpdump` and stops when you leave Network.

## What’s new in [1.12.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.12.0)

Enable [Kubernetes](docs/guide.md#kubernetes) in **Settings → Modules** and add trusted kubeconfig folders. The tab uses local `kubectl` to show reachability, ready nodes, control-plane counts and your identity for each context.

Choose **Clean unreachable** to review files across all watched folders before moving them to Trash. Bulk cleanup skips your default kubeconfig and files with any reachable context.

## What’s new in [1.11.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.11.0)

[SSH](docs/guide.md#ports-and-ssh) now lets you connect in a terminal, choose a key and save host aliases in `~/.ssh/config`. Review changes before saving and restore the previous config if needed.

Open **SSH → Keys** to check fingerprints, copy public keys, generate Ed25519 pairs or remove local keys. OpenSSH handles passphrases in your terminal.

## What’s new in [1.10.1](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.10.1)

OpsDeck stays first on the [taskbar](docs/guide.md#panel) even when the dashboard is closed. Click its icon on any display to open the dashboard there. Your GNOME favorites stay unchanged.

## What’s new in [1.10.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.10.0)

OpsDeck now displays [AppIndicators](docs/guide.md#status-area) on the primary panel. Click an icon to activate the app or right-click for its menu. Move the group using **Panel → Layout → Status icons**.

The panel editor now omits Show desktop, Activities and Show apps. Existing layouts keep the order of the remaining blocks. **Super** and **Super+A** still open the overview and app grid.

An animated loading indicator now shows when OpsDeck is waiting for data. Sidebar updates touch only the module that changed.

If you use Ubuntu AppIndicators, disable it and sign out and back in to switch to OpsDeck’s tray. You can keep using GNOME’s native edge snapping and **Super+Arrow** shortcuts.

## What’s new in [1.9.1](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.9.1)

With the OpsDeck panel enabled, Activities, search and the [app grid](docs/screenshots/overview.png) show a single taskbar. Your panel keeps its styling when you return to the desktop. Turn off **Use OpsDeck panel** to restore GNOME’s dock.

## What’s new in [1.9.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.9.0)

[Panel](docs/guide.md#panel) lets you arrange the taskbar, move the keyboard language switcher and customize favorite icons. Changes appear immediately. Use **Undo** to step back through up to 50 edits.

[Autostart](docs/guide.md#autostart) lets you choose which apps launch at sign-in. Add your own commands, pause an entry or restore a system default.

<p>
  <a href="docs/screenshots/editor.png"><img width="49%" src="docs/screenshots/editor.png" alt="Panel layout editor with a separate keyboard language control"></a>
  <a href="docs/screenshots/autostart.png"><img width="49%" src="docs/screenshots/autostart.png" alt="Startup applications with an expanded entry and individual switches"></a>
</p>

Opening the dashboard and following live logs now use GioUnix streams to avoid deprecation warnings on GNOME 46.

## What’s new in [1.8.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.8.0)

[Logs](docs/guide.md#logs) shows recent activity, warnings and errors by source. Open multiple live streams side by side, filter by time or severity, and search or copy text. Streams keep running when you close the dashboard.

<p>
  <a href="docs/screenshots/logs.png"><img width="45%" src="docs/screenshots/logs.png" alt="Journal source summaries with warning and error counts"></a>
  <a href="docs/screenshots/stream.png"><img width="53%" src="docs/screenshots/stream.png" alt="A live Network log in its own searchable text window"></a>
</p>

System detects USB drives as you plug them in. CPU and APT keep your place during refreshes. APT now refreshes manually by default.

## Install

[Download the 1.18.1 source ZIP](https://github.com/konflic/opsdeck-gnome/archive/refs/tags/v1.18.1.zip), extract it, and run this in the extracted folder.

```sh
sh install.sh
```

Log out and back in, then run `gnome-extensions enable opsdeck@nasif-naseef.github.io`.

![OpsDeck panel counters](docs/screenshots/panel.png)

Click the indicator on any monitor to bring the dashboard there. Choose modules in **Settings**. Docker, Flatpak and APT appear when their tools are installed.

## Updates

**Settings → Updates** checks [GitHub Releases](https://github.com/konflic/opsdeck-gnome/releases) daily. Automatic installation is off by default. Choose **Check now**, change the schedule or restore the previous version. [How updates work](docs/guide.md#updates)

## Modules

| View | What you can do |
| --- | --- |
| [System](docs/screenshots/system.png) · [CPU](docs/screenshots/cpu.png) | [Analyze disk space](docs/guide.md#disk-space-analyzer) and sort processes by CPU or memory. |
| [Logs](docs/screenshots/logs.png) | Compare recent activity and open [live text streams](docs/screenshots/stream.png) with independent filters. |
| [Network](docs/guide.md#network) | Filter connections, check interfaces, routes and firewall rules, record packets and inspect PCAP, PCAPNG and HAR files. |
| [Ports](docs/screenshots/ports.png) · [SSH](docs/guide.md#ports-and-ssh) | Inspect listeners and tunnels, connect to SSH hosts, edit aliases and manage key pairs. |
| [Docker](docs/screenshots/docker.png) | [Start a container](docs/screenshots/run.png), follow logs, inspect or remove containers, [images](docs/screenshots/images.png) and [volumes](docs/screenshots/volumes.png), or [prune unused resources](docs/guide.md#docker-terminals-and-images). |
| [Kubernetes](docs/guide.md#kubernetes) | Check cluster reachability, node counts and identity with local `kubectl`. Move individual kubeconfigs to Trash or clean up unreachable ones together. |
| [APT](docs/screenshots/apt.png) · [Flatpak](docs/screenshots/flatpak.png) | Explore dependencies and [repositories](docs/screenshots/sources.png), or purge Flatpak apps and their data. |
| [Appearance](docs/guide.md#appearance) | Preview and install themes, customize icons, cursors, wallpapers and fonts, and switch between profiles. |
| [Panel](docs/screenshots/editor.png) | Move the language switcher, arrange blocks, style the taskbar and change favorite icons. |
| [Autostart](docs/screenshots/autostart.png) | Add login apps, pause them or restore system defaults. |
| [Notes](docs/guide.md#notes) | Write and search local notes. Protect hidden notes with a four-digit PIN and your desktop keyring. |
| [Clipboard](docs/screenshots/clipboard.png) | Pin copied text and files, hide previews or pause capture. History stays in memory. |

Clipboard is opt-in. Pause capture before copying passwords. Docker uses your active context, which may be remote.

[Dependencies and testing](docs/dependencies.md) · Based on [OpsDeck by Nasif Naseef](https://github.com/nasif-naseef/opsdeck) · [MIT](LICENSE)
