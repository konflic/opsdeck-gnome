// SPDX-License-Identifier: MIT
//
// OpsDeck: local system metrics, listening ports, SSH sessions, Docker
// containers and clipboard history in one GNOME Shell top-bar menu.
//
//   sources/*  fetch + parse + actions (no UI, unit tested under gjs)
//   lib/hub    polling, per-source state, settings reactions
//   ui/*       indicator counters and the dropdown deck
//
// Every async resource hangs off a single Scope that disable() disposes first,
// so no timer or subprocess outlives the extension.

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Hub} from './lib/hub.js';
import {Scope} from './lib/scope.js';
import {ClipboardSource} from './sources/clipboard.js';
import {CpuSource} from './sources/cpu.js';
import {DockerSource} from './sources/docker.js';
import {PortsSource} from './sources/ports.js';
import {SshSource} from './sources/ssh.js';
import {SystemSource} from './sources/system.js';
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
            clipboard: new ClipboardSource(this._settings, this._scope),
        };
        this._hub = new Hub(this._settings, this._scope, this._sources);
        this._indicator = new OpsDeckIndicator({
            extension: this,
            settings: this._settings,
            hub: this._hub,
            scope: this._scope,
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._spacingSignals = ['custom-status-spacing', 'status-padding'].map(key =>
            this._settings.connect(`changed::${key}`, () => this._syncSpacing()));
        this._syncSpacing();
        this._hub.start();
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
        this._spacingSignals.forEach(id => this._settings.disconnect(id));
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
