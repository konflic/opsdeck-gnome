<img align="right" width="72" alt="OpsDeck" src="extension/icons/io.github.konflic.OpsDeck.svg">

# OpsDeck

Monitor your system, follow live logs, and manage containers and packages from the GNOME panel.

**Ubuntu 24.04 and 26.04 LTS** · **GNOME Shell 46 and 50** · [Install](#install) · [User guide](docs/guide.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/system-dark.png">
  <img src="docs/screenshots/system.png" alt="OpsDeck showing CPU and network activity, memory, GPU usage and three disk tiles">
</picture>

## What’s new in [1.8.0](https://github.com/konflic/opsdeck-gnome/releases/tag/v1.8.0)

[Logs](docs/guide.md#logs) shows recent activity, warnings and errors by source. Open multiple live streams side by side, filter by time or severity, and search or copy text. Streams keep running when you close the dashboard.

<p>
  <a href="docs/screenshots/logs.png"><img width="45%" src="docs/screenshots/logs.png" alt="Journal source summaries with warning and error counts"></a>
  <a href="docs/screenshots/stream.png"><img width="53%" src="docs/screenshots/stream.png" alt="A live Network log in its own searchable text window"></a>
</p>

System detects USB drives as you plug them in. CPU and APT keep your place during refreshes. APT now refreshes manually by default.

## Install

[Download the 1.8.0 source ZIP](https://github.com/konflic/opsdeck-gnome/archive/refs/tags/v1.8.0.zip), extract it, and run this in the extracted folder.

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
| [System](docs/screenshots/system.png) · [CPU](docs/screenshots/cpu.png) | Check disk space and sort processes by CPU or memory. |
| [Logs](docs/screenshots/logs.png) | Compare recent activity and open [live text streams](docs/screenshots/stream.png) with independent filters. |
| [Ports](docs/screenshots/ports.png) · [SSH](docs/screenshots/ssh.png) | Identify listeners, inspect tunnels and open local services. |
| [Docker](docs/screenshots/docker.png) | [Start a container](docs/screenshots/run.png), follow logs, remove [images](docs/screenshots/images.png) or inspect [volumes](docs/screenshots/volumes.png). |
| [APT](docs/screenshots/apt.png) · [Flatpak](docs/screenshots/flatpak.png) | Explore dependencies and [repositories](docs/screenshots/sources.png), or purge Flatpak apps and their data. |
| [Clipboard](docs/screenshots/clipboard.png) | Pin copied text and files, hide previews or pause capture. History stays in memory. |

Clipboard is opt-in. Pause capture before copying passwords. Docker uses your active context, which may be remote.

[Dependencies and testing](docs/dependencies.md) · Based on [OpsDeck by Nasif Naseef](https://github.com/nasif-naseef/opsdeck) · [MIT](LICENSE)
