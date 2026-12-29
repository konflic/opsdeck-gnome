// SPDX-License-Identifier: MIT

import {formatDuration} from '../../lib/format.js';
import {formatBytes} from '../../lib/procfs.js';
import {sortedProcesses} from '../../sources/cpu.js';
import {button, copyButton, hbox, label} from '../widgets.js';
import {SourceView} from './base.js';

const PAGE_SIZE = 25;
const COLUMNS = {command: 'Name', pid: 'PID', user: 'User', cpu: 'CPU', rss: 'RAM'};
const STATE = {R: 'Running', S: 'Sleeping', D: 'Disk sleep', I: 'Idle',
    T: 'Stopped', t: 'Tracing stop', Z: 'Zombie', X: 'Dead'};

export class CpuView extends SourceView {
    constructor(ctx) {
        super(ctx, 'cpu', {searchHint: 'Name, PID or user'});
        this._page = 0;
        this._range = label('', 'opsdeck-meta');
        this.addToolbarButton(this._range);
        this._previous = this._pager(-1, 'go-previous-symbolic', 'Previous processes');
        this._next = this._pager(1, 'go-next-symbolic', 'Next processes');
    }

    _pager(delta, iconName, accessibleName) {
        const b = button({iconName, accessibleName, onClick: () => this._pageBy(delta)});
        this.addToolbarButton(b);
        return b;
    }

    _pageBy(delta) {
        this._page += delta;
        this._expanded.clear();
        this.ctx.scrollTop();
        this.render();
    }

    build(list, data) {
        const sort = this.ctx.settings.get_string('cpu-sort');
        if (this.query !== this._query || this._sort !== sort) {
            this._query = this.query;
            this._sort = sort;
            this._page = 0;
            this._expanded.clear();
            this.ctx.scrollTop();
        }
        const rows = sortedProcesses(data, this.query, sort);
        // Keep a process under the pointer while inspecting it, even when
        // live CPU usage changes its rank. Release it on collapse.
        const pinned = [];
        for (const key of this._expanded) {
            const index = rows.findIndex(p => p.key === key);
            if (index < 0)
                this._expanded.delete(key);
            else
                pinned.push({index: this._positions.get(key), row: rows.splice(index, 1)[0]});
        }
        for (const {index, row} of pinned.sort((a, b) => a.index - b.index))
            rows.splice(index, 0, row);
        this._page = Math.max(0, Math.min(this._page, Math.ceil(rows.length / PAGE_SIZE) - 1));
        const start = this._page * PAGE_SIZE;
        const page = rows.slice(start, start + PAGE_SIZE);
        this._positions = new Map(page.map((p, i) => [p.key, start + i]));
        this._range.text = rows.length ? `${start + 1}–${start + page.length} / ${rows.length}` : '0';
        for (const [b, enabled] of [[this._previous, start > 0], [this._next, start + page.length < rows.length]]) {
            b.reactive = b.can_focus = enabled;
            b[enabled ? 'remove_style_pseudo_class' : 'add_style_pseudo_class']('insensitive');
        }
        if (!rows.length) {
            this.emptyResult(list, 'system-run-symbolic', 'No processes');
            return;
        }
        const header = hbox({style_class: 'opsdeck-columns', x_expand: true});
        const [field, dir] = sort.split('-');
        for (const [key, name] of Object.entries(COLUMNS)) {
            const active = field === key;
            const desc = active ? dir !== 'desc' : key === 'cpu' || key === 'rss';
            const b = button({
                label: name + (active ? (dir === 'asc' ? ' ↑' : ' ↓') : ''),
                styleClass: `opsdeck-button opsdeck-column opsdeck-col-${key}`,
                accessibleName: `Sort by ${name} ${desc ? 'descending' : 'ascending'}`,
                onClick: () => {
                    this.ctx.settings.set_string('cpu-sort', `${key}-${desc ? 'desc' : 'asc'}`);
                    this.render();
                },
            });
            b.x_expand = key === 'command';
            if (active)
                b.add_style_pseudo_class('checked');
            header.add_child(b);
        }
        list.add_child(header);
        for (const p of page)
            list.add_child(this._row(p));
        if (rows.length > PAGE_SIZE) {
            const footer = hbox({style_class: 'opsdeck-toolbar'});
            footer.add_child(button({label: 'Previous', sensitive: this._previous.reactive, onClick: () => this._pageBy(-1)}));
            footer.add_child(label(this._range.text, 'opsdeck-meta', {x_expand: true}));
            footer.add_child(button({label: 'Next', sensitive: this._next.reactive, onClick: () => this._pageBy(1)}));
            list.add_child(footer);
        }
    }

    _row(p) {
        const summary = hbox({x_expand: true});
        const cpu = `${p.cpu.toFixed(1)}%`;
        summary.add_child(label(p.command, 'opsdeck-row-title', {x_expand: true}));
        summary.add_child(label(p.pid, 'opsdeck-meta opsdeck-col-pid'));
        summary.add_child(label(p.user, 'opsdeck-meta opsdeck-col-user'));
        summary.add_child(label(cpu, 'opsdeck-col-cpu'));
        summary.add_child(label(formatBytes(p.rss), 'opsdeck-meta opsdeck-col-rss'));
        return this.expandable(p.key, `${p.command} PID ${p.pid}`, summary, (details, actions) => {
            this.detail(details, 'Process', `${p.command} · PID ${p.pid} · Parent ${p.parent}`);
            this.detail(details, 'Owner', `${p.user} · UID ${p.uid}`);
            this.detail(details, 'State', `${STATE[p.state] ?? p.state} · ${p.threads} thread${p.threads === 1 ? '' : 's'}`);
            this.detail(details, 'Started', `${p.started} · ${p.seconds < 60 ? p.seconds + 's' : formatDuration(p.seconds * 1000)} ago`);
            this.detail(details, 'CPU', `${cpu} ${p.average ? 'lifetime average' : 'current'} · ${p.time} total`);
            this.detail(details, 'Memory', `${formatBytes(p.rss)} resident`);
            actions.add_child(copyButton(() => String(p.pid), 'Copy process ID', 'Copy PID'));
            actions.add_child(copyButton(() => p.command, 'Copy process name', 'Copy name'));
            if (p.own) {
                actions.add_child(this.actionButton({
                    key: `cpu:kill:${p.key}`, text: 'Kill', confirmText: 'Kill?', variant: 'danger',
                    accessibleName: `Kill ${p.command} (PID ${p.pid})`,
                    run: () => this.ctx.hub.sources.cpu.kill(p),
                }));
            }
        });
    }
}
