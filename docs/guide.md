# OpsDeck guide

[Installation](../README.md#install) · [Dependencies and testing](dependencies.md)

Click the panel indicator on any monitor to open OpsDeck there. If the window is already open, it moves with your current view intact. It remembers the last module, size and maximized state. Secondary displays use Dash to Panel when available or a compact button in the upper-right corner.

## Updates

Open **Settings → Updates** to see the installed version and the last result. **Check now** works even with automatic checks off. When a release is available, choose **Install** and log out and back in to load the new Shell code. Save any clipboard entries you need before logging out.

- **Automatically check for updates** is on by default. Choose daily or weekly. Checks run while the extension is enabled, starting a minute after login when due. Failed checks retry after about an hour.
- **Automatically install updates** is off by default. Turn it on to download and install a newer version during scheduled checks. Manual checks always wait for your confirmation.
- **Stable** skips prereleases. **Stable and release candidates** also accepts versions such as `1.7.0-rc.1`. Returning to Stable never downgrades the installed version.
- **Roll back** restores the previous installation from a local backup and turns off automatic installation. It works offline. A separate manual installation with `install.sh` does not create a backup.

Checks request the public release list from GitHub. Downloads use GitHub’s release asset service. GitHub sees normal connection information, including your IP address. OpsDeck sends no settings, clipboard items or system inventory. Turn off automatic checks to prevent scheduled requests.

## System

The panel can show CPU usage, memory usage or CPU temperature. The System view shows per-core activity, swap, GPU readings and network rates. Each disk tile shows a mount point, device, filesystem and the share of usable space in use. Tiles wrap as the window narrows. System detects connected USB drives and media changes without mounting anything. Read-only images show the filesystem size and physical drive capacity separately. Unmounted drives show their capacity without a usage estimate.

![System and disk tiles in dark mode](screenshots/system-dark.png)

### Disk Space Analyzer

Click a disk in **System** to open its own window. You can switch modules, close the dashboard or open another disk without interrupting the first window. Mount an unmounted disk first, then reopen it from System.

Only **Analyze** starts a scan. The largest files found so far appear while the scan runs. Choose **Cancel** or close the analyzer to stop. Once the list is ready, you can stop the duplicate check separately. Results stay in memory until you analyze again or close the analyzer.

![Files and folders sorted by size on a sample disk](screenshots/disk-analyzer.png)

- **Files & Folders** lists individual files and folders by size on disk, largest first. **Share** shows the percentage of the current folder each item occupies. Click a folder to explore it and use the up arrow to return. The page arrows move through 100 items at a time without rescanning. The chart covers the entire folder, with smaller entries grouped in gray.
- **Large Files** lists up to 100 files by allocated space. Copy a full path to locate a file.
- **Duplicates** compares files of the same size by content. The default minimum is 1 MiB. Choose 10 MiB, **All sizes** or **Skip** before analyzing. You can browse folders and files while the check runs. Expand a group to see up to 20 paths. Extra bytes reflect file lengths and can differ from the space that deleting copies would free.

The scan runs locally with your permissions. It skips nested mounts and symbolic links, counts hard links once and never deletes files. Measured totals can differ from disk usage because of inaccessible folders, filesystem overhead and shared blocks. Duplicate checks consider up to 100,000 of the largest eligible files with allocated space and show the 50 groups with the most extra bytes.

## Logs

Open **Logs** for a snapshot of the current boot. Each source shows the latest activity and counts of warnings and errors among up to 50 recent records. Errors include critical and more severe messages. Sources may overlap. Use the header refresh button to update the snapshot.

![Journal sources and recent activity](screenshots/logs.png)

Choose **Open** to watch a source in its own resizable window. Open several sources side by side or close the dashboard while you watch them. Opening the same source again brings its window forward. Closing a stream stops its journal reader. Disabling Logs closes all streams.

![Network journal streaming into a text window](screenshots/stream.png)

- **This boot** and **All levels** show the latest 50 matching entries, with the newest at the bottom. Choose a time range and minimum severity in each window. **Previous boot** shows history only.
- **Pause** stops the live reader. **Resume** continues from the last position. Scroll up to read without following new lines. Use **Latest** to return to the bottom.
- Press **Ctrl+F**, then type or paste with **Ctrl+V**. Search matches literal text in messages, process names, systemd units and PIDs, ignoring case. Select text and press **Ctrl+C** or choose **Copy all** for the displayed text.
- **Load older** adds up to 50 earlier matches. **Search older** continues a sparse search after scanning 2,000 records. The window holds up to 2,000 records and removes the oldest as new ones arrive. Narrow the time range or search to find older records when the buffer fills. Refresh reloads the latest matching entries.

The viewer reads the local systemd journal with your current permissions. **APT services** covers scheduled service events. Package transactions recorded only in APT history files are outside this view. **Docker** covers local daemon events. Use the Docker module for a container’s output. Very long messages may be marked as omitted by `journalctl`.

OpsDeck does not save log searches or stream contents to disk. Copied text can contain sensitive data and may stay in clipboard history. Pause clipboard capture before copying secrets.

## Network

**Activity** samples the local TCP and UDP sockets about every two seconds. Established connections and sockets with recent TCP traffic appear first. Expand a row to inspect both endpoints, queues, and TCP counters and round-trip time when available. **Pause** holds the snapshot while you inspect it. The graph sums non-loopback interfaces, including virtual links, so the same traffic can count on more than one link.

Combine search terms with spaces. Try `tcp port:443` for an exact port on either end, `udp 192.168.1.0/24` for a subnet, or `ssh estab` for an active SSH process. You can also search by PID, IPv6 address or socket state. **Copy matching sockets** includes rows beyond the current scroll position.

The dashboard sees the current network namespace. The OS may hide process owners. Short connections can fall between samples, and unconnected UDP sockets may have no peer. OpsDeck sends no probes to other hosts.

**Interfaces** shows addresses, link state, MTU, traffic rates, packet counts, drops, errors, DNS entries from `/etc/resolv.conf` and IPv4 and IPv6 routes. Search for an interface name or `default` to narrow the list.

**Firewall** reads one ruleset at a time. Choose nftables, IPv4 or IPv6 iptables, UFW or firewalld. Search filters individual lines. Clear it to see the surrounding rules. If access is denied and polkit is available, **Read as administrator** requests authorization for the displayed read-only command once. Refreshes use your regular account.

### Optional packet recording

In **Network → Recorder**, choose an interface or `any`, review the capture filter, then select **Start recording**. Activity searches do not limit the recording. Use [pcap capture filters](https://www.wireshark.org/docs/man-pages/pcap-filter.html) such as `udp port 53` or `net 192.168.1.0/24 and tcp`. A blank filter includes all traffic visible to the selected interface. Recording only starts on request.

OpsDeck tries your regular account first. If capture access is denied and system `tcpdump` and `pkexec` are available, GNOME asks you to authorize a single recording. Enter your password only in the system dialog. The retry uses the same interface and filter and writes a pcap file. Cancelling returns you to the recorder without changing your permissions. If authorization fails, check the message above the recorder controls.

**Stop recording** remains available across the Network pages. Leaving Network, closing the dashboard, reaching 50,000 packets or running for five minutes ends the recording. Each packet is truncated to 256 bytes and can still contain sensitive data. Choose **View capture** after recording or **Open captures folder** to find the private files in `$XDG_DATA_HOME/opsdeck/captures` (usually `~/.local/share/opsdeck/captures`). OpsDeck prefers [dumpcap](https://www.wireshark.org/docs/man-pages/dumpcap.html) for pcapng and uses tcpdump for pcap when dumpcap is unavailable.

### Viewing captures

Choose **Network → Viewer → Open file…** to read a local file up to 32 MiB. The viewer reads up to 50,000 entries and shows 40 per page. Search covers all loaded entries. Combine terms with spaces or use `#41` to find the original packet or request number.

- **PCAP and PCAPNG** show packet times in UTC, protocols, endpoints and lengths. Try `tcp port:443 syn` or an IP address. Expand a packet for the captured length and a hex and ASCII preview of the first 128 bytes. These bytes can include sensitive data. Unrecognized link types still have a byte preview.
- **HAR** shows HTTP methods, URLs, response status, duration and content size. Try `get status:404` or a hostname. Expand a request for server, content type and timing details when available. OpsDeck omits URL credentials, queries, fragments, headers and bodies. Paths can still contain private information.

**Copy summary** copies the displayed summary without the byte preview. **Refresh** rereads the file. **Close** or leaving Viewer clears the results and leaves the file on disk.

## Ports and SSH

Click a port to see bind addresses, visible processes and container mappings. Open a local service in the browser or stop a process you own. OpsDeck protects essential desktop processes.

![Listening ports](screenshots/ports.png)

In **SSH → Sessions**, expand a session to see endpoints and port forwards. Ending a tunnel closes its entire SSH session. **New connection** opens a terminal for a hostname, IP address or SSH alias. Leave the user, port or identity unset to use OpenSSH defaults. The sidebar counts active sessions.

![Sessions and tunnels](screenshots/ssh.png)

**Hosts** lists local `Host` blocks from `~/.ssh/config`. Connect by alias, or add and edit a host with a username, port, identity and jump host. Review the changes before saving. OpsDeck keeps the previous config in `~/.ssh/.opsdeck-config.bak`. **Restore backup** lets you review and swap it back. If another editor changed the file, refresh before editing again.

Use **Open config** for wildcard, multi-alias, repeated or conditional rules. OpsDeck leaves complex blocks read-only and does not follow `Include` directives or evaluate `Match` conditions. OpenSSH applies those rules when connecting.

**Keys** lists single OpenSSH public keys in regular `~/.ssh/*.pub` files with simple filenames. Expand a row to copy the public key or inspect its SHA256 fingerprint. **PAIR** means OpenSSH verified the matching OpenSSH-format private key. Only verified pairs appear in the identity picker. Keys without a public file, certificates and symbolic links are skipped. A public file with no verified counterpart is marked **PUBLIC**.

Choose **New key** to generate an Ed25519 pair. Enter the passphrase in the terminal, then return to Keys or refresh. **Remove** shows exactly which local files will be deleted and warns about direct references in the main config. Deleting a pair can cost you access. It does not revoke access on remote hosts or unload keys from an SSH agent.

## Docker terminals and images

![Container details and actions](screenshots/docker.png)

- **Shell** opens a new interactive shell in a running container. **Attach** connects to its main process. **Start interactively** starts a stopped container with input and output attached. Input depends on its original stdin and TTY configuration. Interrupting the main process can stop the container.
- In **Images**, choose **Start container** for a background run or check **Run interactively in a terminal**. The optional command replaces the image command. Arguments support quotes and run inside the container. OpsDeck uses the selected image ID in the active Docker context and never pulls a replacement.
- Expand a container, image or volume and choose **Inspect** to view its Docker JSON. The output can include secrets such as environment variables. **Copy JSON** puts the entire result on the clipboard, where clipboard history may retain it.
- **Remove** asks for confirmation and shows the active Docker context, which may be remote. Stop a container before removing it. Removal deletes its writable layer and keeps its volumes. For images, OpsDeck rechecks the tag, digest or untagged ID and leaves parent images alone. Removing a volume permanently deletes its data. Docker refuses to remove volumes in use.
- **Prune** in the toolbar runs the default `docker system prune` after confirmation. It removes all stopped containers, unused networks, dangling images and unused build cache across the active context, even when filters hide items. It keeps volumes and reports the space reclaimed.

![Starting a new interactive container](screenshots/run.png)

[Image actions](screenshots/images.png) · [Volumes](screenshots/volumes.png)

## Kubernetes

Install `kubectl`, enable **Settings → Modules → Kubernetes** and choose **Add trusted folder**. Only choose folders you trust, including files added later. [Kubeconfigs can run local commands](https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/). Removing a folder from Settings stops monitoring it and keeps all its files.

Open **Kubernetes** to scan the selected folders. OpsDeck checks `config`, `kubeconfig`, `*-kubeconfig`, `*.kubeconfig`, YAML and JSON files. It skips subfolders and symbolic links. Each context gets its own row. A star marks the file’s current context. OpsDeck leaves your active context unchanged.

- **Reachable** means the API responded, even if it denied access. The row shows ready nodes out of all nodes, visible control-plane nodes (CP) and the username reported by the API. Expand it for the full file path, last check and any errors.
- **Unreachable** means the connection failed. Check your network or VPN and choose **Retry** to recheck the file. Pending or inconclusive checks have no status badge.

The tab watches for file changes and refreshes every two minutes while open. Use the header refresh button to check all files sooner. Search by file, context, cluster, username or status.

Click the folder icon on any row to open the kubeconfig’s containing folder in your file manager. Hover over the icon to see the folder path.

On a **Reachable** row, click the terminal icon to open your default shell with `KUBECONFIG` set to that file. Only the new shell and its child processes inherit this setting. For a file with multiple contexts, the tooltip shows the file’s current context. Use `kubectl --context NAME` to target a different one without editing the file.

Use the trash icon on any kubeconfig row to remove the entire file, including all its contexts. You can remove a file even if its cluster is reachable or its status is unknown. The confirmation identifies your default kubeconfig if you select it.

**Clean unreachable** reviews files across all watched folders, including results hidden by search. It skips `~/.kube/config` and requires every context in a file to be unreachable. Both actions let you review the paths and contexts before choosing **Move to Trash** or **Cancel**. OpsDeck skips files that changed. Cluster resources and separate key or certificate files stay intact.

## Trees and lists

CPU and APT each remember their own **Tree** or **List** mode. Click the mode button beside search to switch. Trees start folded. The icon beside the mode button unfolds or folds all branches without opening detail cards. Indentation shows nesting. **Right-click a parent** to fold or unfold its children. **Left-click** to inspect details. The details also include a button to hide or show children. Search reveals matching entries and their ancestors. Both views load 50 entries at a time as you scroll. Refreshes keep your scroll position, loaded batches, and open rows for items that still exist.

![APT packages with an expanded shared dependency](screenshots/apt.png)

OpsDeck loads row details when you expand an entry. This includes process state and thread counts, port and SSH ownership checks, individual Docker resource samples, Flatpak runtimes and APT dependency lists. Closing a row, hiding it under a folded parent or switching modules cancels its pending lookup. List summaries still cover all entries so search and sort work across the full list.

APT loads the installed package list on first use and reuses it when you return. Click the refresh icon beside **Auto-refresh** to reread the local database from Packages or Sources. This does not run `apt update`. Auto-refresh is off by default. Turn it on to refresh while APT is visible, every five minutes by default. Change the interval in **Settings → Modules → APT**.

**Available from** shows every cached repository offering the installed version. The original download source may be different. The read-only Sources tab groups versions missing from current indexes under **No matching source**. Flat mode skips computing dependency edges. Tree mode reads the edges to determine nesting and sends only the chosen parent with each summary. Manually installed packages are roots. Each shared dependency appears under one parent at the shallowest available level. The details retain all installed links for Depends and Pre-Depends.

![CPU process tree and sort controls](screenshots/cpu.png)

CPU uses `ps` and `top` from procps. Sorting applies to siblings in Tree mode and to all results in List mode. One fully used core counts as 100%. When a current sample is unavailable, the details identify the lifetime average from `ps`.

![Enabled repositories and installed version matches](screenshots/sources.png)

## Flatpak

**Purge** requires confirmation. It removes the selected app from its installation and deletes your local app data and permissions. Other installations of the same app may share that data. Removing a system installation affects all users.

![Flatpak installation and runtime](screenshots/flatpak.png)

## Appearance

Open **Appearance → Overview** to change desktop icons, cursor theme and size, GNOME Shell, GTK apps, event sounds, fonts, text scaling and wallpapers. Light and dark wallpapers have separate file pickers. Accent color appears when GNOME exposes that preference. Modern apps can follow the color scheme independently of the GTK theme. Panel layout and favorite icon overrides stay in [Panel](#panel).

Choose **Icons** to compare samples from installed themes. Select a theme to preview folders, file types and apps at a larger size. Only **Apply icons** changes the desktop. **Cancel** or Escape closes the preview.

![Icon theme picker showing Yaru alongside other installed themes](screenshots/icon-picker.png)

**User Themes** controls GNOME’s [User Themes extension](https://extensions.gnome.org/extension/19/user-themes/). Enabling it loads the saved Shell theme immediately and can change the panel and menu colors. Review the saved theme before enabling. Choose **Keep** within 15 seconds to confirm the new appearance. Closing the confirmation or waiting reverts it. **Disable** returns to the session’s normal Shell styling and retains the saved choice.

Use the reset arrow on a row to restore its default. **Undo** steps back through up to 50 preference changes in the current dashboard session. **Restore defaults** resets writable appearance preferences after confirmation.

### Find and install themes

**Installed** lists user and system themes. Search or filter by component, then expand a folder to see its location, inheritance and actions. One folder can provide multiple components. Apply each separately.

While Appearance is open, it watches standard user and system theme folders, including `~/.icons` and `~/.themes`. Copying a theme into a watched folder updates the list automatically. Use Refresh if your filesystem does not send change notifications.

**Install** accepts a local folder or a ZIP, TAR, TAR.GZ, TAR.XZ or TAR.BZ2 archive. You can also drop a local folder or archive onto Appearance. Review the destination shown for each theme before installing.

Only install themes from sources you trust. Choose a built Linux theme. OpsDeck never runs installer scripts. Select the variants you want, including any required base theme, then confirm. Themes are installed for your account under `$XDG_DATA_HOME` (usually `~/.local/share`) in `icons`, `themes` or `sounds`. Switch away from active themes before replacing them. Replacements save the previous folder under `opsdeck/appearance/backup-*` in the same data directory. To restore a backup, import the saved theme folder. Installation and activation are separate.

**Remove** moves a personal theme folder and all of its components to Trash. Check the listed dependencies before confirming. Active components switch to a fallback and removal clears Undo history. Restore files from Trash and refresh to use them again. System themes are protected. **Package** looks up their Debian package and can show it in the APT view.

### Profiles

Choose **Profiles → Save current** and give the profile a unique name. Expand a profile to inspect, apply, export or remove it. **Import** adds a JSON profile without applying it. Profiles store preferences, theme names and local wallpaper paths. Install referenced themes and copy wallpaper files separately when moving a profile to another computer.

## Panel

Open **Panel** and turn on **Use OpsDeck panel**. Each edit takes effect on the desktop and saves automatically. If Dash to Panel is active, disable it first.

The OpsDeck panel replaces GNOME’s dock in Activities, search and the app grid. **Super+A** still opens the app grid.

- **Layout** lets you drag blocks or use the arrows to reorder them. Choose Left, Center, Right or Hidden for each block. OpsDeck and Quick Settings stay accessible.
- **Keyboard language** moves independently of **Status icons**. Click the language on either display to switch input sources. The gear on the row opens GNOME Keyboard settings. Hiding the indicator leaves keyboard shortcuts and configured languages intact. GNOME normally hides the indicator when only one layout is available.
- **Appearance** controls the screen edge, panel height, spacing, background and opacity. Set different opacity levels for an empty desktop and for windows near the panel.
- **Apps & icons** opens **Taskbar settings** and controls the OpsDeck indicator. Set an icon for each favorite or choose **Default** to restore its app icon.

Click **Undo** to step back through up to 50 changes in the current window. Changing panel preferences elsewhere clears the undo history. To restore the standard GNOME bar and dock, switch off **Use OpsDeck panel**. Turn it back on to reuse your layout.

### Taskbar settings

Click the gear beside **Taskbar** in **Layout** or go to **Apps & icons → Taskbar settings**. Changes apply on all displays and share the panel’s Undo history.

- **App indicators** lets you choose a dot, dash, underline or no marker and a separate color for each state. **Focused** means the app has keyboard focus. **Active** means it has an unminimized window on this workspace without focus. **Running** covers apps whose windows are all minimized or on other workspaces. You can also turn off the focused app’s background highlight.
- **Icons and spacing** controls icon style and size. **Gap between buttons** adds space outside the clickable areas. **Icon padding** adds clickable space on both sides of each icon.
- **Hover** can show a window preview, just the app name or no pop-up. Set a delay from 0 to 2,000 milliseconds and choose whether to highlight the button under the pointer. If a preview is unavailable, the pop-up shows the app name.

![Taskbar settings for app indicators, icon spacing and hover behavior](screenshots/taskbar-settings.png)

OpsDeck stays first on the taskbar, even when the dashboard is closed. Click its icon on any display to open the dashboard there. This leaves your GNOME favorites unchanged.

The rest of the taskbar shows GNOME favorites and running apps. Click to launch, cycle through windows or minimize the group. Middle-click opens a new window when supported. Right-click to select a window or pin an app. Other displays share the layout and app list. Their clock and Quick Settings buttons open the primary display’s menus.

![Panel editor with live controls and Undo](screenshots/editor.png)

## Autostart

Open **Autostart → Add app** to choose an installed app or enter an executable and its arguments. The change takes effect at your next sign-in. Turn an entry off to skip it, or expand it to see its command, file and conditions. You can edit or remove personal entries without uninstalling the app.

The **Apps** filter omits background components. Choose **All entries** to see them. Changing a system app creates a personal override. Choose **Restore default** to remove the override. Session-managed entries are read-only.

OpsDeck reads [XDG autostart entries](https://specifications.freedesktop.org/autostart/latest/) and writes only to your configuration folder, normally `~/.config/autostart`. It leaves systemd services alone.

![Login applications and their startup switches](screenshots/autostart.png)

## Panel calendar

**Settings → General → Calendar → Week starts on Monday** is on by default. Switch it off to restore GNOME’s usual first day of the week. This only affects the calendar opened from the panel clock.

## Status area

OpsDeck displays AppIndicators on the primary panel using the StatusNotifierItem and DBusMenu protocols. Move **Status icons** in the panel editor to reposition the group. Click an icon to activate the app, right-click for its menu, or middle-click for a secondary action when supported. Some apps open a menu on any click. Passive items stay hidden.

If another tray host is already running, OpsDeck waits for it to release the watcher. To use the built-in tray on Ubuntu, disable Ubuntu AppIndicators and sign out and back in after installing OpsDeck. Apps that only provide legacy XEmbed icons are unsupported.

Window snapping uses GNOME’s native edge tiling. With Tiling Assistant disabled, drag a window to a side or use **Super+Left/Right**. **Super+Up** maximizes and **Super+Down** restores.

In **Settings → General → Status Area**, turn on **Custom horizontal spacing** to set 0–12 pixels of padding on each side of status buttons. Disable the standalone Status Area Horizontal Spacing extension when using this option. Turning the option off restores theme defaults.

## Notes

Open **Notes → Regular** for ordinary, unencrypted notes. Choose **Add note**, enter a title or text, and click **Save**. Click a note to read or edit it. Search matches both the title and body in the current section. The trash button asks for confirmation before deleting a note.

To keep a note private, open **Notes → Hidden**. Enter and confirm a four-digit PIN, then choose **Add note**. Leading zeros are allowed. Keep access to your original desktop keyring. Unlocking requires both the PIN and a random secret saved in that keyring.

To start over, choose **Reset PIN…** while Hidden is locked or unlocked. Enter the new PIN twice and confirm **Delete hidden notes and reset PIN**. **Resetting permanently removes all hidden notes.** Regular notes stay intact. If you forget the PIN, you can reset it without reading the old notes.

Older notebooks still accept their original PIN or passphrase. Save anything you want to keep before resetting to a four-digit PIN.

Click **Lock** when you finish. Switching to Regular, leaving Notes, disabling the module or closing the dashboard also locks hidden notes. Minimizing the window leaves the section open. While unlocked, notes can appear in window previews. Text you copy can remain in clipboard history.

OpsDeck stores notes under `$XDG_DATA_HOME/opsdeck/notes`, normally `~/.local/share/opsdeck/notes`. Each notebook can hold up to 8 MiB. `regular.json` contains plain text. `hidden.enc` encrypts the entire hidden notebook, including titles, using AES-256-GCM. For four-digit PINs, scrypt derives the encryption key from the PIN and the keyring secret. OpsDeck does not save the PIN or the derived key. Disabling Notes keeps both files.

![Setting a PIN for hidden notes in OpsDeck](screenshots/notes.png)

## Clipboard

Enable **Settings → Modules → Clipboard** and optionally **Open with Ctrl+F9**. The module starts with an empty history. It stores up to 15 recent entries by default, configurable from 1 to 100. Pin up to 20 more with the star button.

![Clipboard search, pinned items and recent copies](screenshots/clipboard.png)

- Type to search, then press Enter for the first match or click an item to copy it. Paste with your usual shortcut.
- Use the eye button on a row to hide or show its preview. The toolbar eye hides all previews, including future copies, until you turn it off. Hidden items can still be copied. They stay out of search and their text and paths stay in Shell. Anyone with access to the session can reveal or paste them.
- Click a file group to copy the original local file references for pasting in GNOME Files. Moving or deleting the originals can break these references. OpsDeck never opens the files.
- **Pause** stops recording new copies. You can still reuse earlier entries. **Resume** ignores text copied during the pause.
- Remove individual entries or use **Clear all** to forget history including pins. This leaves the current system clipboard alone.
- History and pins are never saved to disk by OpsDeck. Disabling the module or extension clears them. This can also happen when GNOME locks the screen.
- OpsDeck accepts UTF-8 text, GNOME file copies and local URI lists up to 64 KiB. It skips marked cuts, remote file references and recognized sensitive clipboard formats. Some apps copy passwords as ordinary text. Pause capture before copying secrets.
