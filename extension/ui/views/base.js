// SPDX-License-Identifier: MIT
//
// Base class for a tab. Owns a persistent toolbar (search entry, buttons)
// and a list area that is rebuilt on every render, so typing in the search
// box is never interrupted by background refreshes.

import Pango from 'gi://Pango';
import St from 'gi://St';

import {banner, button, emptyState, hbox, label, vbox} from '../widgets.js';
import {openUri} from '../../lib/subprocess.js';

const ERROR_ICONS = {
    'missing': 'dialog-question-symbolic',
    'daemon': 'system-shutdown-symbolic',
    'permission': 'changes-prevent-symbolic',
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
 * @property {() => void} closeMenu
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
        this.actor = vbox({style_class: 'opsdeck-view', x_expand: true});

        this._toolbar = hbox({style_class: 'opsdeck-toolbar', x_expand: true, visible: false});
        if (searchHint) {
            this._entry = new St.Entry({
                style_class: 'opsdeck-search',
                hint_text: searchHint,
                can_focus: true,
                x_expand: true,
                primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'opsdeck-search-icon'}),
            });
            this._entry.clutter_text.connect('text-changed', () => this.render());
            this._toolbar.add_child(this._entry);
        }
        this.actor.add_child(this._toolbar);

        this._list = vbox({style_class: 'opsdeck-list', x_expand: true});
        this.actor.add_child(this._list);
    }

    get query() {
        return this._entry?.get_text() ?? '';
    }

    /** Add a button to the right of the search entry. */
    addToolbarButton(widget) {
        this._toolbar.add_child(widget);
    }

    render() {
        const s = this.ctx.hub.state[this.id];
        this._list.destroy_all_children();

        if (!s.enabled) {
            this._toolbar.visible = false;
            this._list.add_child(emptyState({
                iconName: 'action-unavailable-symbolic',
                title: 'Module disabled',
                actionLabel: 'Open Settings',
                onAction: () => this.ctx.openPreferences(),
            }));
            return;
        }

        if (s.data === null) {
            this._toolbar.visible = false;
            if (s.error) {
                this._list.add_child(emptyState({
                    iconName: ERROR_ICONS[s.error.kind] ?? 'dialog-error-symbolic',
                    title: s.error.message,
                    hint: s.error.hint,
                    variant: 'error',
                }));
            } else {
                this._list.add_child(emptyState({iconName: 'content-loading-symbolic', title: 'Loading…'}));
            }
            return;
        }

        this._toolbar.visible = this.showToolbar(s.data);
        if (s.error)
            this._list.add_child(banner(`${s.error.message}. Showing last known data.`));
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
    expandable(key, title, summary, populate) {
        const row = vbox({style_class: 'opsdeck-row opsdeck-expandable', x_expand: true});
        const arrow = new St.Icon({style_class: 'opsdeck-disclosure'});
        summary.add_style_class_name('opsdeck-summary-line');
        summary.add_child(arrow);
        const toggle = new St.Button({child: summary, style_class: 'opsdeck-summary',
            x_expand: true, can_focus: true});
        row.add_child(toggle);
        let details;
        const sync = () => {
            const open = this._expanded.has(key);
            arrow.icon_name = open ? 'pan-down-symbolic' : 'pan-end-symbolic';
            toggle.accessible_name = `${open ? 'Collapse' : 'Expand'} ${title}`;
            if (open) {
                details = vbox({style_class: 'opsdeck-details', x_expand: true});
                const actions = hbox({style_class: 'opsdeck-row-actions'});
                populate(details, actions);
                details.add_child(actions);
                row.add_child(details);
                row.add_style_pseudo_class('checked');
            } else {
                details?.destroy();
                details = null;
                row.remove_style_pseudo_class('checked');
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

    detail(box, caption, value) {
        if (!value)
            return;
        const line = hbox({x_expand: true});
        line.add_child(label(caption, 'opsdeck-meta opsdeck-detail-key'));
        const text = label(value, 'opsdeck-detail-value', {x_expand: true});
        text.clutter_text.line_wrap = true;
        text.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        line.add_child(text);
        box.add_child(line);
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
     * @param {boolean} [o.opensWindow] - opens a browser/terminal: closes the
     *   menu first and doesn't refresh the source afterwards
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
                if (opensWindow)
                    this.ctx.closeMenu();
                this.ctx.runAction(this.id, key, run, {refresh: !opensWindow});
            },
        });
    }

    openUrlButton(url, accessibleName) {
        return this.actionButton({
            key: `open:${url}`, iconName: 'web-browser-symbolic', accessibleName,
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
            list.add_child(rowFn(item));
        if (items.length > maxRows)
            list.add_child(label(`… ${items.length - maxRows} more, refine the filter`, 'opsdeck-note'));
    }

    /** "Nothing matches …" while searching, otherwise the given empty state. */
    emptyResult(list, iconName, title, hint = '') {
        const q = this.query.trim();
        list.add_child(emptyState({iconName, title: q ? `Nothing matches “${q}”` : title, hint: q ? '' : hint}));
    }

    /** Section heading inside a list. */
    heading(list, text) {
        list.add_child(new St.Label({text, style_class: 'opsdeck-heading'}));
    }

    collapseAll() {
        this._expanded.clear();
    }

    destroy() {
        this.actor.destroy();
    }
}
