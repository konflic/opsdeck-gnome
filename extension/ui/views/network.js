// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {matchesQuery} from '../../lib/format.js';
import {formatBytes, formatRate} from '../../lib/procfs.js';
import {openUri, which} from '../../lib/subprocess.js';
import {fetchFirewall, fetchNetwork, filterSockets, firewallCommand, firewallNames} from '../../sources/network.js';
import {MAX_PACKETS, MAX_SECONDS, Recorder, recorderTool, SNAPLEN} from '../../sources/recorder.js';
import {banner, button, card, chip, clear, copyButton, emptyState, hbox, label, sparkline, vbox} from '../widgets.js';
import {SourceView} from './base.js';
import {CaptureViewer} from './capture.js';

const TABS = {
    Activity: 'Process, PID, state, IP, CIDR or port:443',
    Interfaces: 'Interface, address, route or DNS',
    Firewall: 'Find a rule or chain',
    Recorder: '',
    Viewer: '',
};

function paragraph(text, style = 'opsdeck-meta') {
    return label(text, style, {wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
        ellipsize: Pango.EllipsizeMode.NONE, selectable: true});
}

function rates(rate) {
    return rate ? `↓ ${formatRate(rate.rx)}   ↑ ${formatRate(rate.tx)}` : 'Sampling…';
}

export class NetworkView extends SourceView {
    constructor(ctx) {
        super(ctx, 'network', {searchHint: TABS.Activity});
        this._tab = 'Activity';
        this._recorder = new Recorder();
        const tabs = hbox({spacing: 4});
        this.actor.prepend(tabs);
        for (const name of Object.keys(TABS)) {
            const tab = button({label: name, styleClass: 'opsdeck-button opsdeck-column',
                onClick: () => this._select(name)});
            tab.hexpand = true;
            tabs.append(tab);
        }
        this._tabs = tabs;
        this._pause = button({label: 'Pause', onClick: () => {
            this._paused = !this._paused;
            if (this._paused)
                this._cancel();
            else
                this.refresh();
            this.render();
        }});
        this.addToolbarButton(this._pause);
        this._backend = Gtk.DropDown.new_from_strings(firewallNames);
        this._backend.selected = Math.max(0, firewallNames.findIndex(name => which(firewallCommand(name)[0])));
        this._backend.connect('notify::selected', () => this._reload());
        this.addToolbarButton(this._backend);
        this._filter = new Gtk.Entry({placeholder_text: 'Optional capture filter, e.g. tcp port 443'});
        this._device = Gtk.DropDown.new_from_strings(['any']);
        this._device.hexpand = true;
        this._inputs = vbox();
        const line = hbox();
        line.append(label('Interface'));
        line.append(this._device);
        this._inputs.append(line);
        this._inputs.append(this._filter);
        this._recording = hbox();
        this.actor.insert_child_after(this._recording, tabs);
        this._viewer = new CaptureViewer(ctx);
        this.actor.append(this._viewer.actor);
    }

    focusSearch() {
        if (this._tab === 'Viewer')
            this._viewer.focusSearch();
        else
            super.focusSearch();
    }

    _select(name) {
        if (name === this._tab)
            return;
        if (this._tab === 'Viewer')
            this._viewer.cancelDetails();
        this._tab = name;
        this._entry.placeholder_text = TABS[name];
        this.ctx.scrollTop();
        this._reload();
        this._entry.text = '';
    }

    _cancel() {
        this._timer = this.ctx.scope.clear(this._timer);
        this._request?.cancel();
        this._request = null;
    }

    cancelDetails() {
        super.cancelDetails();
        this._cancel();
        this._recorder.stop();
        this._viewer.cancelDetails();
        this._viewer.actor.visible = false;
        this._active = false;
        this._data = this._rows = this._history = null;
        this._expanded.clear();
        clear(this._list);
    }

    _reload() {
        this._cancel();
        this._paused = false;
        this._data = this._history = this._error = null;
        this._expanded.clear();
        this.refresh();
        this.render();
    }

    async refresh(admin = false) {
        if (!this._active || this._request)
            return;
        if (this._tab === 'Viewer')
            return this._viewer.refresh();
        this._timer = this.ctx.scope.clear(this._timer);
        const request = this._request = new Gio.Cancellable();
        const name = this._backend.selected_item.string;
        try {
            const data = this._tab === 'Firewall'
                ? {rules: await fetchFirewall(name, admin, request)}
                : await fetchNetwork(this._tab, this._data, request);
            if (request.is_cancelled())
                return;
            this._data = data;
            this._error = null;
            if (this._tab === 'Activity') {
                const live = new Set(data.sockets.map(r => r.key));
                for (const key of this._expanded) {
                    if (!live.has(key))
                        this._expanded.delete(key);
                }
                const samples = data.interfaces.filter(i => i.name !== 'lo' && i.rate);
                this._total = samples.length ? {
                    rx: samples.reduce((sum, i) => sum + i.rate.rx, 0),
                    tx: samples.reduce((sum, i) => sum + i.rate.tx, 0),
                } : null;
                if (this._total) {
                    this._history ??= [];
                    this._history.push(this._total);
                    if (this._history.length > 30)
                        this._history.shift();
                }
            }
            if (this._tab === 'Recorder' && !this._recorder.active) {
                const current = this._device.selected_item.string;
                const names = ['any', ...data.interfaces.map(i => i.name)];
                this._device.model = Gtk.StringList.new(names);
                this._device.selected = Math.max(0, names.indexOf(current));
            }
        } catch (e) {
            if (request.is_cancelled())
                return;
            this._error = e.message;
            this._data = null;
        }
        this._request = null;
        if (!this._paused && this._live)
            this._timer = this.ctx.scope.timeout(2000, () => this.refresh());
        this.render();
    }

    get _live() {
        return this._tab === 'Activity' || this._tab === 'Interfaces';
    }

    _renderList() {
        const enabled = this.ctx.hub.state.network.enabled;
        this._tabs.visible = enabled;
        if (!enabled) {
            this.cancelDetails();
            this._recording.visible = false;
            return super._renderList();
        }
        if (!this._active) {
            this._active = true;
            this._paused = false;
            this._error = null;
            this.refresh();
        }
        for (const tab of this._tabs) {
            if (tab.label === this._tab)
                tab.add_css_class('checked');
            else
                tab.remove_css_class('checked');
        }
        this._rows = null;
        this._viewer.actor.visible = this._tab === 'Viewer';
        this._toolbar.visible = this._tab !== 'Recorder' && !this._viewer.actor.visible;
        this._pause.visible = this._live;
        this._pause.sensitive = Boolean(this._data);
        this._pause.label = this._paused ? 'Resume' : 'Pause';
        this._backend.visible = this._tab === 'Firewall';
        this._recording.visible = this._recorder.active;
        clear(this._recording);
        if (this._recorder.active) {
            this._recording.append(label(this._recorder.status ?? `● Recording on ${this._device.selected_item.string}`, 'error', {hexpand: true}));
            this._recording.append(button({label: 'Stop recording', styleClass: 'destructive-action',
                onClick: () => this._recorder.stop()}));
        }
        if (this._tab === 'Viewer')
            return;
        const list = this._list;
        if (this._error) {
            list.append(paragraph(this._error, 'warning'));
            const name = this._backend.selected_item.string;
            const admin = this._tab === 'Firewall' && firewallCommand(name, true);
            if (admin) {
                const command = admin.slice(1).join(' ');
                list.append(paragraph(`Authorize a single read of the current rules with ${command}.`));
                list.append(button({label: 'Read as administrator…', sensitive: !this._request,
                    onClick: () => { this.refresh(true); this.render(); }}));
            }
            return;
        }
        if (!this._data) {
            list.append(emptyState({title: 'Loading…'}));
            return;
        }
        for (const error of this._data.errors ?? [])
            list.append(banner(error));
        if (this._tab === 'Activity')
            this._activity(list);
        else if (this._tab === 'Interfaces')
            this._interfaces(list);
        else if (this._tab === 'Firewall')
            this._lines(list, this._backend.selected_item.string, this._data.rules);
        else
            this._capture(list);
    }

    _activity(list) {
        const links = this._data.interfaces.some(i => i.name !== 'lo' && i.stats);
        const traffic = card('All links except loopback', links ? rates(this._total) : 'Unavailable');
        if (this._history?.length > 1)
            traffic.append(sparkline(['rx', 'tx'].map(key => this._history.map(rate => rate[key]))));
        list.append(traffic);
        const sockets = this._data.sockets;
        try {
            this._rows = filterSockets(sockets, this.query);
        } catch {
            list.append(banner('Enter a network in CIDR notation, such as 192.168.1.0/24.'));
            return;
        }
        const summary = hbox();
        summary.append(label(`${this._rows.length} of ${sockets.length} sockets · ${this._paused ? 'Paused' : 'Updates every 2 s'}`,
            'opsdeck-meta', {hexpand: true}));
        summary.append(copyButton(() => this._rows.map(r =>
            [r.proto, r.local, r.peer, r.state, r.process].join('\t')).join('\n'), 'Copy matching sockets'));
        list.append(summary);
        if (!this._rows.length)
            this.emptyResult(list, 'opsdeck-network', 'No visible TCP or UDP sockets');
        if (this._query !== this.query) {
            this._query = this.query;
            this._limit = 0;
        }
        this._loaded = 0;
        this.loadMore();
    }

    loadMore() {
        if (!this._rows || this._loaded >= this._rows.length)
            return;
        this._limit = this._loaded ? this._loaded + 40 : this._limit || 40;
        for (; this._loaded < Math.min(this._limit, this._rows.length); this._loaded++)
            this._list.append(this._socket(this._rows[this._loaded]));
    }

    _socket(row) {
        const line = hbox();
        const text = vbox({spacing: 3, hexpand: true});
        const title = hbox();
        title.append(label(row.process || 'Process unavailable', 'opsdeck-row-title', {hexpand: true}));
        if (row.rate && row.rate.rx + row.rate.tx > 0)
            title.append(label(rates(row.rate), 'opsdeck-meta opsdeck-pinned'));
        text.append(title);
        text.append(label(`${row.local}  ↔  ${row.peer}`, 'opsdeck-meta'));
        line.append(text);
        line.append(chip(row.proto.toUpperCase()));
        line.append(chip(row.state, row.state === 'ESTAB' ? 'in' : 'muted'));
        return this.expandable(row.key, row.local, line, (details, actions) => {
            this.detail(details, 'Local', row.local);
            this.detail(details, 'Peer', row.peer);
            this.detail(details, 'Owner', row.process);
            if (row.rate)
                this.detail(details, 'TCP rate', rates(row.rate));
            this.detail(details, 'Queues', `Receive ${row.recvQ} · Send ${row.sendQ}`);
            if (row.received || row.sent)
                this.detail(details, 'TCP totals', `↓ ${formatBytes(Number(row.received ?? 0))}  ↑ ${formatBytes(Number(row.sent ?? 0))}`);
            if (row.rtt)
                this.detail(details, 'Round trip', `${row.rtt} ms`);
            actions.append(copyButton(() => row.local, 'Copy local address', 'Copy local'));
            actions.append(copyButton(() => row.peer, 'Copy peer address', 'Copy peer'));
        });
    }

    _interfaces(list) {
        for (const i of this._data.interfaces) {
            if (!matchesQuery(this.query, i.name, i.mac, i.state, i.type, ...i.addresses))
                continue;
            const line = hbox();
            const text = vbox({spacing: 3, hexpand: true});
            text.append(label(`${i.name} · ${i.state}`, 'opsdeck-row-title'));
            text.append(label(i.addresses.join(' · ') || 'No IP address', 'opsdeck-meta'));
            line.append(text);
            line.append(label(i.stats ? rates(i.rate) : 'Unavailable', 'opsdeck-meta'));
            list.append(this.expandable(i.name, i.name, line, (details, actions) => {
                this.detail(details, 'Addresses', i.addresses.join(', '));
                this.detail(details, 'Link', [i.type, i.mac, `MTU ${i.mtu}`].filter(Boolean).join(' · '));
                if (i.stats) {
                    for (const [title, s] of [['Received', i.stats.rx], ['Sent', i.stats.tx]])
                        this.detail(details, title, `${formatBytes(s.bytes)} · ${s.packets} packets · ${s.errors} errors · ${s.dropped} dropped`);
                }
                actions.append(copyButton(() => i.addresses.join('\n'), 'Copy interface addresses', 'Copy addresses'));
            }));
        }
        this._lines(list, 'DNS · /etc/resolv.conf', this._data.dns);
        this._lines(list, 'Routes · IPv4 and IPv6', this._data.routes);
        if (!list.get_first_child())
            this.emptyResult(list, 'opsdeck-network', 'No interfaces');
    }

    _lines(list, title, text) {
        const lines = (text || '').split('\n').filter(l => l && matchesQuery(this.query, l));
        if (!lines.length) {
            if (this._tab === 'Firewall')
                this.emptyResult(list, 'opsdeck-network', 'No rules returned');
            return;
        }
        const box = card(title, `${lines.length} lines`);
        box.append(paragraph(lines.join('\n'), 'monospace'));
        list.append(box);
    }

    _capture(list) {
        const tool = recorderTool();
        this._inputs.sensitive = !this._recorder.active;
        list.append(this._inputs);
        if (this._captureError)
            list.append(paragraph(this._captureError, 'warning'));
        const box = card('Packet recorder', tool || 'Unavailable');
        box.append(paragraph('If capture access is denied, GNOME may ask you to authorize this recording with tcpdump.'));
        box.append(paragraph('Use a pcap filter such as “net 192.168.1.0/24 and tcp” or “udp port 53”. A blank filter records all traffic on the selected interface.'));
        box.append(paragraph(`Saves up to ${SNAPLEN} bytes per packet, including potentially sensitive data. Stops after ${MAX_SECONDS / 60} minutes, ${MAX_PACKETS.toLocaleString()} packets or when you leave Network.`));
        if (!tool)
            box.append(banner('Recording requires dumpcap or tcpdump with capture access.'));
        else if (!this._recorder.active)
            box.append(button({label: 'Start recording', styleClass: 'suggested-action', onClick: () => this._record()}));
        list.append(box);
        const path = this._recorder.active && !this._recorder.status ? this._recorder.path : this._saved;
        if (path) {
            const file = Gio.File.new_for_path(path);
            list.append(paragraph(path));
            if (this._saved)
                list.append(button({label: 'View capture', onClick: () => {
                    this._select('Viewer');
                    this._viewer.open(file);
                }}));
            list.append(button({label: 'Open captures folder', onClick: async () => {
                const result = await openUri(file.get_parent().get_uri());
                if (!result.ok)
                    this.ctx.toast(result.message);
            }}));
        }
    }

    async _record() {
        this._saved = this._captureError = null;
        const done = this._recorder.record(this._device.selected_item.string, this._filter.text, () => {
            if (this._active)
                this.render();
        });
        this.render();
        try {
            this._saved = await done;
        } catch (e) {
            this._captureError = e.message;
        }
        if (this._active) {
            this.render();
            if (this._tab !== 'Recorder')
                this.ctx.toast(this._saved ? 'Capture saved. See Recorder for the file.' : 'Capture failed. See Recorder for details.');
        }
    }
}
