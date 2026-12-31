// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {matchesQuery} from '../../lib/format.js';
import {openUri} from '../../lib/subprocess.js';
import {banner, button, chip, clear, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

export class KubernetesView extends SourceView {
    constructor(ctx) {
        super(ctx, 'kubernetes', {searchHint: 'Search clusters'});
        this._source = ctx.hub.sources.kubernetes;
        this._clean = button({label: 'Clean unreachable', styleClass: 'opsdeck-button opsdeck-button-danger',
            onClick: () => this._confirm(this._eligible(), true)});
        this.addToolbarButton(this._clean);
        this._widgets = new Map();
    }

    cancelDetails() {
        super.cancelDetails();
        this._dialog?.response('cancel');
        this._source.stop();
        this._timer = this.ctx.scope.clear(this._timer);
        this._active = false;
        this._widgets.clear();
        clear(this._list);
    }

    refresh() {
        this._source.refresh();
    }

    _changed() {
        // Combine results that arrive together, particularly during discovery.
        this._timer ||= this.ctx.scope.timeout(120, () => {
            this._timer = 0;
            this.render();
        });
    }

    _visible(file, row) {
        const widget = this._widgets.get(row ?? file) ?? this._widgets.get(file);
        if (!widget)
            return false;
        const scroll = this._list.get_ancestor(Gtk.Viewport)?.vadjustment;
        const {y, height} = widget.get_allocation();
        return !scroll || (y + height > scroll.value && y < scroll.value + scroll.page_size);
    }

    _eligible() {
        return [...this._source.files.values()].filter(file => this._source.eligible(file));
    }

    _renderList() {
        if (!this.ctx.hub.state.kubernetes.enabled)
            return super._renderList();
        if (!this._active) {
            this._active = true;
            this._source.start(() => this._changed(), (file, row) => this._visible(file, row));
        }
        this._widgets.clear();
        this._toolbar.visible = this._source.dirs.length > 0;
        if (!this._toolbar.visible) {
            this._list.append(emptyState({iconName: 'opsdeck-kubernetes', title: 'Choose a trusted folder',
                hint: 'Add kubeconfig folders in Settings → Modules → Kubernetes.',
                actionLabel: 'Open Settings', onAction: this.ctx.openPreferences}));
            return;
        }

        const files = [...this._source.files.values()].filter(f => !f.ignore)
            .sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));
        const count = this._eligible().length;
        this._clean.sensitive = count > 0 && !this._moving;
        this._clean.tooltip_text = `Review ${count} files across all watched folders`;
        const info = hbox();
        if (this._source.busy)
            info.append(new Gtk.Spinner({spinning: true}));
        const pending = files.filter(f => f.pending).length;
        const total = files.length === 1 ? '1 file' : `${files.length} files`;
        info.append(label(`${total} · ${pending ? `Checking ${pending}` : 'Refreshes every 2 min'}`, 'opsdeck-meta'));
        this._list.append(info);
        for (const error of this._source.errors)
            this._list.append(banner(error));

        for (const file of files) {
            for (const row of file.rows.length ? file.rows : [null]) {
                if (this.query.trim().toLowerCase() !== row?.status?.toLowerCase() &&
                    !matchesQuery(this.query, file.path, row?.name, row?.cluster, row?.user))
                    continue;
                const widget = this._row(file, row);
                this._widgets.set(row ?? file, widget);
                this._list.append(widget);
            }
        }
        if (!this._widgets.size && !this._source.busy)
            this.emptyResult(this._list, 'opsdeck-kubernetes', 'No kubeconfigs found', 'Check the trusted folders in Settings.');
    }

    _row(file, row) {
        const key = JSON.stringify([file.path, row?.name]);
        const line = hbox({hexpand: true});
        const text = vbox({spacing: 3, hexpand: true});
        const name = row ? `${file.name} · ${row.name}${row.current ? ' ★' : ''}` : file.name;
        text.append(label(name, 'opsdeck-row-title', {single_line_mode: true}));
        const error = file.error || row?.error;
        const summary = row?.status === 'Reachable'
            ? `Ready ${row.nodes}  ·  CP ${row.control}  ·  ${row.user}` : error || 'Checking…';
        text.append(label(summary, 'opsdeck-meta', {single_line_mode: true}));
        line.append(text);
        if (row?.status) {
            const status = chip(row.status, row.status === 'Reachable' ? 'success' : 'errors');
            if (row.status === 'Reachable')
                status.add_css_class('opsdeck-state-running');
            status.ellipsize = Pango.EllipsizeMode.NONE;
            line.append(status);
        }

        const controls = hbox({spacing: 0, margin_end: 6});
        controls.append(this.actionButton({
            key: `kubernetes:folder:${file.path}`, iconName: 'opsdeck-files', opensWindow: true,
            accessibleName: `Open folder\n${file.dir.get_path()}`,
            run: () => openUri(file.dir.get_uri()),
        }));
        if (row?.status === 'Reachable') {
            const current = file.rows.find(context => context.current);
            controls.append(this.actionButton({
                key: `kubernetes:terminal:${file.path}`, iconName: 'utilities-terminal-symbolic', opensWindow: true,
                accessibleName: `Open terminal with KUBECONFIG=${file.path}\nCurrent context: ${current?.name ?? 'None'}`,
                run: () => this._source.openTerminal(file, row),
            }));
        }
        controls.append(button({iconName: 'opsdeck-refresh', accessibleName: 'Retry', styleClass: 'flat',
            sensitive: !file.pending && !this._moving, onClick: () => this._source.retry(file)}));
        if (this._source.canRemove(file))
            controls.append(button({iconName: 'opsdeck-delete', accessibleName: 'Remove file…', styleClass: 'flat',
                sensitive: !this._moving, onClick: () => this._confirm([file], false)}));
        return this.expandable(key, name, line, details => {
            this.detail(details, 'File', file.path);
            this.detail(details, 'Context', row?.current ? `${row.name} (current)` : row?.name);
            this.detail(details, 'Cluster', row?.cluster);
            this.detail(details, 'Ready nodes', row?.nodes);
            this.detail(details, 'Control plane', row?.control);
            this.detail(details, 'Signed in as', row?.user);
            this.detail(details, 'Last check', row?.checked && new Date(row.checked).toLocaleString());
            this.detail(details, 'Details', error);
        }, controls);
    }

    _confirm(files, bulk) {
        if (!files.length || this._moving || this._dialog)
            return;
        const list = files.map(file => [file.path, ...file.rows.map(row => row.name)].join('\n'));
        const heading = !bulk && this._source.isDefault(files[0]) ? 'Move your default kubeconfig to Trash?'
            : files.length === 1 ? 'Move 1 kubeconfig to Trash?' : `Move ${files.length} kubeconfigs to Trash?`;
        const body = bulk
            ? 'All watched folders are included, even files hidden by search. Check your VPN or network first.'
            : 'This moves the entire local file to Trash, including all its contexts. The clusters stay unchanged.';
        this._showDialog(heading, body, list, () => this._move(files, bulk));
    }

    _showDialog(heading, body, lines, accept = null) {
        const text = label(lines.join('\n\n'), '', {wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE, selectable: true, max_width_chars: 48});
        const dialog = new Adw.MessageDialog({transient_for: this.ctx.window, modal: true, heading, body,
            extra_child: new Gtk.ScrolledWindow({child: text, propagate_natural_height: true,
                max_content_height: 230, hscrollbar_policy: Gtk.PolicyType.NEVER})});
        this._dialog = dialog;
        dialog.add_response('cancel', accept ? 'Cancel' : 'Close');
        dialog.default_response = dialog.close_response = 'cancel';
        if (accept) {
            dialog.add_response('trash', 'Move to Trash');
            dialog.set_response_appearance('trash', Adw.ResponseAppearance.DESTRUCTIVE);
        }
        dialog.connect('response', (_dialog, response) => {
            this._dialog = null;
            dialog.transient_for = null;
            dialog.destroy();
            if (response === 'trash')
                accept();
        });
        dialog.present();
    }

    async _move(files, bulk) {
        this._moving = true;
        this.render();
        const {moved, skipped, failed, issues} = await this._source.trash(files, {bulk});
        this._moving = false;
        if (!this._active)
            return;
        this.render();
        const summary = `${moved} moved to Trash · ${skipped} skipped · ${failed} failed`;
        if (issues.length)
            this._showDialog('Cleanup results', summary, issues);
        else
            this.ctx.toast(summary);
    }
}
