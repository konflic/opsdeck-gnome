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

The panel can show CPU usage, memory usage or CPU temperature. The System view shows per-core activity, swap, GPU readings and network rates. Each disk tile shows a mount point, device, filesystem and the share of usable space in use. Tiles wrap as the window narrows.

![System and disk tiles in dark mode](screenshots/system-dark.png)

## Ports and SSH

Click a port to see bind addresses, visible processes and container mappings. Open a local service in the browser or stop a process you own. OpsDeck protects essential desktop processes.

![Listening ports](screenshots/ports.png)

Expand a session to see endpoints and port forwards. Ending a tunnel closes its entire SSH session. Opening a browser leaves OpsDeck and the expanded row in place.

![Sessions and tunnels](screenshots/ssh.png)

## Docker terminals and images

![Container details and actions](screenshots/docker.png)

- **Shell** opens a new interactive shell in a running container. **Attach** connects to its main process. **Start interactively** starts a stopped container with input and output attached. Input depends on its original stdin and TTY configuration. Interrupting the main process can stop the container.
- In **Images**, choose **Start container** for a background run or check **Run interactively in a terminal**. The optional command replaces the image command. Arguments support quotes and run inside the container. OpsDeck uses the selected image ID in the active Docker context and never pulls a replacement.
- **Purge** asks for confirmation, rechecks the reference and removes only the selected tag, digest or untagged ID. Docker can retain shared layers or refuse removal of an image in use. OpsDeck never forces removal or prunes parents.

![Starting a new interactive container](screenshots/run.png)

[Image actions](screenshots/images.png) · [Volumes](screenshots/volumes.png)

## Trees and lists

CPU and APT each remember their own **Tree** or **List** mode. Click the mode button beside search to switch. Trees start folded. The icon beside the mode button unfolds or folds all branches without opening detail cards. Indentation shows nesting. **Right-click a parent** to fold or unfold its children. **Left-click** to inspect details. The details also include a button to hide or show children. Search reveals matching entries and their ancestors. Both views load 50 entries at a time as you scroll.

![APT packages with an expanded shared dependency](screenshots/apt.png)

OpsDeck loads row details when you expand an entry. This includes process state and thread counts, port and SSH ownership checks, individual Docker resource samples, Flatpak runtimes and APT dependency lists. Closing a row, hiding it under a folded parent or switching modules cancels its pending lookup. List summaries still cover all entries so search and sort work across the full list.

APT reads the local database without updating it. **Available from** shows every cached repository offering the installed version. The original download source may be different. The read-only Sources tab groups versions missing from current indexes under **No matching source**. Flat mode skips computing dependency edges. Tree mode reads the edges to determine nesting and sends only the chosen parent with each summary. Manually installed packages are roots. Each shared dependency appears under one parent at the shallowest available level. The details retain all installed links for Depends and Pre-Depends.

![CPU process tree and sort controls](screenshots/cpu.png)

CPU uses `ps` and `top` from procps. Sorting applies to siblings in Tree mode and to all results in List mode. One fully used core counts as 100%. When a current sample is unavailable, the details identify the lifetime average from `ps`.

![Enabled repositories and installed version matches](screenshots/sources.png)

## Flatpak

**Purge** requires confirmation. It removes the selected app from its installation and deletes your local app data and permissions. Other installations of the same app may share that data. Removing a system installation affects all users.

![Flatpak installation and runtime](screenshots/flatpak.png)

## Panel calendar

**Settings → General → Calendar → Week starts on Monday** is on by default. Switch it off to restore GNOME’s usual first day of the week. This only affects the calendar opened from the panel clock.

## Status area

In **Settings → General → Status Area**, turn on **Custom horizontal spacing** to set 0–12 pixels of padding on each side of status buttons. Disable the standalone Status Area Horizontal Spacing extension when using this option. Turning the option off restores theme defaults.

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
