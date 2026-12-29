// SPDX-License-Identifier: MIT

import St from 'gi://St';

import {MAX_PINS, preview} from '../../lib/clipboard.js';
import {formatAgo, matchesQuery} from '../../lib/format.js';
import {button, hbox, label, vbox} from '../widgets.js';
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
        this._entry.clutter_text.connect('activate', () => {
            if (this._first !== null)
                this._restore(this._first);
        });
    }

    focus() {
        this._entry.grab_key_focus();
    }

    hideHistory() {
        if (this.query)
            this._entry.set_text('');
        this._list.destroy_all_children();
        this._first = null;
    }

    _restore(id) {
        this._source.copy(id);
        this.ctx.closeMenu();
    }

    build(list, {items, paused}) {
        this._pause.label = paused ? 'Resume' : 'Pause';
        this._pause.accessible_name = paused ? 'Resume capture' : 'Pause capture';
        const armed = this.ctx.confirm.isArmed('clipboard:clear');
        this._clear.visible = items.length > 0;
        this._clear.label = armed ? 'Clear all?' : 'Clear all';
        this._clear.style_class = 'opsdeck-button opsdeck-button-danger' + (armed ? ' opsdeck-armed' : '');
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
                list.add_child(this._row(item, full));
        }
    }

    _row({id, text, pinned, time}, full) {
        const row = hbox({style_class: 'opsdeck-row opsdeck-clip-row', x_expand: true});
        const info = vbox({style_class: 'opsdeck-row-info', x_expand: true});
        const title = preview(text);
        info.add_child(label(title, 'opsdeck-row-title', {x_expand: true}));
        const length = Array.from(text).length;
        info.add_child(label(`${formatAgo(time)} · ${length} ${length === 1 ? 'character' : 'characters'}`, 'opsdeck-meta'));
        const restore = new St.Button({child: info, x_expand: true, can_focus: true,
            style_class: 'opsdeck-clip-text', accessible_name: `Copy ${title}`});
        restore.connect('clicked', () => this._restore(id));
        row.add_child(restore);
        const styleClass = 'opsdeck-button opsdeck-button-icon-only';
        row.add_child(button({iconName: 'edit-copy-symbolic', styleClass,
            accessibleName: 'Copy text', onClick: () => this._restore(id)}));
        row.add_child(button({
            iconName: pinned ? 'starred-symbolic' : 'non-starred-symbolic',
            styleClass: styleClass + (pinned ? ' opsdeck-pinned' : ''),
            sensitive: pinned || !full,
            accessibleName: pinned ? 'Unpin item' : full ? 'Pin limit reached' : 'Pin item',
            onClick: () => this._source.togglePin(id),
        }));
        row.add_child(button({
            iconName: 'edit-delete-symbolic', styleClass: styleClass + ' opsdeck-button-danger',
            accessibleName: 'Remove from history', onClick: () => this._source.remove(id),
        }));
        return row;
    }
}
