// SPDX-License-Identifier: MIT

import {matchesQuery} from '../../lib/format.js';
import {formatBytes} from '../../lib/procfs.js';
import {treeRows} from '../../lib/tree.js';
import {packageForest} from '../../sources/apt.js';
import {chip, copyButton, hbox, label, vbox} from '../widgets.js';
import {TreeView} from './tree.js';

export class AptView extends TreeView {
    constructor(ctx) {
        super(ctx, 'apt', {searchHint: 'Package, version, architecture or section'});
    }

    build(list, data) {
        this.resetPage();
        if (this._data !== data) {
            this._data = data;
            this._packages = packageForest(data);
        }
        const matches = p => matchesQuery(this.query, p.key, p.version, p.arch, p.section);
        const rows = this._tree
            ? treeRows(this._packages, p => p.key, this.query.trim() ? matches : null, this._collapsed)
            : this._packages.filter(matches);
        const page = this.pageRows(this._packages, rows);
        if (!rows.length) {
            this.emptyResult(list, 'package-x-generic-symbolic', 'No installed packages');
            return;
        }
        if (this._tree)
            list.append(label('Shared dependencies appear once. Expand a package to see all links.', 'opsdeck-note'));
        this.appendPage(list, page, rows.length);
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
            this.detail(box, 'Depends on', p.dependencies.join(', ') || 'None');
            this.detail(box, 'Required by', p.requiredBy.join(', ') || 'None');
            actions.append(copyButton(() => p.key, 'Copy package name', 'Copy name'));
            actions.append(copyButton(() => p.version, 'Copy package version', 'Copy version'));
        }, this._tree ? this._branch(p) : null);
    }
}
