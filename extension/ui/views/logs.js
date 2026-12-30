// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {SOURCES} from '../../sources/logs.js';
import {LogWindow} from '../logWindow.js';
import {button, chip, clear, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

const ICONS = ['logs', 'system', 'files', 'drive', 'modules', 'settings', 'ports', 'lock', 'compact', 'docker', 'apt'];

export class LogsView extends SourceView {
    constructor(ctx) {
        super(ctx, 'logs');
        this.windows = new Map();
        this._rows = new Map();
        this._toolbar.append(label('This boot · Up to 50 latest entries per source', 'opsdeck-meta', {hexpand: true}));
    }

    render() {
        if (!this.ctx.hub.state.logs.enabled) {
            this.cancelDetails();
            super.render();
        } else if (!this._rows.size) {
            this._toolbar.visible = true;
            clear(this._list);
            Object.keys(SOURCES).forEach((source, i) => this._addRow(source, ICONS[i]));
            this.refresh();
        }
    }

    _addRow(source, icon) {
        const row = hbox({css_classes: ['opsdeck-row', 'log-source']});
        row.append(new Gtk.Image({icon_name: `opsdeck-${icon}`, pixel_size: 22}));
        const info = vbox({spacing: 2, hexpand: true});
        info.append(label(source, 'opsdeck-row-title'));
        const activity = label('Reading journal…', 'opsdeck-meta');
        info.append(activity);
        row.append(info);
        const warnings = chip('', 'warnings');
        const errors = chip('', 'errors');
        warnings.visible = errors.visible = false;
        row.append(warnings);
        row.append(errors);
        row.append(button({label: 'Open', accessibleName: `Open ${source} in a separate window`,
            onClick: () => this.open(source)}));
        this._rows.set(source, {activity, warnings, errors});
        this._list.append(row);
    }

    refresh() {
        this._request?.cancel();
        const request = new Gio.Cancellable();
        this._request = request;
        const queue = [...this._rows];
        const worker = async () => {
            while (queue.length && !request.is_cancelled()) {
                const [source, {activity, warnings, errors}] = queue.shift();
                try {
                    // eslint-disable-next-line no-await-in-loop -- limit concurrent journal readers
                    const data = await this.ctx.hub.sources.logs.summary(source, request);
                    if (request.is_cancelled() || !data)
                        return;
                    const {count, last} = data;
                    activity.label = count
                        ? `${count} ${count === 1 ? 'entry' : 'entries'} · Last at ${last}`
                        : data.paused ? 'No recent matches' : 'No entries this boot';
                    warnings.label = `${data.warnings} ${data.warnings === 1 ? 'warning' : 'warnings'}`;
                    errors.label = `${data.errors} ${data.errors === 1 ? 'error' : 'errors'}`;
                    warnings.visible = data.warnings > 0;
                    errors.visible = data.errors > 0;
                } catch {
                    if (!request.is_cancelled()) {
                        activity.label = 'Summary unavailable';
                        warnings.visible = errors.visible = false;
                    }
                }
            }
        };
        return Promise.all([worker(), worker()]);
    }

    open(source) {
        if (!this.windows.has(source)) {
            const stream = new LogWindow(this.ctx.window, this.ctx.hub.sources.logs, source, () => {
                this.windows.delete(source);
                if (!this.windows.size && !this.ctx.window.visible)
                    this.ctx.window.close();
            });
            this.windows.set(source, stream);
        }
        this.windows.get(source).window.present();
    }

    closeAll() {
        for (const stream of this.windows.values())
            stream.window.close();
    }

    cancelDetails() {
        this._request?.cancel();
        this._rows.clear();
        clear(this._list);
    }
}
