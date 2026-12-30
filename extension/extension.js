// SPDX-License-Identifier: MIT
//
// OpsDeck: local system metrics, listening ports, SSH sessions, Docker
// containers, APT packages, Flatpak apps and clipboard history in a desktop window.
//
//   sources/*  fetch + parse + actions (no UI, unit tested under gjs)
//   lib/hub    polling, per-source state, settings reactions
//   ui/*       panel counters and the GTK window
//
// Every async resource hangs off a single Scope that disable() disposes first,
// so no timer or subprocess outlives the extension.

import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {missingTool} from './lib/availability.js';
import {Hub} from './lib/hub.js';
import {Scope} from './lib/scope.js';
import {scheduleUpdates} from './lib/updates.js';
import {AptSource} from './sources/apt.js';
import {ClipboardSource} from './sources/clipboard.js';
import {CpuSource} from './sources/cpu.js';
import {DockerSource} from './sources/docker.js';
import {FlatpakSource} from './sources/flatpak.js';
import {PortsSource} from './sources/ports.js';
import {SshSource} from './sources/ssh.js';
import {SystemSource} from './sources/system.js';
import {PanelCalendars} from './ui/calendar.js';
import {watchPanels} from './ui/panels.js';
import {WindowLauncher} from './ui/launcher.js';
import {OpsDeckIndicator} from './ui/indicator.js';

export default class OpsDeckExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._scope = new Scope();
        this._sources = {
            system: new SystemSource(this._scope),
            cpu: new CpuSource(this._scope),
            ports: new PortsSource(this._scope),
            ssh: new SshSource(this._scope),
            docker: new DockerSource(this._scope),
            apt: new AptSource(this._scope, this._settings),
            flatpak: new FlatpakSource(this._scope),
            clipboard: new ClipboardSource(this._settings, this._scope),
        };
        this._hub = new Hub(this._settings, this._scope, this._sources, missingTool);
        this._launcher = new WindowLauncher(this, this._hub);
        this._indicator = this._addIndicator(true);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._extras = new Map();
        this._calendars = new PanelCalendars(this._settings);
        this._stopWatchingPanels = watchPanels(panels => {
            this._syncPanels(panels);
            this._calendars.sync(panels);
        });
        this._spacingSignals = ['custom-status-spacing', 'status-padding'].map(key =>
            this._settings.connect(`changed::${key}`, () => this._syncSpacing()));
        this._syncSpacing();
        this._aptTreeSignal = this._settings.connect('changed::apt-tree', () =>
            this._hub.refresh('apt', {force: true}));
        this._hub.start();
        this._sources.system.watchDisks(() => this._hub.refreshVisibleDetails('system'));
        scheduleUpdates(this._settings, this, PACKAGE_VERSION, this._scope,
            message => Main.notify('OpsDeck', message));
    }

    _addIndicator(primary, compact = false) {
        return new OpsDeckIndicator({extension: this, settings: this._settings, hub: this._hub,
            launcher: this._launcher, primary, compact});
    }

    _syncPanels(panels) {
        for (const indicator of [...this._extras.values()])
            indicator.destroy();
        const main = [...panels].find(([, panel]) => panel === Main.panel)?.[0] ?? Main.layoutManager.primaryIndex;
        for (const monitor of Main.layoutManager.monitors) {
            if (monitor.index === main)
                continue;
            let panel = panels.get(monitor.index);
            let button = this._addIndicator(false, !panel);
            if (panel) {
                try {
                    panel.addToStatusArea(this.uuid, button);
                } catch {
                    button.destroy();
                    panel = null;
                    button = this._addIndicator(false, true);
                }
            }
            this._extras.set(monitor.index, button);
            button.connect('destroy', () => this._extras.delete(monitor.index));
            if (!panel) {
                // Stock GNOME has no secondary panel. Keep a single small
                // launcher at that screen's edge, hidden over fullscreen apps.
                const size = Main.panel.height || 32;
                button.container.add_style_class_name('opsdeck-monitor');
                button.container.set_size(size, size);
                button.container.set_position(monitor.x + monitor.width - size, monitor.y);
                Main.layoutManager.addChrome(button.container, {trackFullscreen: true});
            }
        }
    }

    // One scoped class also covers indicators added later. Removing it
    // restores theme padding without overwriting another extension's styles.
    _syncSpacing() {
        this._clearSpacing();
        if (!this._settings.get_boolean('custom-status-spacing'))
            return;
        this._spacingClass = `opsdeck-padding-${this._settings.get_int('status-padding')}`;
        Main.panel._rightBox.add_style_class_name(this._spacingClass);
    }

    _clearSpacing() {
        if (this._spacingClass)
            Main.panel._rightBox.remove_style_class_name(this._spacingClass);
        this._spacingClass = null;
    }

    disable() {
        // Cancel I/O and timers first so nothing calls back into torn-down UI.
        this._scope.dispose();
        this._stopWatchingPanels();
        this._calendars.destroy();
        this._calendars = null;
        for (const button of [...this._extras.values()])
            button.destroy();
        this._launcher.destroy();
        this._spacingSignals.forEach(id => this._settings.disconnect(id));
        this._settings.disconnect(this._aptTreeSignal);
        this._clearSpacing();
        this._indicator.destroy();
        this._hub.destroy();
        for (const source of Object.values(this._sources))
            source.destroy();

        this._indicator = null;
        this._hub = null;
        this._sources = null;
        this._scope = null;
        this._settings = null;
    }
}
