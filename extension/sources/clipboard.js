// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {ClipHistory, decodeText, MAX_BYTES, textFormat} from '../lib/clipboard.js';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;

export class ClipboardSource {
    constructor(settings, scope) {
        this._settings = settings;
        this._scope = scope;
        this._history = new ClipHistory(settings.get_int('clipboard-limit'));
    }

    // The hub subscribes only while this module is enabled. Never import
    // what was on the clipboard at startup, before opt-in or during pause.
    watch(changed) {
        this._changed = changed;
        this._selection = global.display.get_selection();
        this._limitId = this._settings.connect('changed::clipboard-limit', () => {
            this._history.trim(this._settings.get_int('clipboard-limit'));
            changed();
        });
        this._history.trim(this._settings.get_int('clipboard-limit'));
        this._pauseId = this._settings.connect('changed::clipboard-paused', () => {
            this._syncCapture();
            changed();
        });
        this._syncCapture();
    }

    _syncCapture() {
        this._stopCapture();
        if (this._settings.get_boolean('clipboard-paused'))
            return;
        this._ownerId = this._selection.connect('owner-changed', (selection, type, owner) => {
            if (type !== CLIPBOARD)
                return;
            this._cancelRead();
            if (!owner || this._scope.disposed)
                return;
            const format = textFormat(selection.get_mimetypes(type));
            if (format)
                this._read(format);
        });
    }

    _read(format) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        const request = new Gio.Cancellable();
        this._pending = request;
        this._deadline = this._scope.timeout(3000, () => {
            this._deadline = 0;
            this._cancelRead();
        });
        // Read one byte beyond the limit to detect truncation.
        this._selection.transfer_async(CLIPBOARD, format, MAX_BYTES + 1, stream, request,
            (selection, result) => {
                try {
                    const ok = selection.transfer_finish(result);
                    stream.close(null);
                    if (!ok || this._pending !== request || this._scope.disposed)
                        return;
                    const text = decodeText(stream.steal_as_bytes().get_data());
                    if (text) {
                        this._history.add(text);
                        this._changed();
                    }
                } catch {
                    // Sources can disappear mid-copy. Never log clipboard data.
                } finally {
                    if (this._pending === request) {
                        this._deadline = this._scope.clear(this._deadline);
                        this._pending = null;
                    }
                }
            });
    }

    _cancelRead() {
        this._deadline = this._scope.clear(this._deadline);
        const pending = this._pending;
        this._pending = null;
        pending?.cancel();
    }

    _stopCapture() {
        this._cancelRead();
        if (this._ownerId)
            this._selection.disconnect(this._ownerId);
        this._ownerId = 0;
    }

    fetch() {
        return {items: this._history.items, paused: this._settings.get_boolean('clipboard-paused')};
    }

    count(data) {
        return data.items.length;
    }

    copy(id) {
        const item = this._history.items.find(i => i.id === id);
        if (item)
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.text);
    }

    togglePin(id) {
        this._history.togglePin(id);
        this._changed();
    }

    remove(id) {
        this._history.remove(id);
        this._changed();
    }

    clear() {
        this._cancelRead();
        this._history.clear();
        this._changed();
    }

    unwatch() {
        this._stopCapture();
        if (this._limitId)
            this._settings.disconnect(this._limitId);
        if (this._pauseId)
            this._settings.disconnect(this._pauseId);
        this._limitId = this._pauseId = 0;
        this._history.clear();
        this._selection = this._changed = null;
    }

    destroy() {
        this.unwatch();
    }
}
