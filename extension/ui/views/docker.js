// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {matchesQuery} from '../../lib/format.js';
import {canRemoveContainer, matchesContainer} from '../../sources/docker.js';
import {banner, button, copyButton, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

const PAGE_SIZE = 40;
const PRUNE_KEY = 'docker:prune';
const REMOVE_WARNING = {
    container: 'This permanently deletes the container and its writable layer. Volumes are preserved.',
    image: 'Docker keeps other tags and layers still in use. Containers and volumes are preserved.',
    volume: 'This permanently deletes all data in the volume. Docker refuses to remove volumes in use.',
};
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
        this._prune = button({label: 'Prune', accessibleName: 'Prune unused Docker resources',
            onClick: () => this._confirm(PRUNE_KEY, 'Prune', 'Prune unused Docker resources?',
                'Remove all stopped containers, unused networks, dangling images and unused build cache, ' +
                'including items hidden by filters. Volumes are preserved. This cannot be undone.',
                context => this.ctx.hub.sources.docker.prune(context))});
        this.addToolbarButton(this._prune);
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
        const pruning = this.ctx.isBusy(PRUNE_KEY);
        this._prune.label = pruning ? 'Pruning…' : 'Prune';
        this._prune.sensitive = !pruning && !this.ctx.hub.state.docker.error;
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
                iconName: detailError ? 'opsdeck-error' : null,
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
            this.emptyResult(list, 'opsdeck-docker', title, hint);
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
            const copies = hbox();
            if (i.ref)
                copies.append(copyButton(() => i.ref, 'Copy image reference', 'Copy reference'));
            copies.append(copyButton(() => i.id, 'Copy image ID', 'Copy ID'));
            if (i.digest)
                copies.append(copyButton(() => i.digest, 'Copy image digest', 'Copy digest'));
            details.append(copies);
            const key = `docker:image:${i.id}`;
            const sensitive = !this.ctx.isBusy(key);
            actions.append(button({label: 'Start container', styleClass: 'suggested-action', sensitive,
                onClick: () => this._imageDialog(i, key)}));
            this._resourceActions(actions, 'image', i);
        });
    }

    _imageDialog(image, key) {
        const dialog = new Adw.MessageDialog({
            transient_for: this.actor.get_root(), modal: true,
            heading: 'Start a new container?',
            body: `Run ${image.name} (${image.shortId}) in the active Docker context with its default settings. Leave the command blank to use the image default.`,
        });
        const options = vbox();
        const command = new Gtk.Entry({placeholder_text: 'Optional command and arguments'});
        options.append(command);
        const interactive = new Gtk.CheckButton({label: 'Run interactively in a terminal'});
        options.append(interactive);
        dialog.extra_child = options;
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('start', 'Start container');
        dialog.set_response_appearance('start', Adw.ResponseAppearance.SUGGESTED);
        dialog.default_response = dialog.close_response = 'cancel';
        dialog.connect('response', (_dialog, response) => {
            const terminal = interactive.active;
            const text = command.text.trim();
            dialog.transient_for = null;
            dialog.destroy();
            if (response !== 'start')
                return;
            const docker = this.ctx.hub.sources.docker;
            // Tokenize quoted arguments without evaluating a host shell.
            this.ctx.runAction(this.id, key, () =>
                docker.runImage(image, terminal, text ? GLib.shell_parse_argv(text)[1] : []));
        });
        dialog.present();
    }

    _resourceActions(actions, kind, item) {
        const key = `docker:${kind}:${item.id || item.name}`;
        const busy = this.ctx.isBusy(key);
        const blocked = kind === 'container' && !canRemoveContainer(item);
        const target = kind === 'image' ? item.ref || item.id : item.name;
        actions.append(button({label: 'Inspect', accessibleName: `Inspect ${kind} ${target}`,
            onClick: () => this._inspect(kind, item)}));
        actions.append(button({label: 'Remove', styleClass: 'destructive-action',
            sensitive: !blocked && !busy && !this.ctx.isBusy(PRUNE_KEY),
            accessibleName: blocked ? 'Stop the container before removing it' : `Remove ${kind} ${target}`,
            onClick: () => this._confirm(key, 'Remove', `Remove ${kind}?`,
                `${target}\n\n${REMOVE_WARNING[kind]}`,
                context => this.ctx.hub.sources.docker.remove(kind, item, context))}));
    }

    async _confirm(key, action, heading, body, run) {
        const dialog = new Adw.MessageDialog({
            transient_for: this.actor.get_root(), modal: true, heading, body: 'Checking Docker context…',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('confirm', action);
        dialog.set_response_appearance('confirm', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.set_response_enabled('confirm', false);
        dialog.default_response = dialog.close_response = 'cancel';
        let context;
        let closed = false;
        dialog.connect('response', (_dialog, response) => {
            closed = true;
            dialog.transient_for = null;
            dialog.destroy();
            if (response === 'confirm' && context)
                this.ctx.runAction(this.id, key, () => run(context));
        });
        dialog.present();
        try {
            context = await this.ctx.hub.sources.docker.context();
            if (!closed) {
                dialog.body = `Docker context: ${context}\n\n${body}`;
                dialog.set_response_enabled('confirm', true);
            }
        } catch (e) {
            if (!closed)
                dialog.body = e.message;
        }
    }

    async _inspect(kind, item) {
        const window = new Gtk.Window({title: `Inspect ${kind} · ${item.name}`, modal: true,
            transient_for: this.actor.get_root(), destroy_with_parent: true, default_width: 740, default_height: 540});
        const cancel = new Gio.Cancellable();
        window.connect('close-request', () => {
            cancel.cancel();
            return false;
        });
        const body = vbox({css_classes: ['opsdeck-view']});
        window.child = body;
        body.append(banner('Inspection data can contain secrets. Copied text may stay in clipboard history.'));
        const text = new Gtk.TextView({editable: false, monospace: true, left_margin: 8, top_margin: 8});
        text.buffer.text = 'Loading…';
        body.append(new Gtk.ScrolledWindow({child: text, vexpand: true}));
        const header = new Gtk.HeaderBar();
        const copy = copyButton(() => text.buffer.text, 'Copy inspection JSON', 'Copy JSON');
        copy.sensitive = false;
        header.pack_start(copy);
        window.set_titlebar(header);
        window.present();
        try {
            const output = await this.ctx.hub.sources.docker.inspect(kind, item, cancel);
            if (!cancel.is_cancelled()) {
                text.buffer.text = output.trim();
                copy.sensitive = true;
            }
        } catch (e) {
            if (!cancel.is_cancelled())
                text.buffer.text = e.message;
        }
    }

    _volumeRow(v) {
        const top = this._summary(v.name, [v.driver, v.project].filter(Boolean).join(' · '), v.scope);
        return this.expandable(`volume:${v.name}`, v.name, top, (details, actions) => {
            this.detail(details, 'Volume', v.name);
            this.detail(details, 'Driver', v.driver);
            this.detail(details, 'Scope', v.scope);
            this.detail(details, 'Project', v.project);
            this.detail(details, 'Mount', v.mount);
            const copies = hbox();
            details.append(copies);
            copies.append(copyButton(() => v.name, 'Copy volume name', 'Copy name'));
            if (v.mount)
                copies.append(copyButton(() => v.mount, 'Copy volume mount path', 'Copy path'));
            this._resourceActions(actions, 'volume', v);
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
        top.append(label(c.status, `opsdeck-status opsdeck-state-${c.state}`));
        return this.expandable(c.id, c.name, top, (details, actions) => {
            const identity = hbox();
            this.detail(identity, 'ID', c.id);
            identity.append(copyButton(() => c.id, `Copy ID of ${c.name}`));
            details.append(identity);
            this.detail(details, 'Image', c.image);
            this.detail(details, 'Project', c.project);
            this.detail(details, 'Created', c.created);
            this.detail(details, 'Networks', c.networks);
            this.detail(details, 'Published', c.ports.join(', ') || 'No published ports');
            if (c.running) {
                this.loadDetails(c.id, details, c, (slot, stats) => {
                    this.detail(slot, 'Resources', `CPU ${stats.cpu} · RAM ${stats.mem} (${stats.memPct}%)`);
                }, Math.floor(this.ctx.hub.state.docker.updatedAt / 8000));
            }
            const controls = hbox();
            this._actions(controls, c);
            details.append(controls);
            this._resourceActions(actions, 'container', c);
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
        if (c.running || ['created', 'exited'].includes(c.state)) {
            const text = c.running ? 'Attach' : 'Start interactively';
            actions.append(opener('interactive', text, `${text} · Connect to the main process of ${c.name}`,
                () => docker.interactive(c)));
        }
        actions.append(opener('logs', 'Logs', `Follow logs of ${c.name}`, () => docker.openLogs(c)));
    }
}
