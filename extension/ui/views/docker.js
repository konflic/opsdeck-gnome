// SPDX-License-Identifier: MIT

import {matchesQuery} from '../../lib/format.js';
import {matchesContainer} from '../../sources/docker.js';
import {button, copyButton, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

const PAGE_SIZE = 40;
const SECTIONS = {
    containers: ['Containers', 'Name, image, project or port'],
    images: ['Images', 'Repository, tag, digest or ID'],
    volumes: ['Volumes', 'Name, driver, scope or project'],
};

export class DockerView extends SourceView {
    constructor(ctx) {
        super(ctx, 'docker', {searchHint: SECTIONS.containers[1]});
        this._sections = hbox({css_classes: ['opsdeck-toolbar'], hexpand: true});
        this.actor.prepend(this._sections);
        this._count = label('', 'opsdeck-meta');
        this.addToolbarButton(this._count);
        this._buttons = {};
        for (const [key, [title]] of Object.entries(SECTIONS)) {
            const b = button({label: title, accessibleName: `Docker ${title}`,
                styleClass: 'opsdeck-button opsdeck-column', onClick: () => this._select(key)});
            b.hexpand = true;
            this._sections.append(b);
            this._buttons[key] = b;
        }
    }

    _select(key) {
        const kind = key === 'containers' ? null : key;
        if (kind === this.ctx.hub.state.docker.detailKind)
            return;
        this.ctx.scrollTop();
        this._entry.set_text('');
        this.ctx.hub.selectDetails('docker', kind);
    }

    render() {
        this._sections.visible = this.ctx.hub.state.docker.enabled;
        super.render();
    }

    build(list, containers) {
        const {detailKind, details, detailError} = this.ctx.hub.state.docker;
        const key = detailKind ?? 'containers';
        if (key !== this._key || this._query !== this.query) {
            this._limit = PAGE_SIZE;
            this._query = this.query;
            this._key = key;
        }
        for (const [id, b] of Object.entries(this._buttons))
            b[id === key ? 'add_css_class' : 'remove_css_class']('checked');
        this._entry.placeholder_text = SECTIONS[key][1];
        this._count.label = '';
        if (detailKind && !details) {
            list.append(emptyState({
                iconName: detailError ? 'dialog-error-symbolic' : 'content-loading-symbolic',
                title: detailError?.message ?? `Loading ${key}…`,
                hint: detailError?.hint,
            }));
            return;
        }
        if (key === 'images') {
            const rows = details.filter(i => matchesQuery(this.query, i.name, i.id, i.digest));
            this._rows(list, rows, i => this._imageRow(i), 'No images');
        } else if (key === 'volumes') {
            const rows = details.filter(v => matchesQuery(this.query, v.name, v.driver, v.scope, v.project, v.mount));
            this._rows(list, rows, v => this._volumeRow(v), 'No volumes');
        } else {
            const showStopped = this.ctx.settings.get_boolean('docker-show-stopped');
            const shown = containers.filter(c => (showStopped || c.running) && matchesContainer(c, this.query));
            const hidden = !showStopped && containers.length > 0;
            this._rows(list, shown, c => this._row(c), hidden ? 'No running containers' : 'No containers',
                hidden ? `${containers.length} stopped (hidden in Settings)` : '');
        }
    }

    _rows(list, rows, makeRow, title, hint = '') {
        this._count.label = String(rows.length);
        if (!rows.length) {
            this.emptyResult(list, 'package-x-generic-symbolic', title, hint);
            return;
        }
        for (const row of rows.slice(0, this._limit))
            list.append(makeRow(row));
        if (rows.length > this._limit) {
            list.append(button({label: `Show more (${rows.length - this._limit} remaining)`, onClick: () => {
                this._limit += PAGE_SIZE;
                this.render();
            }}));
        }
    }

    _summary(name, meta, side) {
        const top = hbox({hexpand: true});
        const info = vbox({hexpand: true, css_classes: ['opsdeck-row-info'], spacing: 3});
        info.append(label(name, 'opsdeck-row-title'));
        info.append(label(meta, 'opsdeck-meta'));
        top.append(info);
        if (side)
            top.append(label(side, 'opsdeck-meta'));
        return top;
    }

    _imageRow(i) {
        const top = this._summary(i.name, i.shortId, i.size);
        return this.expandable(`image:${i.id}:${i.ref}:${i.digest}`, i.name, top, (details, actions) => {
            this.detail(details, 'Image', i.name);
            this.detail(details, 'ID', i.id);
            this.detail(details, 'Digest', i.digest);
            this.detail(details, 'Created', i.created);
            this.detail(details, 'Size', i.size);
            if (i.ref)
                actions.append(copyButton(() => i.ref, 'Copy image reference', 'Copy reference'));
            actions.append(copyButton(() => i.id, 'Copy image ID', 'Copy ID'));
            if (i.digest)
                actions.append(copyButton(() => i.digest, 'Copy image digest', 'Copy digest'));
        });
    }

    _volumeRow(v) {
        const top = this._summary(v.name, [v.driver, v.project].filter(Boolean).join(' · '), v.scope);
        return this.expandable(`volume:${v.name}`, v.name, top, (details, actions) => {
            this.detail(details, 'Volume', v.name);
            this.detail(details, 'Driver', v.driver);
            this.detail(details, 'Scope', v.scope);
            this.detail(details, 'Project', v.project);
            this.detail(details, 'Mount', v.mount);
            actions.append(copyButton(() => v.name, 'Copy volume name', 'Copy name'));
            if (v.mount)
                actions.append(copyButton(() => v.mount, 'Copy volume mount path', 'Copy path'));
        });
    }

    _row(c) {
        const top = hbox({hexpand: true});
        top.append(label('●', `opsdeck-dot opsdeck-state-${c.state}`));
        const info = vbox({hexpand: true, css_classes: ['opsdeck-row-info'], spacing: 3});
        info.append(label(c.name, 'opsdeck-row-title'));
        const image = c.image.split('/').pop();
        info.append(label([c.project, image, ...c.ports].filter(Boolean).join(' · '), 'opsdeck-meta'));
        top.append(info);
        const side = vbox({css_classes: ['opsdeck-row-side']});
        side.append(label(c.status, `opsdeck-status opsdeck-state-${c.state}`));
        const stats = c.running ? this.ctx.hub.state.docker.details?.get(c.id) : null;
        if (stats)
            side.append(label(`CPU ${stats.cpu} · ${stats.mem}`, 'opsdeck-meta opsdeck-stats'));
        top.append(side);
        return this.expandable(c.id, c.name, top, (details, actions) => {
            this.detail(details, 'ID', c.id);
            this.detail(details, 'Image', c.image);
            this.detail(details, 'Project', c.project);
            this.detail(details, 'Created', c.created);
            this.detail(details, 'Networks', c.networks);
            this.detail(details, 'Published', c.ports.join(', ') || 'No published ports');
            if (stats)
                this.detail(details, 'Resources', `CPU ${stats.cpu} · RAM ${stats.mem} (${stats.memPct}%)`);
            this._actions(actions, c);
        });
    }

    _actions(actions, c) {
        const docker = this.ctx.hub.sources.docker;
        const verb = (v, text, destructive) => this.actionButton({
            key: `docker:${v}:${c.id}`, text, busyText: `${text}…`,
            confirmText: destructive ? `${text}?` : undefined,
            variant: destructive ? 'danger' : 'suggested',
            accessibleName: `${text} ${c.name}`,
            run: () => docker.act(v, c),
        });
        const opener = (v, text, accessibleName, open) => this.actionButton({
            key: `docker:${v}:${c.id}`, text, accessibleName, opensWindow: true, run: open,
        });
        if (c.running) {
            actions.append(verb('stop', 'Stop', true));
            actions.append(verb('restart', 'Restart', true));
            actions.append(opener('shell', 'Shell', `Open a shell in ${c.name}`, () => docker.openShell(c)));
        } else {
            actions.append(verb('start', 'Start', false));
        }
        actions.append(opener('logs', 'Logs', `Follow logs of ${c.name}`, () => docker.openLogs(c)));
        actions.append(copyButton(() => c.id, `Copy ID of ${c.name}`, 'Copy ID'));
    }
}
