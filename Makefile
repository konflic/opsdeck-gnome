UUID := $(shell python3 -c 'import json;print(json.load(open("extension/metadata.json"))["uuid"])')
ZIP  := dist/$(UUID).shell-extension.zip
DATA_HOME := $(or $(XDG_DATA_HOME),$(HOME)/.local/share)
SRCS := $(shell find extension -type f ! -name gschemas.compiled)

.PHONY: all lint test pack install install-icons uninstall smoke screenshots prefs log clean

all: lint test pack

lint:
	npx eslint extension tests scripts eslint.config.js

test: pack test-kubernetes
	python3 -IB tests/updates.py
	python3 -IB tests/themes.py
	GSETTINGS_BACKEND=memory gjs -m tests/appearance.js
	python3 -IB tests/ssh_files.py
	gjs -m tests/run.js
	python3 -IB tests/capture.py
	python3 -IB tests/disk.py
	/usr/bin/python3 -IB tests/notes.py
	gjs -m tests/network.js
	gjs -m tests/logs.js
	gjs -m tests/autostart.js
	gjs -m tests/icons.js
	timeout 10s gjs -m tests/channel.js
	@# Terminal fallback, against fake launchers on a sandboxed PATH.
	@set -e; d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	printf '#!/bin/sh\necho "xdg-terminal-exec $$*" >> "%s/log"\nexit 1\n' "$$d" > "$$d/xdg-terminal-exec"; \
	printf '#!/bin/sh\necho "ptyxis $$*" >> "%s/log"\nexit 0\n' "$$d" > "$$d/ptyxis"; \
	chmod +x "$$d"/*; OPSDECK_LAUNCH_LOG="$$d/log" PATH="$$d" "$$(command -v gjs)" -m tests/launcher.js
	glib-compile-schemas --strict --dry-run extension/schemas

pack: $(ZIP)

$(ZIP): $(SRCS) scripts/pack.sh
	sh scripts/pack.sh dist

install-icons:
	gjs -m scripts/icons.js install "$(DATA_HOME)"

install: pack install-icons
	gnome-extensions install --force $(ZIP)
	@echo "Installed $(UUID). On Wayland, log out and back in, then: gnome-extensions enable $(UUID)"

uninstall:
	gnome-extensions uninstall $(UUID)
	gjs -m scripts/icons.js uninstall "$(DATA_HOME)"

smoke: pack
	scripts/smoke-test.sh $(ZIP)

screenshots: pack
	scripts/screenshots.sh $(ZIP)

prefs:
	gnome-extensions prefs $(UUID)

.PHONY: test-prefs-window
test-prefs-window:
	@set -e; d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	cp -R extension "$$d/"; glib-compile-schemas --strict "$$d/extension/schemas"; \
	HOME="$$d" XDG_RUNTIME_DIR="$$d" GSETTINGS_BACKEND=memory GDK_BACKEND=x11 GTK_A11Y=none \
	GI_TYPELIB_PATH=/usr/lib/gnome-shell/girepository-1.0 LD_LIBRARY_PATH=/usr/lib/gnome-shell \
	G_DEBUG=fatal-criticals GSK_RENDERER=cairo timeout 15s xvfb-run -a gjs -m tests/prefs-window.js "$$d/extension"

log:
	journalctl --user -f -o cat /usr/bin/gnome-shell | grep -i --line-buffered opsdeck

clean:
	rm -rf dist

.PHONY: test-ssh-window
test-ssh-window:
	@set -e; d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	mkdir -m 700 "$$d/.ssh"; \
	ssh-keygen -q -t ed25519 -N '' -f "$$d/.ssh/lab"; \
	printf '#!/bin/sh\necho "$$*" > "$$HOME/log"\n' > "$$d/xdg-terminal-exec"; \
	chmod +x "$$d/xdg-terminal-exec"; \
	HOME="$$d" OPSDECK_SSH_TEST="$$d" PATH="$$d:$$PATH" GDK_BACKEND=x11 GTK_A11Y=none \
	GIO_USE_VFS=local GSETTINGS_BACKEND=memory XDG_RUNTIME_DIR="$$d" DBUS_SESSION_BUS_ADDRESS=disabled: \
	timeout 25s xvfb-run -a gjs -m tests/ssh-window.js

.PHONY: test-appearance-window
test-appearance-window:
	@set -e; d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	glib-compile-schemas --targetdir="$$d" extension/schemas; \
	HOME="$$d" OPSDECK_APPEARANCE_TEST="$$d" XDG_DATA_HOME="$$d/data" XDG_CONFIG_HOME="$$d/config" \
	XDG_CACHE_HOME="$$d/cache" XDG_RUNTIME_DIR="$$d" GSETTINGS_SCHEMA_DIR="$$d" GSETTINGS_BACKEND=memory \
	GDK_BACKEND=x11 GTK_A11Y=none GIO_USE_VFS=local DBUS_SESSION_BUS_ADDRESS=disabled: \
	timeout 30s xvfb-run -a gjs -m tests/appearance-window.js

.PHONY: test-kubernetes test-kubernetes-window
test-kubernetes-window: KUBE_DISPLAY = xvfb-run -a
test-kubernetes test-kubernetes-window:
	@set -e; d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	glib-compile-schemas --targetdir="$$d" extension/schemas; \
	install -m 755 tests/fixtures/kubectl "$$d/kubectl"; \
	install -m 755 tests/fixtures/kube-terminal "$$d/xdg-terminal-exec"; \
	printf '#!/bin/sh\n[ "$$1" = open ] && [ "$$#" = 2 ] || exit 1\necho "$$2" > "$$HOME/folder"\n' > "$$d/gio"; \
	chmod +x "$$d/gio"; \
	SHELL=/bin/bash KUBECONFIG="$$d/original" \
	HOME="$$d" OPSDECK_KUBE_TEST="$$d" PATH="$$d:$$PATH" XDG_DATA_HOME="$$d/data" \
	XDG_CACHE_HOME="$$d/cache" XDG_RUNTIME_DIR="$$d" GSETTINGS_SCHEMA_DIR="$$d" GSETTINGS_BACKEND=memory \
	GDK_BACKEND=x11 GTK_A11Y=none GIO_USE_VFS=local DBUS_SESSION_BUS_ADDRESS=disabled: \
	timeout 30s $(KUBE_DISPLAY) gjs -m tests/kubernetes.js $@

.PHONY: test-network-window
test-network-window:
	@set -e; d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	for name in ss ip dumpcap tcpdump nft iptables-save; do install -m 755 tests/fixtures/network "$$d/$$name"; done; \
	HOME="$$d" OPSDECK_NETWORK_TEST="$$d" PATH="$$d:$$PATH" XDG_DATA_HOME="$$d/data" \
	XDG_CACHE_HOME="$$d/cache" XDG_RUNTIME_DIR="$$d" GSETTINGS_BACKEND=memory \
	GDK_BACKEND=x11 GTK_A11Y=none GIO_USE_VFS=local DBUS_SESSION_BUS_ADDRESS=disabled: \
	G_DEBUG=fatal-criticals GSK_RENDERER=cairo timeout 20s xvfb-run -a gjs -m tests/network-window.js

.PHONY: test-disk-window
test-disk-window:
	@set -e; d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	cp -R extension "$$d/"; mkdir "$$d/tests"; cp tests/disk-window.js "$$d/tests/"; \
	mv "$$d/extension/sources/disk.py" "$$d/extension/sources/worker.py"; \
	cp tests/fixtures/disk.py "$$d/extension/sources/"; \
	HOME="$$d" OPSDECK_DISK_TEST="$$d" XDG_RUNTIME_DIR="$$d" GSETTINGS_BACKEND=memory \
	GDK_BACKEND=x11 GTK_A11Y=none GIO_USE_VFS=local DBUS_SESSION_BUS_ADDRESS=disabled: \
	G_DEBUG=fatal-criticals GSK_RENDERER=cairo timeout 15s xvfb-run -a gjs -m "$$d/tests/disk-window.js"
