// SPDX-License-Identifier: MIT

import {formatDuration} from '../../lib/format.js';
import {formatBytes} from '../../lib/procfs.js';
import {processTree, sortedProcesses} from '../../sources/cpu.js';
import {button, copyButton, hbox, label} from '../widgets.js';
import {TreeView} from './tree.js';

const COLUMNS = {command: 'Name', pid: 'PID', user: 'User', cpu: 'CPU', rss: 'RAM'};
const STATE = {R: 'Running', S: 'Sleeping', D: 'Disk sleep', I: 'Idle',
    T: 'Stopped', t: 'Tracing stop', Z: 'Zombie', X: 'Dead'};

export class CpuView extends TreeView {
    constructor(ctx) {
        super(ctx, 'cpu', {searchHint: 'Name, PID or user'});
    }

    build(list, data) {
        const sort = this.ctx.settings.get_string('cpu-sort');
        this.resetPage(sort);
        const rows = this._tree ? processTree(data, this.query, sort, this._collapsed)
            : this._flatRows(data, sort);
        const page = this.pageRows(data, rows);
        if (!rows.length) {
            this.emptyResult(list, 'system-run-symbolic', 'No processes');
            return;
        }
        const header = hbox({css_classes: ['opsdeck-columns'], hexpand: true});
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
            b.hexpand = key === 'command';
            if (active)
                b.add_css_class('checked');
            header.append(b);
        }
        list.append(header);
        this.appendPage(list, page, rows.length);
    }

    _flatRows(data, sort) {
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
        return rows;
    }

    _row(p) {
        const summary = hbox({hexpand: true});
        const cpu = `${p.cpu.toFixed(1)}%`;
        summary.append(label(p.command, 'opsdeck-row-title', {hexpand: true}));
        summary.append(label(p.pid, 'opsdeck-meta opsdeck-col-pid'));
        summary.append(label(p.user, 'opsdeck-meta opsdeck-col-user'));
        summary.append(label(cpu, 'opsdeck-col-cpu'));
        summary.append(label(formatBytes(p.rss), 'opsdeck-meta opsdeck-col-rss'));
        return this.expandable(p.key, `${p.command} PID ${p.pid}`, summary, (details, actions) => {
            this.detail(details, 'Process', `${p.command} · PID ${p.pid} · Parent ${p.parent}`);
            if (p.childCount)
                this.detail(details, 'Children', String(p.childCount));
            this.detail(details, 'Owner', `${p.user} · UID ${p.uid}`);
            this.detail(details, 'State', `${STATE[p.state] ?? p.state} · ${p.threads} thread${p.threads === 1 ? '' : 's'}`);
            this.detail(details, 'Started', `${p.started} · ${p.seconds < 60 ? p.seconds + 's' : formatDuration(p.seconds * 1000)} ago`);
            this.detail(details, 'CPU', `${cpu} ${p.average ? 'lifetime average' : 'current'} · ${p.time} total`);
            this.detail(details, 'Memory', `${formatBytes(p.rss)} resident`);
            actions.append(copyButton(() => String(p.pid), 'Copy process ID', 'Copy PID'));
            actions.append(copyButton(() => p.command, 'Copy process name', 'Copy name'));
            if (p.own) {
                actions.append(this.actionButton({
                    key: `cpu:kill:${p.key}`, text: 'Kill', confirmText: 'Kill?', variant: 'danger',
                    accessibleName: `Kill ${p.command} (PID ${p.pid})`,
                    run: () => this.ctx.hub.sources.cpu.kill(p),
                }));
            }
        }, this._tree ? this._branch(p) : null);
    }
}
