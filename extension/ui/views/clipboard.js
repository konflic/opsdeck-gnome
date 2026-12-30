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
        this._mask = button({iconName: 'opsdeck-hide', accessibleName: 'Hide all previews',
            onClick: () => ctx.settings.set_boolean('clipboard-hide-previews',
                !ctx.settings.get_boolean('clipboard-hide-previews'))});
        this.addToolbarButton(this._mask);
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

    build(list, {items, paused, masked}) {
        this._mask.icon_name = masked ? 'opsdeck-show' : 'opsdeck-hide';
        this._mask.tooltip_text = masked ? 'Show previews' : 'Hide all previews';
        this._entry.visible = !masked;
        this._mask.visible = masked !== undefined;
        if (masked && this.query) {
            this._entry.set_text('');
            return;
        }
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
            this.emptyResult(list, 'opsdeck-clipboard', paused ? 'Capture paused' : 'No copied text yet',
                paused ? 'Resume to remember new copies.' : 'Copy text or local files to add them here.');
            return;
        }
        for (const pinned of [true, false]) {
            const group = hits.filter(item => item.pinned === pinned);
            if (!group.length)
                continue;
            this._first ??= group[0].id;
            this.heading(list, pinned ? 'Pinned' : 'Recent');
            for (const item of group)
                list.append(this._row(item, full, masked));
        }
    }

    _row({id, text, pinned, time, files, hidden}, full, masked) {
        const row = hbox({css_classes: ['opsdeck-row', 'opsdeck-clip-row'], hexpand: true});
        const info = vbox({css_classes: ['opsdeck-row-info'], hexpand: true});
        const privateItem = masked || hidden || text === undefined;
        const paths = files && !privateItem ? text.split('\n') : [];
        const names = paths.map(path => path.split('/').pop() || '/');
        const title = privateItem ? '••••••••' : preview(files ? names.join(', ') : text);
        if (files)
            row.append(new Gtk.Image({icon_name: 'opsdeck-files', pixel_size: 20}));
        info.append(label(title, 'opsdeck-row-title', {hexpand: true}));
        let description = 'Hidden';
        if (!privateItem) {
            const count = files ? paths.length : Array.from(text).length;
            description = `${count} ${files ? 'file' : 'character'}${count === 1 ? '' : 's'}`;
        }
        info.append(label(`${formatAgo(time)} · ${description}`, 'opsdeck-meta'));
        const restore = new Gtk.Button({child: info, hexpand: true,
            css_classes: ['flat'], tooltip_text: privateItem ? 'Copy hidden item' : files ? preview(text) : 'Copy text'});
        restore.connect('clicked', () => this._restore(id));
        row.append(restore);
        const styleClass = 'opsdeck-button opsdeck-button-icon-only';
        if (!masked && hidden !== undefined) {
            row.append(button({iconName: hidden ? 'opsdeck-show' : 'opsdeck-hide', styleClass,
                accessibleName: hidden ? 'Show preview' : 'Hide preview',
                onClick: () => this._source.toggleHidden(id)}));
        }
        row.append(button({iconName: 'opsdeck-copy', styleClass,
            accessibleName: files ? 'Copy files' : 'Copy text', onClick: () => this._restore(id)}));
        row.append(button({
            iconName: pinned ? 'opsdeck-starred' : 'opsdeck-star',
            styleClass: styleClass + (pinned ? ' opsdeck-pinned' : ''),
            sensitive: pinned || !full,
            accessibleName: pinned ? 'Unpin item' : full ? 'Pin limit reached' : 'Pin item',
            onClick: () => this._source.togglePin(id),
        }));
        row.append(button({
            iconName: 'opsdeck-delete', styleClass: styleClass + ' opsdeck-button-danger',
            accessibleName: 'Remove from history', onClick: () => this._source.remove(id),
        }));
        return row;
    }
}
