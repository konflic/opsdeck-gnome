// SPDX-License-Identifier: MIT

import {button, hbox, label} from '../widgets.js';
import {SourceView} from './base.js';

const PAGE_SIZE = 25;

export class TreeView extends SourceView {
    constructor(ctx, id, options) {
        super(ctx, id, options);
        this._page = 0;
        this._collapsed = new Set();
        this._tree = ctx.settings.get_boolean(`${id}-tree`);
        this._mode = button({label: this._tree ? 'Tree' : 'List', accessibleName: 'Switch between tree and list',
            onClick: () => {
                this._tree = !this._tree;
                this._mode.label = this._tree ? 'Tree' : 'List';
                ctx.settings.set_boolean(`${id}-tree`, this._tree);
                this._page = 0;
                this._expanded.clear();
                this.ctx.scrollTop();
                this.render();
            }});
        this.addToolbarButton(this._mode);
        this._range = label('', 'opsdeck-meta');
        this.addToolbarButton(this._range);
        this._previous = this._pager(-1, 'go-previous-symbolic', 'Previous page');
        this._next = this._pager(1, 'go-next-symbolic', 'Next page');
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

    resetPage(sort = '') {
        if (this.query !== this._query || this._sort !== sort) {
            this._query = this.query;
            this._sort = sort;
            this._page = 0;
            this._expanded.clear();
            this.ctx.scrollTop();
        }
    }

    pageRows(data, rows) {
        const live = new Set(data.map(p => p.key));
        for (const set of [this._expanded, this._collapsed]) {
            for (const key of set) {
                if (!live.has(key))
                    set.delete(key);
            }
        }
        this._page = Math.max(0, Math.min(this._page, Math.ceil(rows.length / PAGE_SIZE) - 1));
        const start = this._page * PAGE_SIZE;
        const page = rows.slice(start, start + PAGE_SIZE);
        this._positions = new Map(page.map((p, i) => [p.key, start + i]));
        this._range.label = rows.length ? `${start + 1}–${start + page.length} / ${rows.length}` : '0';
        this._previous.sensitive = start > 0;
        this._next.sensitive = start + page.length < rows.length;
        return page;
    }

    appendPage(list, page, total) {
        for (const p of page)
            list.append(this._row(p));
        if (total > PAGE_SIZE) {
            const footer = hbox({css_classes: ['opsdeck-toolbar']});
            footer.append(button({label: 'Previous', sensitive: this._previous.sensitive, onClick: () => this._pageBy(-1)}));
            footer.append(label(this._range.label, 'opsdeck-meta', {hexpand: true}));
            footer.append(button({label: 'Next', sensitive: this._next.sensitive, onClick: () => this._pageBy(1)}));
            list.append(footer);
        }
    }

    _branch(p) {
        const branch = hbox({margin_start: Math.min(p.depth, 8) * 13, width_request: 27, spacing: 0});
        if (p.childCount) {
            branch.append(button({
                iconName: p.folded ? 'pan-end-symbolic' : 'pan-down-symbolic',
                accessibleName: `${p.folded ? 'Expand' : 'Collapse'} ${p.childCount} children of ${p.command ?? p.key}`,
                styleClass: 'flat branch', sensitive: !this.query.trim(),
                onClick: () => {
                    if (!this._collapsed.delete(p.key))
                        this._collapsed.add(p.key);
                    this.render();
                },
            }));
        } else if (p.depth) {
            branch.append(label('└', 'dim-label', {margin_start: 10}));
        }
        return branch;
    }
}
