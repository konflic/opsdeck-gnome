// SPDX-License-Identifier: MIT
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Channel} from '../lib/channel.js';
import {SOURCE_IDS} from '../lib/hub.js';
import {spawnPiped} from '../lib/subprocess.js';

function errorInfo(e) {
    return e && {kind: e.kind, message: e.message, hint: e.hint};
}

// The Shell owns polling and clipboard history. Only the displayed module's
// data crosses the pipe, plus container mappings needed by the Ports view.
export class WindowLauncher {
    constructor(extension, hub) {
        this._extension = extension;
        this._hub = hub;
        this._changed = hub.connect('changed', id => this._update(id));
    }

    get window() {
        if (!this._process)
            return null;
        return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
            .find(w => w.get_pid() === this._pid && w.get_window_type() === Meta.WindowType.NORMAL &&
                w.get_title() === 'OpsDeck');
    }

    _present(win) {
        if (this._monitor >= 0 && this._monitor < Main.layoutManager.monitors.length &&
            win.get_monitor() !== this._monitor)
            win.move_to_monitor(this._monitor);
        Main.activateWindow(win);
    }

    open(tab = null, monitor = global.display.get_current_monitor()) {
        this._monitor = monitor;
        this._hub.syncAvailability();
        Main.overview.hide();
        if (!this._process) {
            const script = this._extension.dir.get_child('ui').get_child('main.js');
            try {
                const proc = spawnPiped(['gjs', '-m', script.get_path()], {
                    duplex: true,
                    onExit: success => {
                        if (this._process === proc)
                            this._pipe.close();
                        if (!success && !this._destroyed)
                            Main.notifyError('OpsDeck', 'The application window exited unexpectedly.');
                    },
                });
                this._process = proc;
                this._pid = proc.pid;
                this._mapId = global.window_manager.connect('map', (_wm, actor) => {
                    const win = actor.meta_window;
                    if (win?.get_pid() === this._pid && win.get_window_type() === Meta.WindowType.NORMAL) {
                        this._stopWatching();
                        this._present(win);
                    }
                });
                this._pipe = new Channel(proc.input, proc.output,
                    message => this._receive(message), () => this._clear(proc));
                for (const id of SOURCE_IDS)
                    this._update(id);
            } catch (e) {
                Main.notifyError('OpsDeck', e.message);
                return;
            }
        }
        this._pipe.send({type: 'present', tab});
        const window = this.window;
        if (window)
            this._present(window);
    }

    _stopWatching() {
        if (this._mapId)
            global.window_manager.disconnect(this._mapId);
        this._mapId = 0;
    }

    _clear(proc) {
        if (this._process !== proc)
            return;
        this._stopWatching();
        this._process = this._pipe = this._visible = null;
        this._hub.setVisible(null);
        this._hub.selectDetails('docker', null);
    }

    _update(id) {
        if (!this._pipe)
            return;
        const s = this._hub.state[id];
        const msg = {type: 'state', id, enabled: s.enabled, badge: this._hub.display(id)};
        if (this._visible === id) {
            msg.state = {...s, error: errorInfo(s.error), detailError: errorInfo(s.detailError),
                details: s.details instanceof Map ? [...s.details] : s.details};
        } else if (this._visible === 'ports' && id === 'docker') {
            msg.state = {data: s.data};
        }
        this._pipe.send(msg);
    }

    panelStatus() {
        const ext = this._extension;
        this._pipe?.send({type: 'panel', layoutVersion: 2, active: Boolean(ext._native), language: true,
            blocked: Boolean(global.dashToPanel), error: ext._panelError});
    }

    _receive({type, id, action, kind}) {
        if (type === 'panel') {
            this.panelStatus();
            return;
        }
        if (type === 'select' && id === null) {
            this._visible = null;
            this._hub.setVisible(null);
        } else if (type === 'select' && SOURCE_IDS.includes(id)) {
            this._visible = id;
            this._hub.setVisible(id);
            if (id === 'ports')
                this._update('docker');
            this._update(id);
        } else if (type === 'availability') {
            this._hub.syncAvailability();
        } else if (type === 'refresh' && SOURCE_IDS.includes(id)) {
            this._hub.syncAvailability();
            this._hub.refresh(id, {force: true});
        } else if (type === 'docker' && [null, 'images', 'volumes'].includes(kind)) {
            this._hub.selectDetails('docker', kind);
        } else if (type === 'clipboard' && this._hub.state.clipboard.enabled &&
            ['copy', 'remove', 'togglePin', 'toggleHidden', 'clear'].includes(action)) {
            this._hub.sources.clipboard[action](id);
        } else if (type === 'settings') {
            this._extension.openPreferences();
        }
    }

    destroy() {
        this._destroyed = true;
        this._hub.disconnect(this._changed);
        this._pipe?.close();
    }
}
