// SPDX-License-Identifier: MIT

import Gtk from 'gi://Gtk?version=4.0';

import {MAX_PINS, preview} from '../../lib/clipboard.js';
import {formatAgo, matchesQuery} from '../../lib/format.js';
import {button, clear, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

export class ClipboardView extends SourceView {
    constructor(ctx) {
        super(ctx, 'clipboard', {searchHint: 'Search history'});
        this._source = ctx.hub.sources.clipboard;
        this._pause = button({
            label: 'Pause', accessibleName: 'Pause capture',
            onClick: () => ctx.settings.set_boolean('clipboard-paused',
                !ctx.settings.get_boolean('clipboard-paused')),
        });
        this.addToolbarButton(this._pause);
        this._clear = button({
            label: 'Clear all', accessibleName: 'Clear all items including pins',
            styleClass: 'opsdeck-button opsdeck-button-danger',
            onClick: () => {
                if (ctx.confirm.confirm('clipboard:clear')) {
                    this._source.clear();
                    this._entry.set_text('');
                }
            },
        });
        this.addToolbarButton(this._clear);
        this._entry.connect('activate', () => {
            if (this._first !== null)
                this._restore(this._first);
        });
    }

    focus() {
        this._entry.grab_focus();
    }

    hideHistory() {
        if (this.query)
            this._entry.set_text('');
        clear(this._list);
        this._first = null;
    }

    _restore(id) {
        this._source.copy(id);
        this._entry.set_text('');
    }

    build(list, {items, paused}) {
        this._pause.label = paused ? 'Resume' : 'Pause';
        this._pause.accessible_name = paused ? 'Resume capture' : 'Pause capture';
        const armed = this.ctx.confirm.isArmed('clipboard:clear');
        this._clear.visible = items.length > 0;
        this._clear.label = armed ? 'Clear all?' : 'Clear all';
        this._clear[armed ? 'add_css_class' : 'remove_css_class']('destructive-action');
        const hits = items.filter(item => matchesQuery(this.query, item.text));
        const full = items.filter(i => i.pinned).length >= MAX_PINS;
        this._first = null;
        if (!hits.length) {
            this.emptyResult(list, 'edit-paste-symbolic', paused ? 'Capture paused' : 'No copied text yet',
                paused ? 'Resume to remember new copies.' : 'Copy plain text to add it here.');
            return;
        }
        for (const pinned of [true, false]) {
            const group = hits.filter(item => item.pinned === pinned);
            if (!group.length)
                continue;
            this._first ??= group[0].id;
            this.heading(list, pinned ? 'Pinned' : 'Recent');
            for (const item of group)
                list.append(this._row(item, full));
        }
    }

    _row({id, text, pinned, time}, full) {
        const row = hbox({css_classes: ['opsdeck-row', 'opsdeck-clip-row'], hexpand: true});
        const info = vbox({css_classes: ['opsdeck-row-info'], hexpand: true});
        const title = preview(text);
        info.append(label(title, 'opsdeck-row-title', {hexpand: true}));
        const length = Array.from(text).length;
        info.append(label(`${formatAgo(time)} · ${length} ${length === 1 ? 'character' : 'characters'}`, 'opsdeck-meta'));
        const restore = new Gtk.Button({child: info, hexpand: true,
            css_classes: ['flat'], tooltip_text: `Copy ${title}`});
        restore.connect('clicked', () => this._restore(id));
        row.append(restore);
        const styleClass = 'opsdeck-button opsdeck-button-icon-only';
        row.append(button({iconName: 'edit-copy-symbolic', styleClass,
            accessibleName: 'Copy text', onClick: () => this._restore(id)}));
        row.append(button({
            iconName: pinned ? 'starred-symbolic' : 'non-starred-symbolic',
            styleClass: styleClass + (pinned ? ' opsdeck-pinned' : ''),
            sensitive: pinned || !full,
            accessibleName: pinned ? 'Unpin item' : full ? 'Pin limit reached' : 'Pin item',
            onClick: () => this._source.togglePin(id),
        }));
        row.append(button({
            iconName: 'edit-delete-symbolic', styleClass: styleClass + ' opsdeck-button-danger',
            accessibleName: 'Remove from history', onClick: () => this._source.remove(id),
        }));
        return row;
    }
}
