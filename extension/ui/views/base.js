// SPDX-License-Identifier: MIT
//
// Base class for a tab. Owns a persistent toolbar (search entry, buttons)
// and a list area that is rebuilt on every render, so typing in the search
// box is never interrupted by background refreshes.

import Pango from 'gi://Pango';
import Gtk from 'gi://Gtk?version=4.0';

import {banner, button, clear, emptyState, hbox, label, vbox} from '../widgets.js';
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
        this.actor = vbox({css_classes: ['opsdeck-view'], hexpand: true});

        this._toolbar = hbox({css_classes: ['opsdeck-toolbar'], hexpand: true, visible: false});
        if (searchHint) {
            this._entry = new Gtk.Entry({placeholder_text: searchHint, hexpand: true,
                primary_icon_name: 'edit-find-symbolic'});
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

    get query() {
        return this._entry?.get_text() ?? '';
    }

    /** Add a button to the right of the search entry. */
    addToolbarButton(widget) {
        this._toolbar.append(widget);
    }

    render() {
        const s = this.ctx.hub.state[this.id];
        clear(this._list);

        if (!s.enabled) {
            this._toolbar.visible = false;
            this._list.append(emptyState({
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
                this._list.append(emptyState({
                    iconName: ERROR_ICONS[s.error.kind] ?? 'dialog-error-symbolic',
                    title: s.error.message,
                    hint: s.error.hint,
                    variant: 'error',
                }));
            } else {
                this._list.append(emptyState({iconName: 'content-loading-symbolic', title: 'Loading…'}));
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
    expandable(key, title, summary, populate, prefix = null) {
        const row = vbox({css_classes: ['opsdeck-row', 'opsdeck-expandable'], hexpand: true});
        const arrow = new Gtk.Image();
        summary.add_css_class('opsdeck-summary-line');
        summary.append(arrow);
        const toggle = new Gtk.Button({child: summary, css_classes: ['flat', 'opsdeck-summary'], hexpand: true});
        if (prefix) {
            const header = hbox({spacing: 0});
            header.append(prefix);
            header.append(toggle);
            row.append(header);
        } else {
            row.append(toggle);
        }
        let details;
        const sync = () => {
            const open = this._expanded.has(key);
            arrow.icon_name = open ? 'pan-down-symbolic' : 'pan-end-symbolic';
            toggle.tooltip_text = `${open ? 'Collapse' : 'Expand'} ${title}`;
            if (open) {
                details = vbox({css_classes: ['opsdeck-details'], hexpand: true});
                const actions = hbox({css_classes: ['opsdeck-row-actions']});
                populate(details, actions);
                details.append(actions);
                row.append(details);
                row.add_css_class('checked');
            } else {
                if (details)
                    row.remove(details);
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
