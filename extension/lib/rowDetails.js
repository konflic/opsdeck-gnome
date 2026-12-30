// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';

// Each visible expanded row owns one cancellable lookup. Redrawing the
// view replaces its callback, so a late reply never updates an old widget.
export class RowDetails {
    constructor() {
        this._entries = new Map();
        this._queue = new Map();
        this._running = 0;
    }

    beginRender() {
        for (const entry of this._entries.values())
            entry.show = null;
    }

    endRender() {
        for (const [key, entry] of this._entries) {
            if (!entry.show)
                this.drop(key);
        }
    }

    drop(key) {
        const entry = this._entries.get(key);
        this._entries.delete(key);
        this._queue.delete(key);
        entry?.pending?.cancel();
    }

    clear() {
        for (const key of this._entries.keys())
            this.drop(key);
    }

    request(key, revision, load, show) {
        let entry = this._entries.get(key);
        if (!entry) {
            entry = {};
            this._entries.set(key, entry);
        }
        entry.show = show;
        if (entry.result)
            show(entry.result);
        if (entry.pending || (entry.result && entry.revision === revision))
            return;
        entry.revision = revision;
        entry.pending = new Gio.Cancellable();
        this._queue.set(key, load);
        this._drain();
    }

    // Restoring a folded subtree can reveal many previously open cards.
    // Avoid starting a process for each card at the same time.
    _drain() {
        while (this._running < 2 && this._queue.size) {
            const [key, load] = this._queue.entries().next().value;
            this._queue.delete(key);
            this._running++;
            this._load(key, this._entries.get(key), load).finally(() => {
                this._running--;
                this._drain();
            });
        }
    }

    async _load(key, entry, load) {
        try {
            entry.result = {value: await load(entry.pending)};
        } catch (error) {
            entry.result = {error};
        }
        if (this._entries.get(key) !== entry)
            return;
        entry.pending = null;
        entry.show(entry.result);
    }
}
