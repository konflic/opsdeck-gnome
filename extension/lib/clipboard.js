// SPDX-License-Identifier: MIT

import GLib from 'gi://GLib';

export const MAX_BYTES = 64 * 1024;

export const FILES = 'x-special/gnome-copied-files';
const URI_LIST = 'text/uri-list';
const sensitive = t => /application\/x-keepass|password|sensitive|secret|concealed/i.test(t);

export function clipboardFormat(types) {
    if (!types?.length || types.some(sensitive))
        return null;
    if (types.includes(FILES))
        return FILES;
    if (types.some(t => /x-kde-cutselection/i.test(t)))
        return null;
    return types.includes(URI_LIST) ? URI_LIST : textFormat(types);
}

// Only local references. Do not stat, open, or transfer file contents.
export function parseFiles(format, text) {
    const lines = text.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
    if (format === FILES && lines.shift() !== 'copy')
        return null;
    if (!lines.length)
        return null;
    try {
        const paths = lines.map(uri => {
            if (!/^file:\/\/\//i.test(uri) || /[?#]/.test(uri))
                throw new Error('Not a local file');
            const [path] = GLib.filename_from_uri(uri);
            if (/[\r\n]/.test(path))
                throw new Error('Ambiguous path');
            return path;
        });
        return paths.join('\n');
    } catch {
        return null;
    }
}

export function fileOffer(paths) {
    return ['copy', ...paths.split('\n').map(path => GLib.filename_to_uri(path, null))].join('\n');
}

export function isFileFormat(format) {
    return format === FILES || format === URI_LIST;
}

export function textFormat(types) {
    if (!types?.length || types.some(t => sensitive(t) || isFileFormat(t) || /x-kde-cutselection/i.test(t)))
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

    add(text, files = false) {
        if (!text)
            return;
        const old = this.items.find(item => item.text === text && item.files === files);
        if (old)
            this.remove(old.id);
        this.items.unshift({id: old?.id ?? this._next++, text, files, hidden: old?.hidden ?? false,
            pinned: old?.pinned ?? false, time: Date.now()});
        this.trim(this.limit);
    }

    trim(limit) {
        this.limit = limit;
        let recent = 0;
        this.items = this.items.filter(item => item.pinned || ++recent <= limit);
    }

    // Redact before crossing the pipe to the GTK window, including file names.
    previews(masked) {
        return this.items.map(({text, ...item}) => masked || item.hidden ? item : {...item, text});
    }

    toggleHidden(id) {
        const item = this.items.find(i => i.id === id);
        if (item)
            item.hidden = !item.hidden;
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
