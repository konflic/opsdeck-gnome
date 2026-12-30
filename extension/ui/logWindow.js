// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {Scope} from '../lib/scope.js';
import {formatEntry, LEVELS, TIMES} from '../sources/logs.js';
import {button, copyButton, hbox, label, vbox} from './widgets.js';

// Store only line counts for trimming. The displayed text lives in one buffer.
const LIMIT = 2000;

export class LogWindow {
    constructor(parent, reader, source, onClose) {
        this._reader = reader;
        this._scope = new Scope();
        this._source = source;
        this.window = new Gtk.ApplicationWindow({application: parent.application, icon_name: parent.icon_name,
            title: `${source} · OpsDeck Logs`, default_width: 940, default_height: 560});
        this.window.connect('close-request', () => {
            this._cancel();
            this._scope.dispose();
            onClose();
            return false;
        });
        const header = new Gtk.HeaderBar({decoration_layout: ':minimize,maximize,close'});
        header.title_widget = new Adw.WindowTitle({title: source, subtitle: 'OpsDeck Logs'});
        header.pack_start(button({iconName: 'opsdeck-refresh', accessibleName: 'Reload latest entries',
            onClick: () => this._reset()}));
        this._live = new Gtk.ToggleButton({label: 'Pause', active: true, tooltip_text: 'Follow new journal entries'});
        this._live.connect('toggled', () => this._syncLive());
        header.pack_end(this._live);
        this.window.set_titlebar(header);

        const body = vbox({spacing: 0});
        this.window.child = body;
        const controls = hbox({css_classes: ['log-controls']});
        const filter = (options, hint, selected = 0) => {
            const menu = new Gtk.DropDown({model: Gtk.StringList.new(Object.keys(options)), selected, tooltip_text: hint});
            menu.connect('notify::selected', () => this._reset());
            controls.append(menu);
            return menu;
        };
        this._time = filter(TIMES, 'Time range');
        this._level = filter(LEVELS, 'Minimum severity', Object.keys(LEVELS).indexOf('All levels'));
        this._entry = new Gtk.SearchEntry({hexpand: true, placeholder_text: 'Search messages, processes, units or PIDs'});
        this._entry.connect('changed', () => this._reset(300));
        this._entry.connect('activate', () => this._reset());
        controls.append(this._entry);
        const find = new Gio.SimpleAction({name: 'find'});
        find.connect('activate', () => {
            this._entry.grab_focus();
            this._entry.select_region(0, -1);
        });
        this.window.add_action(find);
        this._copy = copyButton(() => this._buffer.text, 'Copy all displayed text', 'Copy all');
        controls.append(this._copy);
        body.append(controls);

        this._text = new Gtk.TextView({editable: false, monospace: true, wrap_mode: Gtk.WrapMode.WORD_CHAR,
            left_margin: 14, right_margin: 14, top_margin: 10, bottom_margin: 10, pixels_below_lines: 3,
            css_classes: ['log-stream']});
        this._buffer = this._text.buffer;
        this._scroll = new Gtk.ScrolledWindow({child: this._text, vexpand: true, hexpand: true});
        const adj = this._scroll.vadjustment;
        adj.connect('changed', () => {
            if (this._stick)
                this._bottom();
        });
        adj.connect('value-changed', () => {
            if (!this._scrollId && adj.upper - adj.page_size - adj.value >= 24)
                this._stick = false;
        });
        body.append(this._scroll);
        body.append(new Gtk.Separator());
        const footer = hbox({css_classes: ['log-footer']});
        this._older = button({label: 'Load older', onClick: () => this._load(true)});
        footer.append(this._older);
        this._status = label('', 'opsdeck-meta', {hexpand: true});
        footer.append(this._status);
        footer.append(button({label: 'Latest', accessibleName: 'Scroll to the newest entry',
            onClick: () => this._bottom()}));
        body.append(footer);
        this._reset();
    }

    _bottom() {
        // GTK measures wrapped lines in multiple passes. Apply the scroll
        // after layout so the text view cannot restore its old anchor over it.
        this._stick = true;
        this._scrollId = this._scope.clear(this._scrollId);
        this._scrollId = this._scope.timeout(20, () => {
            this._scrollId = 0;
            const adj = this._scroll.vadjustment;
            if (this._stick && !this._buffer.has_selection)
                adj.value = adj.upper - adj.page_size;
        });
    }

    _cancel() {
        this._stick = false;
        this._scrollId = this._scope.clear(this._scrollId);
        this._timer = this._scope.clear(this._timer);
        this._flushId = this._scope.clear(this._flushId);
        this._request?.cancel();
        this._stream?.cancel();
        this._request = this._stream = null;
        this._pending = [];
    }

    _reset(delay = 0) {
        this._cancel();
        this._options = {started: (GLib.get_real_time() / 1e6).toFixed(6), source: this._source, time: this._time.selected_item.string,
            level: this._level.selected_item.string, query: this._entry.get_text()};
        this._head = this._cursor = null;
        this._lines = [];
        this._buffer.text = '';
        this._error = '';
        this._ready = false;
        this._live.sensitive = this._options.time !== 'Previous boot';
        this._live.label = this._live.sensitive ? this._live.active ? 'Pause' : 'Resume' : 'History';
        this._older.sensitive = this._copy.sensitive = false;
        this._status.label = 'Searching…';
        if (delay)
            this._timer = this._scope.timeout(delay, () => this._load(false));
        else
            this._load(false);
    }

    async _load(older) {
        const request = new Gio.Cancellable();
        this._request = request;
        this._older.sensitive = false;
        this._status.label = older ? 'Searching older entries…' : 'Searching…';
        try {
            const page = await this._reader.fetch(this._options, older ? this._cursor : null, request);
            if (request.is_cancelled() || !page)
                return;
            this._cursor = page.cursor;
            this._older.label = page.paused ? 'Search older' : 'Load older';
            this._insert(page.entries.reverse(), older);
            if (!older) {
                this._head = page.head;
                this._ready = true;
                this._syncLive();
            }
        } catch (e) {
            if (!request.is_cancelled())
                this._error = e.message;
        } finally {
            if (!request.is_cancelled()) {
                this._request = null;
                this._update();
            }
        }
    }

    _syncLive() {
        if (!this._live.sensitive)
            return;
        this._live.label = this._live.active ? 'Pause' : 'Resume';
        if (!this._ready)
            return;
        this._stream?.cancel();
        this._stream = null;
        this._flush();
        this._error = '';
        if (this._live.active) {
            this._stream = new Gio.Cancellable();
            const ended = () => {
                this._live.active = false;
                this._error = 'Stream stopped. Resume or refresh to retry.';
                this._update();
            };
            try {
                this._reader.follow(this._options, this._head, this._stream, (cursor, entry) => {
                    this._head = cursor;
                    if (!entry)
                        return;
                    this._pending.push(entry);
                    if (!this._flushId)
                        this._flushId = this._scope.timeout(100, () => this._flush());
                    if (this._pending.length >= 250)
                        this._flush();
                }, ended);
            } catch {
                ended();
            }
        }
        this._update();
    }

    _flush() {
        this._flushId = this._scope.clear(this._flushId);
        if (this._pending.length) {
            this._insert(this._pending, false);
            this._pending = [];
            this._update();
        }
    }

    _insert(entries, older) {
        if (older) {
            const remaining = LIMIT - this._lines.length;
            if (remaining <= 0)
                return;
            entries = entries.slice(-remaining);
        }
        if (!entries.length)
            return;
        const buffer = this._buffer;
        const adj = this._scroll.vadjustment;
        const atEnd = adj.upper - adj.page_size - adj.value < 24 && !buffer.has_selection;
        const records = entries.map(e => formatEntry(e) + '\n');
        const counts = records.map(text => text.split('\n').length - 1);
        if (older) {
            this._stick = false;
            this._lines.unshift(...counts);
            buffer.insert(buffer.get_start_iter(), records.join(''), -1);
            this._scrollId = this._scope.clear(this._scrollId);
            this._scrollId = this._scope.timeout(20, () => {
                this._scrollId = 0;
                adj.value = 0;
            });
        } else {
            this._lines.push(...counts);
            buffer.insert(buffer.get_end_iter(), records.join(''), -1);
            if (this._lines.length > LIMIT) {
                const remove = this._lines.splice(0, this._lines.length - LIMIT).reduce((a, b) => a + b, 0);
                const [, end] = buffer.get_iter_at_line(remove);
                buffer.delete(buffer.get_start_iter(), end);
            }
            if (atEnd || !this._ready)
                this._bottom();
        }
    }

    _update() {
        const count = this._lines.length;
        this._copy.sensitive = count > 0;
        this._older.sensitive = Boolean(this._cursor && !this._request && count < LIMIT);
        const mode = this._stream ? 'Live' : this._live.sensitive ? 'Paused' : 'History';
        const total = count ? `${count} ${count === 1 ? 'entry' : 'entries'}` : 'No matches';
        this._status.label = this._error || `${mode} · ${total}${count >= LIMIT ? ' · Buffer full' : ''}`;
    }
}
