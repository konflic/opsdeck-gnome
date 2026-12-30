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
        this.resetIfChanged(sort);
        const rows = this._tree ? processTree(data, this.query, sort, this._collapsed, this._searchFolds)
            : this._flatRows(data, sort);
        if (!rows.length) {
            this.showRows(data, rows);
            this.emptyResult(list, 'opsdeck-cpu', 'No processes');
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
        this.showRows(data, rows);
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
            this.branchDetails(details, p);
            actions.append(copyButton(() => String(p.pid), 'Copy process ID', 'Copy PID'));
            actions.append(copyButton(() => p.command, 'Copy process name', 'Copy name'));
            const kill = this.actionButton({
                key: `cpu:kill:${p.key}`, text: 'Kill', confirmText: 'Kill?', variant: 'danger',
                accessibleName: `Kill ${p.command} (PID ${p.pid})`,
                run: () => this.ctx.hub.sources.cpu.kill(p),
            });
            kill.visible = false;
            actions.append(kill);
            this.loadDetails(p.key, details, p, (slot, info) => {
                kill.visible = info.own;
                this.detail(slot, 'Owner', `${p.user} · UID ${info.uid}`);
                this.detail(slot, 'State', `${STATE[info.state] ?? info.state} · ${info.threads} thread${info.threads === 1 ? '' : 's'}`);
                const age = info.seconds < 60 ? info.seconds + 's' : formatDuration(info.seconds * 1000);
                this.detail(slot, 'Started', `${info.started} · ${age} ago`);
                this.detail(slot, 'CPU', `${cpu} ${p.average ? 'lifetime average' : 'current'} · ${info.time} total`);
                this.detail(slot, 'Memory', `${formatBytes(p.rss)} resident`);
            });
        });
    }
}
