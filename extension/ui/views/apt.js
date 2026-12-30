// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {matchesQuery} from '../../lib/format.js';
import {formatBytes} from '../../lib/procfs.js';
import {treeRows} from '../../lib/tree.js';
import {button, chip, copyButton, hbox, label, vbox} from '../widgets.js';
import {TreeView} from './tree.js';

const SOURCES = Symbol('sources');

export class AptView extends TreeView {
    constructor(ctx) {
        super(ctx, 'apt', {searchHint: 'Package, version, architecture or section'});
        this._packageHint = this._entry.placeholder_text;
        this._sections = hbox({css_classes: ['opsdeck-toolbar'], hexpand: true});
        this.actor.prepend(this._sections);
        this._tabs = ['Packages', 'Sources'].map((title, i) => {
            const tab = button({label: title, styleClass: 'opsdeck-button opsdeck-column',
                onClick: () => this._select(Boolean(i))});
            tab.hexpand = true;
            this._sections.append(tab);
            return tab;
        });
        this._autoRefresh = new Gtk.Switch({valign: Gtk.Align.CENTER,
            tooltip_text: 'Reload local APT data periodically while this view is open'});
        ctx.settings.bind('apt-auto-refresh', this._autoRefresh, 'active', Gio.SettingsBindFlags.DEFAULT);
        this._sections.append(label('Auto-refresh', 'opsdeck-meta', {mnemonic_widget: this._autoRefresh}));
        this._sections.append(this._autoRefresh);
        this._refresh = button({iconName: 'opsdeck-refresh', accessibleName: 'Refresh local APT data',
            onClick: () => {
                ctx.hub.state.apt.loading = true;
                this._syncRefresh();
                ctx.hub.refresh('apt');
            }});
        this._sections.append(this._refresh);
        this._sources = false;
    }

    _syncRefresh() {
        const busy = Boolean(this.ctx.hub.state.apt.loading);
        if (this._refresh.sensitive === !busy)
            return;
        this._refresh.sensitive = !busy;
        if (busy)
            this._refresh.child = new Gtk.Spinner({spinning: true});
        else
            this._refresh.icon_name = 'opsdeck-refresh';
    }

    _select(sources, filter = null) {
        this._sources = sources;
        this._filter = filter;
        this._entry.set_text('');
        this.render();
    }

    render() {
        this._syncRefresh();
        this._sections.visible = this.ctx.hub.state.apt.enabled;
        this._tabs.forEach((tab, i) => tab[this._sources === Boolean(i) ? 'add_css_class' : 'remove_css_class']('checked'));
        this._mode.visible = !this._sources;
        this._entry.placeholder_text = this._sources && !this._filter
            ? 'Repository, suite, component or package' : this._packageHint;
        super.render();
    }

    build(list, data) {
        this.resetIfChanged(this._sources ? this._filter ?? 'sources' : 'packages');
        if (this._sources) {
            this._range.label = '';
            list.append(label('Reading local APT sources…', 'opsdeck-meta'));
            const revision = this.ctx.hub.state.apt.updatedAt;
            // Keep the last result visible until the next one arrives. A
            // single loading label would shrink the scroll range to zero.
            this._details.request(SOURCES, revision,
                cancel => this.ctx.hub.sources.apt.fetchSources(cancel), ({value, error}) => this.replaceList(() => {
                    if (error)
                        list.append(label(error.message, 'error'));
                    else
                        this._showSources(list, data, value);
                }));
            return;
        }
        if (this._tree && data.length && !('parent' in data[0])) {
            this._range.label = '';
            const failed = this.ctx.hub.state.apt.error;
            list.append(label(failed ? 'Refresh to retry the package tree.' : 'Loading package tree…', 'opsdeck-meta'));
            return;
        }
        const matches = p => matchesQuery(this.query, p.key, p.version, p.arch, p.section);
        const rows = this._tree
            ? treeRows(data, p => p.key, this.query.trim() ? matches : null, this._collapsed, this._searchFolds)
            : data.filter(matches);
        if (!rows.length) {
            this.showRows(data, rows);
            this.emptyResult(list, 'opsdeck-apt', 'No installed packages');
            return;
        }
        if (this._tree)
            list.append(label('Shared dependencies appear once. Expand a package to see all links.', 'opsdeck-note'));
        this.showRows(data, rows);
    }

    _showSources(list, data, sources) {
        const entries = sources.map((s, index) => ({...s, key: `source:${index}:${s.site}:${s.suite}`}));
        if (this._filter) {
            const source = entries.find(s => s.key === this._filter);
            const top = hbox();
            top.append(button({label: 'All sources', onClick: () => this._select(true)}));
            list.append(top);
            if (!source) {
                this.emptyResult(list, 'opsdeck-apt', 'Source no longer available');
                return;
            }
            top.append(label(`${source.site}  ${source.suite}`, 'heading', {hexpand: true}));
            const names = new Set(source.packages);
            const rows = data.filter(p => names.has(p.key) &&
                matchesQuery(this.query, p.key, p.version, p.arch, p.section));
            if (!rows.length)
                this.emptyResult(list, 'opsdeck-apt', 'No matching packages');
            this.showRows(data, rows);
            return;
        }

        list.append(label('Sources offering installed versions in local APT indexes. A package can match several.',
            'opsdeck-note', {wrap: true, ellipsize: 0}));
        const shown = entries.filter(s => matchesQuery(this.query, s.site, s.suite, ...s.labels, ...s.components,
            ...s.architectures, s.packages.join(' ')));
        this._range.label = String(shown.length);
        if (!shown.length)
            this.emptyResult(list, 'opsdeck-apt', 'No enabled sources');
        for (const s of shown) {
            const summary = hbox({hexpand: true});
            const info = vbox({hexpand: true, spacing: 2});
            info.append(label(s.site, 'opsdeck-row-title'));
            const subtitle = s.unmatched ? 'Installed version absent from current indexes'
                : [s.suite, ...s.labels].filter(Boolean).join(' · ');
            info.append(label(subtitle, 'opsdeck-meta'));
            summary.append(info);
            summary.append(chip(`${s.packages.length} ${s.packages.length === 1 ? 'package' : 'packages'}`));
            list.append(this.expandable(s.key, s.site, summary, (box, actions) => {
                if (!s.unmatched) {
                    this.detail(box, 'Repository', s.site);
                    this.detail(box, 'Suite', s.suite);
                    this.detail(box, 'Components', s.components.join(', '));
                    this.detail(box, 'Architectures', s.architectures.join(', ') || 'No cached package index');
                }
                actions.append(button({label: 'Show packages', sensitive: s.packages.length > 0,
                    onClick: () => this._select(true, s.key)}));
            }));
        }
    }

    _row(p) {
        const summary = hbox({hexpand: true});
        const info = vbox({hexpand: true, spacing: 2});
        info.append(label(p.key, 'opsdeck-row-title'));
        info.append(label(`${p.version} · ${p.arch}`, 'opsdeck-meta'));
        summary.append(info);
        summary.append(chip(p.auto ? 'Auto' : 'Manual'));
        summary.append(label(formatBytes(p.size), 'opsdeck-meta opsdeck-col-rss'));
        return this.expandable(p.key, p.key, summary, (box, actions) => {
            this.detail(box, 'Package', p.key);
            this.detail(box, 'Version', p.version);
            this.detail(box, 'Section', p.section);
            this.loadDetails(p.key, box, p, (slot, links) => {
                this.detail(slot, 'Available from', links.sources.join('\n') || 'No matching version in current APT indexes');
                this.detail(slot, 'Depends on', links.dependencies.join(', ') || 'None');
                this.detail(slot, 'Required by', links.requiredBy.join(', ') || 'None');
            });
            this.branchDetails(box, p);
            actions.append(copyButton(() => p.key, 'Copy package name', 'Copy name'));
            actions.append(copyButton(() => p.version, 'Copy package version', 'Copy version'));
        });
    }
}
