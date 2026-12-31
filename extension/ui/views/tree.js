// SPDX-License-Identifier: MIT

import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {BranchFolds} from '../../lib/tree.js';
import {button, hbox, label} from '../widgets.js';
import {SourceView} from './base.js';

const BATCH_SIZE = 50;

export class TreeView extends SourceView {
    constructor(ctx, id, options) {
        super(ctx, id, options);
        this._limit = BATCH_SIZE;
        this._collapsed = new BranchFolds();
        this._searchFolds = new BranchFolds(false);
        this._tree = ctx.settings.get_boolean(`${id}-tree`);
        this._mode = button({label: this._tree ? 'Tree' : 'List', accessibleName: 'Switch between tree and list',
            onClick: () => {
                this._tree = !this._tree;
                this._mode.label = this._tree ? 'Tree' : 'List';
                ctx.settings.set_boolean(`${id}-tree`, this._tree);
                this.render();
            }});
        this.addToolbarButton(this._mode);
        this._foldAll = button({iconName: 'opsdeck-unfold', accessibleName: 'Unfold all',
            onClick: () => {
                this._folds.setAll(this._hasOpenBranch);
                this._limit = BATCH_SIZE;
                this.ctx.scrollTop();
                this.render();
            }});
        this.addToolbarButton(this._foldAll);
        this._range = label('', 'opsdeck-meta');
        this.addToolbarButton(this._range);
    }

    get _folds() {
        return this.query.trim() ? this._searchFolds : this._collapsed;
    }

    replaceList(build) {
        // Cached and fresh results can arrive in separate passes. Each
        // replacement starts at row zero but keeps the user's batch limit.
        this._rows = [];
        this._loaded = 0;
        super.replaceList(build);
    }

    render() {
        super.render();
        this._foldAll.visible = this._tree && this._rows.some(p => p.childCount);
        this._hasOpenBranch = this._rows.some(p => p.childCount && !p.folded);
        this._foldAll.icon_name = this._hasOpenBranch ? 'opsdeck-fold' : 'opsdeck-unfold';
        this._foldAll.tooltip_text = this._hasOpenBranch ? 'Fold all' : 'Unfold all';
    }

    resetIfChanged(sort = '') {
        if (this.query !== this._query || this._sort !== sort || this._tree !== this._lastTree) {
            if (this.query !== this._query)
                this._searchFolds.setAll(false);
            this._query = this.query;
            this._sort = sort;
            this._lastTree = this._tree;
            this._limit = BATCH_SIZE;
            this._expanded.clear();
            this.ctx.scrollTop();
        }
    }

    // Polls replace the snapshot but keep the loaded range. Scrolling only
    // appends the next batch, leaving existing widgets and focus intact.
    showRows(data, rows) {
        const tracked = [this._expanded, this._collapsed.exceptions, this._searchFolds.exceptions];
        if (tracked.some(set => set.size)) {
            const live = new Set(data.map(p => p.key));
            for (const set of tracked) {
                for (const key of set) {
                    if (!live.has(key))
                        set.delete(key);
                }
            }
        }
        this._rows = rows;
        this._positions = new Map();
        this._appendRows();
    }

    loadMore() {
        if (this._loaded < this._rows.length) {
            this._limit += BATCH_SIZE;
            this._appendRows();
        }
    }

    _appendRows() {
        const end = Math.min(this._limit, this._rows.length);
        for (; this._loaded < end; this._loaded++) {
            const p = this._rows[this._loaded];
            this._positions.set(p.key, this._loaded);
            const row = this._row(p);
            if (p.depth)
                row.margin_start = Math.min(p.depth, 8) * 18;
            if (p.childCount) {
                const secondary = new Gtk.GestureClick({button: Gdk.BUTTON_SECONDARY,
                    propagation_phase: Gtk.PropagationPhase.CAPTURE});
                secondary.connect('pressed', gesture => {
                    gesture.set_state(Gtk.EventSequenceState.CLAIMED);
                    this._toggleBranch(p);
                });
                row.add_controller(secondary);
            }
            this._list.append(row);
        }
        this._range.label = end === this._rows.length ? String(end) : `${end} / ${this._rows.length}`;
    }

    _toggleBranch(p) {
        this._folds.toggle(p.key);
        this.render();
    }

    branchDetails(box, p) {
        if (!p.childCount)
            return;
        const line = hbox();
        line.append(label('Children', 'opsdeck-meta opsdeck-detail-key'));
        line.append(button({
            label: `${p.folded ? 'Show' : 'Hide'} ${p.childCount} ${p.childCount === 1 ? 'child' : 'children'}`,
            styleClass: 'flat branch',
            onClick: () => this._toggleBranch(p),
        }));
        box.append(line);
    }
}
