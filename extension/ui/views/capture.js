// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {formatBytes} from '../../lib/procfs.js';
import {filterCapture, readCapture} from '../../sources/network.js';
import {banner, button, chip, copyButton, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

const PAGE = 40;

function summary(row) {
    if (row.method) {
        const status = row.status || 'No response';
        const duration = row.duration === null ? '' : `${row.duration} ms`;
        return {title: `${row.method} ${row.url}`, badge: String(status),
            variant: row.status >= 400 || !row.status ? 'errors' : 'in',
            meta: [duration, row.mime, formatBytes(row.size)]};
    }
    return {title: row.src ? `${row.src}  →  ${row.dst}` : row.link, badge: row.proto,
        meta: [row.time, row.flags, formatBytes(row.size)]};
}

function bytePreview(hex) {
    const bytes = hex.match(/../g);
    const lines = [];
    for (let i = 0; i < bytes.length; i += 8) {
        const group = bytes.slice(i, i + 8);
        const ascii = group.map(b => String.fromCharCode(parseInt(b, 16))).join('').replace(/[^ -~]/g, '.');
        lines.push(`${i.toString(16).padStart(4, '0')}   ${group.join(' ').padEnd(23)}   ${ascii}`);
    }
    return lines.join('\n');
}

export class CaptureViewer extends SourceView {
    constructor(ctx) {
        super(ctx, 'network', {searchHint: 'Filter packets or requests'});
        this.actor.remove_css_class('opsdeck-view');
        this.addToolbarButton(button({label: 'Open file…', onClick: () => this._choose()}));
        this.addToolbarButton(button({label: 'Close', onClick: () => this.open(null)}));
        this.render();
    }

    _choose() {
        const chooser = this._chooser = new Gtk.FileChooserNative({title: 'Open network capture',
            transient_for: this.ctx.window, modal: true, action: Gtk.FileChooserAction.OPEN});
        const filter = new Gtk.FileFilter({name: 'Network captures'});
        for (const suffix of ['pcap', 'pcapng', 'cap', 'har'])
            filter.add_suffix(suffix);
        chooser.add_filter(filter);
        const all = new Gtk.FileFilter({name: 'All files'});
        all.add_pattern('*');
        chooser.add_filter(all);
        chooser.connect('response', (_dialog, response) => {
            const file = chooser.get_file();
            chooser.destroy();
            this._chooser = null;
            if (response === Gtk.ResponseType.ACCEPT) {
                if (file?.get_path())
                    this.open(file);
                else
                    this.ctx.toast('Choose a local file.');
            }
        });
        chooser.show();
    }

    cancelDetails() {
        super.cancelDetails();
        this._chooser?.destroy();
        this._chooser = null;
        if (this._file)
            this.open(null);
    }

    open(file) {
        this._request?.cancel();
        this._request = this._data = null;
        this._file = file;
        this._query = '';
        this._expanded.clear();
        this._entry.text = '';
        this.ctx.scrollTop();
        if (file)
            this.refresh();
        else
            this.render();
    }

    async refresh() {
        if (!this._file || this._request)
            return;
        const request = this._request = new Gio.Cancellable();
        this._data = null;
        this._expanded.clear();
        this._page = 0;
        this.render();
        let data;
        try {
            data = await readCapture(this._file, request);
        } catch (e) {
            data = {error: e.message};
        }
        if (request.is_cancelled())
            return;
        this._request = null;
        this._data = data;
        this.render();
    }

    _renderList() {
        const list = this._list;
        this._toolbar.visible = Boolean(this._file);
        this._entry.visible = Boolean(this._data?.rows);
        if (!this._file) {
            list.append(emptyState({iconName: 'opsdeck-files', title: 'Open a network capture',
                hint: 'Choose a local PCAP, PCAPNG or HAR file up to 32 MiB.',
                actionLabel: 'Open file…', onAction: () => this._choose()}));
            return;
        }
        const file = hbox();
        file.append(label(this._file.get_basename(), 'opsdeck-row-title',
            {hexpand: true, tooltip_text: this._file.get_path()}));
        list.append(file);
        if (!this._data) {
            list.append(emptyState({title: 'Reading capture…'}));
            return;
        }
        if (this._data.error) {
            list.append(banner(this._data.error));
            return;
        }
        const {format, rows, limited} = this._data;
        const har = format === 'HAR';
        file.append(chip(format));
        this._entry.placeholder_text = har ? 'Method, URL or status:404' : 'Protocol, IP, flag or port:443';
        if (limited)
            list.append(banner('Showing only the first 50,000 entries.'));
        if (this._query !== this.query) {
            this._query = this.query;
            this._page = 0;
        }
        const matches = filterCapture(rows, this.query);
        const noun = har ? 'requests' : 'packets';
        if (!matches.length) {
            this.emptyResult(list, 'opsdeck-network', `No ${noun} in this file`);
            return;
        }
        const start = this._page * PAGE;
        const end = Math.min(start + PAGE, matches.length);
        const count = matches.length > PAGE ? `${start + 1}–${end} of ${matches.length}` :
            `${matches.length} of ${rows.length}`;
        list.append(this._navigation(`${count} ${noun}`, start, end, matches.length));
        for (const row of matches.slice(start, end))
            list.append(this._row(row));
        if (matches.length > PAGE)
            list.append(this._navigation('', start, end, matches.length));
    }

    _navigation(text, start, end, total) {
        const nav = hbox();
        nav.append(label(text, 'opsdeck-meta', {hexpand: true}));
        if (total > PAGE) {
            const turn = delta => {
                this._page += delta;
                this.ctx.scrollTop();
                this.render();
            };
            nav.append(button({label: 'Previous', sensitive: start > 0, onClick: () => turn(-1)}));
            nav.append(button({label: 'Next', sensitive: end < total, onClick: () => turn(1)}));
        }
        return nav;
    }

    _row(row) {
        const {title, badge, variant, meta} = summary(row);
        const line = hbox();
        line.append(label(`#${row.number}`, 'opsdeck-meta'));
        const info = vbox({spacing: 3, hexpand: true});
        info.append(label(title, 'opsdeck-row-title'));
        info.append(label(meta.filter(Boolean).join(' · '), 'opsdeck-meta'));
        line.append(info);
        line.append(chip(badge, variant));
        return this.expandable(row.number, title, line, (details, actions) => {
            this.detail(details, 'Time', row.time);
            if (row.method) {
                this.detail(details, 'Request', title);
                this.detail(details, 'Response', [badge, row.version, row.mime].filter(Boolean).join(' · '));
                this.detail(details, 'Server', row.server);
                const phases = Object.entries(row.timings).filter(([, value]) => value !== null);
                this.detail(details, 'Timing', phases.map(([key, value]) => `${key} ${value} ms`).join(' · '));
                details.append(label('URL credentials, queries, fragments, headers and bodies omitted.',
                    'opsdeck-note', {wrap: true, ellipsize: Pango.EllipsizeMode.NONE}));
            } else {
                this.detail(details, 'Link', row.link);
                this.detail(details, 'Source', row.src);
                this.detail(details, 'Destination', row.dst);
                this.detail(details, 'TCP flags', row.flags);
                this.detail(details, 'Length', `${row.captured} of ${row.size} bytes captured`);
                if (row.hex) {
                    details.append(label(`First ${row.hex.length / 2} bytes · May contain sensitive data`, 'opsdeck-note'));
                    details.append(label(bytePreview(row.hex), 'monospace', {selectable: true}));
                }
            }
            actions.append(copyButton(() => [badge, title, ...meta].filter(Boolean).join('\t'),
                'Copy summary', 'Copy summary'));
        });
    }
}
