// SPDX-License-Identifier: MIT

export const MAX_BYTES = 64 * 1024;

// Only accept plain text. Check the entire offer before requesting any data.
export function textFormat(types) {
    if (!types?.length || types.some(t =>
        /gnome-copied-files|x-kde-cutselection|text\/uri-list|application\/x-keepass|password|sensitive|secret|concealed/i.test(t)))
        return null;
    const utf8 = types.find(t => /^text\/plain;\s*charset="?utf-8"?$/i.test(t));
    return utf8 ?? types.find(t => t === 'UTF8_STRING') ??
        types.find(t => t.toLowerCase() === 'text/plain') ?? null;
}

export function decodeText(bytes) {
    if (!bytes?.length || bytes.length > MAX_BYTES || bytes.includes(0))
        return null;
    try {
        const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
        return text.trim() ? text : null;
    } catch {
        return null;
    }
}

export function preview(text) {
    const short = text.trim().slice(0, 181).replace(/[\u202a-\u202e\u2066-\u2069]/gu, '')
        .replace(/\s+/gu, ' ');
    if (short.length <= 180)
        return short;
    // Keep an emoji or other surrogate pair intact at the cut.
    return short.slice(0, 180).replace(/[\uD800-\uDBFF]$/u, '') + '…';
}

// Pinned items are separate from the recent limit. Never silently evict a pin.
export const MAX_PINS = 20;
export class ClipHistory {
    constructor(limit) {
        this.limit = limit;
        this.items = [];
        this._next = 1;
    }

    add(text) {
        if (!text)
            return;
        const old = this.items.find(item => item.text === text);
        if (old)
            this.remove(old.id);
        this.items.unshift({id: old?.id ?? this._next++, text, pinned: old?.pinned ?? false, time: Date.now()});
        this.trim(this.limit);
    }

    trim(limit) {
        this.limit = limit;
        let recent = 0;
        this.items = this.items.filter(item => item.pinned || ++recent <= limit);
    }

    togglePin(id) {
        const item = this.items.find(i => i.id === id);
        if (!item || (!item.pinned && this.items.filter(i => i.pinned).length >= MAX_PINS))
            return false;
        this.remove(id);
        this.items.unshift({...item, pinned: !item.pinned});
        this.trim(this.limit);
        return true;
    }

    remove(id) {
        this.items = this.items.filter(i => i.id !== id);
    }

    clear() {
        this.items = [];
    }
}
