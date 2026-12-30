// SPDX-License-Identifier: MIT

import {hostPortIndex} from '../../sources/docker.js';
import {describePort, matchesPort, visiblePorts} from '../../sources/ports.js';
import {formatEndpoint} from '../../lib/sockets.js';
import {matchesQuery} from '../../lib/format.js';
import {chip, copyButton, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

const MAX_ROWS = 60;

export class PortsView extends SourceView {
    constructor(ctx) {
        super(ctx, 'ports', {searchHint: 'Filter by port, process, PID or container'});
        this.addToolbarButton(copyButton(() => this._visible.map(describePort).join('\n'), 'Copy visible ports'));
        this._visible = [];
    }

    build(list, entries) {
        // Docker publishes ports through root-owned docker-proxy (or nftables),
        // which ss can't attribute; label them with the owning container.
        this._containers = hostPortIndex(this.ctx.hub.state.docker.data);
        const shown = visiblePorts(entries, this.ctx.settings);
        this._visible = shown.filter(e => matchesPort(e, this.query) ||
            matchesQuery(this.query, this._container(e)?.name));

        const hidden = entries.length - shown.length;
        if (hidden)
            list.append(label(`${hidden} hidden by range/UDP settings`, 'opsdeck-note'));

        this.renderFiltered(list, this._visible, e => this._row(e), {
            maxRows: MAX_ROWS,
            emptyIcon: 'opsdeck-ports',
            emptyTitle: 'No listening ports',
        });
    }

    _row(e) {
        const row = hbox({hexpand: true});
        row.append(label(`${e.port}`, 'opsdeck-port'));

        const info = vbox({hexpand: true, css_classes: ['opsdeck-row-info']});
        const proc = e.processes[0];
        const container = this._container(e);
        const title = hbox();
        if (container) {
            title.append(label(container.name, 'opsdeck-row-title'));
            title.append(chip('docker', 'in'));
        } else {
            // ss only reveals processes we may inspect; others belong to root/system users.
            title.append(label(proc ? proc.name : 'system process',
                proc ? 'opsdeck-row-title' : 'opsdeck-row-title opsdeck-dim'));
        }
        title.append(chip(e.proto.toUpperCase()));
        if (e.localOnly)
            title.append(chip('local', 'muted'));
        if (proc?.name === 'ssh')
            title.append(chip('tunnel', 'out'));
        info.append(title);
        const pids = e.processes.map(p => p.pid).join(', ');
        info.append(label([
            container && `→ container port ${container.containerPort}`,
            pids && `PID ${pids}`,
            e.hosts.join(' '),
        ].filter(Boolean).join(' · '), 'opsdeck-meta'));
        row.append(info);

        const id = `${e.proto.toUpperCase()} ${e.port}`;
        const key = `${id}/${pids}/${proc?.name ?? ''}`;
        return this.expandable(key, id, row, (details, actions) => {
            this.detail(details, 'Bound to', e.hosts.map(h => formatEndpoint(h, e.port)).join(', '));
            this.detail(details, 'Scope', e.localOnly ? 'Loopback only' : 'Includes non-loopback addresses');
            this.detail(details, 'Processes', e.processes.map(p => `${p.name} (PID ${p.pid})`).join(', ') || 'Unknown');
            if (container)
                this.detail(details, 'Docker', `${container.name} → ${container.containerPort}/${e.proto}`);
            actions.append(copyButton(() => String(e.port), `Copy port ${e.port}`, 'Copy port'));
            actions.append(copyButton(() => describePort(e), `Copy port ${e.port} details`, 'Copy details'));
            if (e.proto === 'tcp')
                actions.append(this.openUrlButton(`http://localhost:${e.port}`, `Open localhost:${e.port} in browser`));
            if (e.processes.length === 1) {
                this.loadDetails(key, actions, proc, (slot, own) => {
                    if (own) {
                        slot.append(this.actionButton({
                            key: `ports:kill:${proc.pid}`, text: 'Kill', confirmText: 'Kill?',
                            variant: 'danger', accessibleName: `Kill ${proc.name} (PID ${proc.pid})`,
                            run: () => this.ctx.hub.sources.ports.kill(proc),
                        }));
                    }
                });
            }
        });
    }

    /** Container publishing this port, unless a visible non-docker process owns it. */
    _container(e) {
        const c = this._containers?.get(`${e.proto}/${e.port}`);
        if (!c)
            return null;
        const proc = e.processes[0];
        return !proc || proc.name === 'docker-proxy' ? c : null;
    }
}
