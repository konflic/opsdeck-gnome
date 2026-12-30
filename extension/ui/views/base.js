// SPDX-License-Identifier: MIT
//
// Base class for a tab. Owns a persistent toolbar (search entry, buttons)
// and a list area that is rebuilt on every render, so typing in the search
// box is never interrupted by background refreshes.

import Pango from 'gi://Pango';
import Gtk from 'gi://Gtk?version=4.0';

import {banner, button, clear, emptyState, hbox, label, vbox} from '../widgets.js';
import {RowDetails} from '../../lib/rowDetails.js';
import {openUri} from '../../lib/subprocess.js';

const ERROR_ICONS = {
    'missing': 'opsdeck-error',
    'daemon': 'opsdeck-disabled',
    'permission': 'opsdeck-lock',
};

/**
 * @typedef {object} ViewContext
 * @property {import('../../lib/hub.js').Hub} hub
 * @property {import('gi://Gio').default.Settings} settings
 * @property {import('../confirm.js').ConfirmTracker} confirm
 * @property {(key: string) => boolean} isBusy
 * @property {(sourceId: string, key: string, fn: () => Promise<{ok: boolean, message: string}>,
 *             opts?: {refresh?: boolean}) => void} runAction
 * @property {() => void} openPreferences
 * @property {() => void} scrollTop
 */

export class SourceView {
    /**
     * @param {ViewContext} ctx
     * @param {string} id - source id
     * @param {object} [opts]
     * @param {string} [opts.searchHint] - adds a search entry when set
     */
    constructor(ctx, id, {searchHint} = {}) {
        this.ctx = ctx;
        this.id = id;
        this._expanded = new Set();
        this._details = new RowDetails();
        this.actor = vbox({css_classes: ['opsdeck-view'], hexpand: true});

        this._toolbar = hbox({css_classes: ['opsdeck-toolbar'], hexpand: true, visible: false});
        if (searchHint) {
            this._entry = new Gtk.Entry({placeholder_text: searchHint, hexpand: true,
                primary_icon_name: 'opsdeck-search'});
            this._entry.connect('changed', () => {
                this.ctx.scrollTop();
                this.render();
            });
            this._toolbar.append(this._entry);
        }
        this.actor.append(this._toolbar);

        this._list = vbox({css_classes: ['opsdeck-list'], hexpand: true});
        this.actor.append(this._list);
    }

    focusSearch() {
        if (this._entry?.get_mapped()) {
            this._entry.grab_focus();
            this._entry.select_region(0, -1);
        }
    }

    get query() {
        return this._entry?.get_text() ?? '';
    }

    /** Add a button to the right of the search entry. */
    addToolbarButton(widget) {
        this._toolbar.append(widget);
    }

    render() {
        this._details.beginRender();
        try {
            this.replaceList(() => this._renderList());
        } finally {
            this._details.endRender();
        }
    }

    cancelDetails() {
        this._details.clear();
    }

    replaceList(build) {
        const root = this._list.get_root();
        const focus = root?.get_focus();
        const key = focus?.is_ancestor(this._list) ? focus._opsdeckRowKey : undefined;
        clear(this._list);
        build();

        // Restore the same summary, never an action or a different row at
        // its old index. The new widgets have no positions until GTK lays
        // them out, so keep the viewport still during this focus transfer.
        if (key === undefined || root.get_focus())
            return;
        for (const row of this._list) {
            const first = row.get_first_child();
            const toggle = first instanceof Gtk.Button ? first : first?.get_first_child();
            if (toggle?._opsdeckRowKey !== key)
                continue;
            const viewport = this._list.get_ancestor(Gtk.Viewport);
            const follow = viewport?.scroll_to_focus;
            if (follow)
                viewport.scroll_to_focus = false;
            try {
                toggle.grab_focus();
            } finally {
                if (follow)
                    viewport.scroll_to_focus = true;
            }
            break;
        }
    }

    _renderList() {
        const s = this.ctx.hub.state[this.id];

        if (!s.enabled) {
            this._toolbar.visible = false;
            this._list.append(emptyState({
                iconName: 'opsdeck-disabled',
                title: 'Module disabled',
                actionLabel: 'Open Settings',
                onAction: () => this.ctx.openPreferences(),
            }));
            return;
        }

        if (s.data === null) {
            this._toolbar.visible = false;
            if (s.error) {
                this._list.append(emptyState({
                    iconName: ERROR_ICONS[s.error.kind] ?? 'opsdeck-error',
                    title: s.error.message,
                    hint: s.error.hint,
                    variant: 'error',
                }));
            } else {
                this._list.append(emptyState({iconName: 'opsdeck-loading', title: 'Loading…'}));
            }
            return;
        }

        this._toolbar.visible = this.showToolbar(s.data);
        if (s.error)
            this._list.append(banner(`${s.error.message}. Showing last known data.`));
        this.build(this._list, s.data);
    }

    /** Whether the toolbar is useful for this data set. */
    showToolbar(_data) {
        return true;
    }

    /** Subclasses fill `list` from `data`. */
    build(_list, _data) {
        throw new Error('not implemented');
    }

    // Keep disclosure state across polls. Actions are siblings of the
    // summary button, so opening a row can never trigger a row action.
    expandable(key, title, summary, populate, control = null) {
        const row = vbox({css_classes: ['opsdeck-row', 'opsdeck-expandable'], hexpand: true});
        summary.add_css_class('opsdeck-summary-line');
        const toggle = new Gtk.Button({child: summary, css_classes: ['flat', 'opsdeck-summary'], hexpand: true});
        toggle._opsdeckRowKey = key;
        if (control) {
            const header = hbox({spacing: 0});
            header.append(toggle);
            header.append(control);
            row.append(header);
        } else {
            row.append(toggle);
        }
        let details;
        const sync = () => {
            const open = this._expanded.has(key);
            toggle.tooltip_text = `${open ? 'Collapse' : 'Expand'} ${title}`;
            if (open) {
                details = vbox({css_classes: ['opsdeck-details'], hexpand: true});
                const actions = hbox({css_classes: ['opsdeck-row-actions']});
                populate(details, actions);
                details.append(actions);
                row.append(details);
                row.add_css_class('checked');
            } else {
                if (details) {
                    this._details.drop(key);
                    row.remove(details);
                }
                details = null;
                row.remove_css_class('checked');
            }
        };
        toggle.connect('clicked', () => {
            if (!this._expanded.delete(key))
                this._expanded.add(key);
            sync();
        });
        sync();
        return row;
    }

    // Fetch extra data only from an expanded row. Keep its immediate
    // controls available even if a process exits or a command fails.
    loadDetails(key, box, item, populate, revision = this.ctx.hub.state[this.id].updatedAt) {
        const slot = vbox({hexpand: !box.has_css_class('opsdeck-row-actions')});
        box.append(slot);
        slot.append(label('Loading details…', 'opsdeck-meta'));
        const source = this.ctx.hub.sources[this.id];
        this._details.request(key, revision, cancel => source.fetchRow(item, cancel), ({value, error}) => {
            clear(slot);
            if (error)
                slot.append(label(error.message || 'Details unavailable', 'opsdeck-meta'));
            else
                populate(slot, value);
            slot.visible = Boolean(slot.get_first_child());
        });
    }

    detail(box, caption, value) {
        if (!value)
            return;
        const line = hbox({hexpand: true});
        line.append(label(caption, 'opsdeck-meta opsdeck-detail-key'));
        const text = label(value, 'opsdeck-detail-value', {hexpand: true});
        text.wrap = true;
        text.wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.ellipsize = Pango.EllipsizeMode.NONE;
        line.append(text);
        box.append(line);
    }

    /**
     * A button that runs one of this source's actions, with a busy state and,
     * when `confirmText` is given, a two-click confirmation.
     *
     * @param {object} o
     * @param {string} o.key - unique per entity and verb, e.g. "docker:stop:<id>"
     * @param {string} [o.text] - label; omit for an icon-only button
     * @param {string} [o.iconName] - icon for the idle, icon-only state
     * @param {string} [o.confirmText] - armed label; makes the action destructive
     * @param {string} [o.busyText]
     * @param {string} o.accessibleName
     * @param {'danger'|'suggested'} [o.variant]
     * @param {boolean} [o.opensWindow] - launches an external app without refreshing the source
     * @param {() => any} o.run - returns (a promise of) an actionResult
     */
    actionButton({key, text, iconName, confirmText, busyText = '…', accessibleName, variant,
        opensWindow = false, run}) {
        const busy = this.ctx.isBusy(key);
        const armed = Boolean(confirmText) && this.ctx.confirm.isArmed(key);
        const shown = busy ? busyText : armed ? confirmText : text;
        return button({
            label: shown,
            iconName: shown ? undefined : iconName,
            styleClass: ['opsdeck-button', variant && `opsdeck-button-${variant}`,
                armed && 'opsdeck-armed', !shown && 'opsdeck-button-icon-only'].filter(Boolean).join(' '),
            accessibleName: armed ? `Confirm: ${accessibleName}` : accessibleName,
            sensitive: !busy,
            onClick: () => {
                if (confirmText && !this.ctx.confirm.confirm(key))
                    return;
                this.ctx.runAction(this.id, key, run, {refresh: !opensWindow});
            },
        });
    }

    openUrlButton(url, accessibleName) {
        return this.actionButton({
            key: `open:${url}`, iconName: 'opsdeck-browser', accessibleName,
            opensWindow: true, run: () => openUri(url),
        });
    }

    /**
     * Rows for `items`, capped at `maxRows`, or an empty state that says
     * whether the search or the data is the reason.
     */
    renderFiltered(list, items, rowFn, {maxRows, emptyIcon, emptyTitle, emptyHint = ''}) {
        if (!items.length) {
            this.emptyResult(list, emptyIcon, emptyTitle, emptyHint);
            return;
        }
        for (const item of items.slice(0, maxRows))
            list.append(rowFn(item));
        if (items.length > maxRows)
            list.append(label(`… ${items.length - maxRows} more, refine the filter`, 'opsdeck-note'));
    }

    /** "Nothing matches …" while searching, otherwise the given empty state. */
    emptyResult(list, iconName, title, hint = '') {
        const q = this.query.trim();
        list.append(emptyState({iconName, title: q ? `Nothing matches “${q}”` : title, hint: q ? '' : hint}));
    }

    /** Section heading inside a list. */
    heading(list, text) {
        list.append(label(text, 'opsdeck-heading'));
    }
}
