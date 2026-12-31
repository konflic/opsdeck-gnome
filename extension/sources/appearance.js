// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {run} from '../lib/subprocess.js';

const USER_THEMES = 'user-theme@gnome-shell-extensions.gcampax.github.com';
const HELPER = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('lib/themeInstaller.py').get_path();
const SCHEMAS = {
    'org.gnome.desktop.interface': ['color-scheme', 'accent-color', 'icon-theme', 'cursor-theme', 'cursor-size',
        'gtk-theme', 'font-name', 'document-font-name', 'monospace-font-name', 'text-scaling-factor'],
    'org.gnome.desktop.background': ['picture-uri', 'picture-uri-dark', 'picture-options'],
    'org.gnome.desktop.wm.preferences': ['titlebar-font', 'titlebar-uses-system-font'],
    'org.gnome.desktop.sound': ['theme-name', 'event-sounds'],
    'org.gnome.shell.extensions.user-theme': ['shell'],
};

export const THEMES = {'icon-theme': 'Icons', 'cursor-theme': 'Cursors', shell: 'GNOME Shell',
    'gtk-theme': 'GTK apps', 'theme-name': 'Sounds'};

export async function themeAction(action, ...args) {
    const result = await run(['/usr/bin/python3', '-IB', HELPER, action], {input: JSON.stringify(args), timeoutMs: 180000});
    if (!result.ok)
        throw new Error(result.stderr.trim() || 'Theme operation failed.');
    return JSON.parse(result.stdout);
}

function shellCall(method) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call('org.gnome.Shell.Extensions', '/org/gnome/Shell/Extensions',
            'org.gnome.Shell.Extensions', method, new GLib.Variant('(s)', [USER_THEMES]), null,
            Gio.DBusCallFlags.NONE, 4000, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).recursiveUnpack()[0]);
                } catch (e) {
                    reject(e);
                }
            });
    });
}

export class AppearanceSource {
    constructor(call = shellCall) {
        this._shellCall = call;
        this._monitors = [];
        this.keys = new Map();
        this.entries = [];
        this.history = [];
        this.shellEnabled = false;
        this._connections = [];
    }

    async load() {
        const [scan, info] = await Promise.all([themeAction('list'), this._shellCall('GetExtensionInfo').catch(() => ({}))]);
        this.entries = scan.entries;
        const addedFolders = this._folders && Object.keys(scan.watch).some(path => !Object.hasOwn(this._folders, path));
        this._folders = scan.watch;
        this.shellInstalled = Boolean(info.uuid);
        this.shellEnabled = info.state === 1;
        const schemas = Gio.SettingsSchemaSource.get_default();
        let shellSource = schemas;
        if (info.path && GLib.file_test(info.path + '/schemas/gschemas.compiled', GLib.FileTest.IS_REGULAR))
            shellSource = Gio.SettingsSchemaSource.new_from_directory(info.path + '/schemas', schemas, false);
        this.configure(schemas, shellSource);
        return addedFolders;
    }

    configure(schemas, shellSource = schemas) {
        this.disconnect();
        this.keys.clear();
        for (const [id, names] of Object.entries(SCHEMAS)) {
            const schema = (names.includes('shell') ? shellSource : schemas).lookup(id, true);
            if (!schema)
                continue;
            const settings = new Gio.Settings({settings_schema: schema});
            for (const key of names) {
                const name = key === 'shell' ? 'name' : key;
                if (schema.has_key(name))
                    this.keys.set(key, {settings, name, spec: schema.get_key(name)});
            }
        }
        this.shellEnabled &&= this.keys.has('shell');
    }

    watch(callback, rescan) {
        for (const [path, names] of Object.entries(this._folders)) {
            try {
                const monitor = Gio.File.new_for_path(path).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                monitor.connect('changed', (_m, file, other) => {
                    if (!names.length || names.includes(file?.get_basename()) || names.includes(other?.get_basename()))
                        rescan();
                });
                this._monitors.push(monitor);
            } catch {
                // Inaccessible folders can still be retried with Refresh.
            }
        }
        const shell = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.shell', true);
        if (shell) {
            const settings = new Gio.Settings({settings_schema: shell});
            for (const key of ['enabled-extensions', 'disabled-extensions', 'disable-user-extensions']) {
                if (shell.has_key(key)) {
                    this._connections.push([settings, settings.connect('changed::' + key, rescan)]);
                    settings.get_value(key);
                }
            }
        }
        for (const {settings, name} of this.keys.values()) {
            const signal = settings.connect('changed::' + name, () => {
                if (!this._writing)
                    callback();
            });
            this._connections.push([settings, signal]);
            settings.get_value(name);
        }
    }

    disconnect() {
        for (const monitor of this._monitors)
            monitor.cancel();
        this._monitors = [];
        for (const [settings, signal] of this._connections)
            settings.disconnect(signal);
        this._connections = [];
    }

    async setShellEnabled(enabled) {
        if (!await this._shellCall(enabled ? 'EnableExtension' : 'DisableExtension'))
            throw new Error('Could not change User Themes. Check GNOME Extensions.');
    }

    get(key) {
        const entry = this.keys.get(key);
        return entry?.settings.get_value(entry.name).deepUnpack();
    }

    available(key) {
        const entry = this.keys.get(key);
        return entry && entry.settings.is_writable(entry.name) && (key !== 'shell' || this.shellEnabled);
    }

    snapshot() {
        return Object.fromEntries([...this.keys.keys()].filter(k => k !== 'shell' || this.shellEnabled)
            .map(k => [k, this.get(k)]));
    }

    choices(key) {
        if (Object.hasOwn(THEMES, key)) {
            const names = this.entries.filter(e => e.kinds.includes(key)).map(e => e.name);
            if (key === 'shell')
                names.unshift('');
            return [...new Set(names)].sort((a, b) => a.localeCompare(b));
        }
        return this.keys.get(key).spec.get_range().deepUnpack()[1].deepUnpack();
    }

    validate(values) {
        if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length)
            throw new Error('Empty appearance profile.');
        for (const [key, value] of Object.entries(values)) {
            const entry = this.keys.get(key);
            if (!entry || typeof value !== typeof this.get(key) ||
                typeof value === 'string' && (value.length > 4096 || /[\r\n\0]/u.test(value)) ||
                key === 'cursor-size' && (!Number.isInteger(value) || value < 8 || value > 256) ||
                key === 'text-scaling-factor' && !(value >= 0.5 && value <= 3) ||
                key.startsWith('picture-uri') && value && !value.startsWith('file:///') ||
                (key.endsWith('font-name') || key === 'titlebar-font') && !value.trim() ||
                Object.hasOwn(THEMES, key) && (value.includes('/') || value.startsWith('.')))
                throw new Error(`Invalid or unsupported setting “${key}”.`);
            const variant = new GLib.Variant(entry.settings.get_value(entry.name).get_type_string(), value);
            if (!entry.spec.range_check(variant))
                throw new Error(`Unsupported value for ${key}.`);
        }
    }

    // Validate the entire change before writing. A null value means reset the
    // user override, including when undoing the first edit to a default.
    write(patch, {rollback = false} = {}) {
        const before = {};
        const changes = [];
        for (const [key, value] of Object.entries(patch)) {
            const entry = this.keys.get(key);
            if (!entry)
                throw new Error(`Unsupported setting “${key}”.`);
            const {settings, name} = entry;
            const previous = settings.get_user_value(name)?.deepUnpack() ?? null;
            if (value === null ? previous === null : value === this.get(key))
                continue;
            if (!this.available(key) && !(key === 'shell' && settings.is_writable(name) && (rollback || value === null)))
                throw new Error(key === 'shell' ? 'Enable User Themes first.' : `Cannot change ${key}.`);
            if (value !== null && !rollback) {
                this.validate({[key]: value});
                if (Object.hasOwn(THEMES, key) && !this.choices(key).includes(value))
                    throw new Error(`Install ${value} before applying this profile.`);
                if (key.startsWith('picture-uri') && value && Gio.File.new_for_uri(value).query_file_type(Gio.FileQueryInfoFlags.NONE, null) !== Gio.FileType.REGULAR)
                    throw new Error('The selected wallpaper is missing.');
            }
            before[key] = previous;
            changes.push([key, value]);
        }
        const set = (key, value) => {
            const {settings, name} = this.keys.get(key);
            if (value === null)
                settings.reset(name);
            else if (!settings.set_value(name, new GLib.Variant(settings.get_value(name).get_type_string(), value)))
                throw new Error(`Could not change ${key}.`);
        };
        this._writing = true;
        const done = [];
        try {
            for (const [key, value] of changes) {
                set(key, value);
                done.push(key);
            }
        } catch (e) {
            for (const key of done.reverse())
                set(key, before[key]);
            throw e;
        } finally {
            this._writing = false;
        }
        return before;
    }

    fallback(row) {
        const patch = {};
        for (const key of row.kinds) {
            if (this.get(key) !== row.name || this.entries.find(e => e.name === row.name && e.kinds.includes(key))?.path !== row.path)
                continue;
            const {settings, name} = this.keys.get(key);
            const standard = settings.get_default_value(name).deepUnpack();
            const other = this.entries.find(e => !e.user && e.kinds.includes(key) && e.name !== row.name);
            if (key === 'shell' || standard !== row.name && this.choices(key).includes(standard))
                patch[key] = null;
            else if (other)
                patch[key] = other.name;
            else
                throw new Error(`Choose a different ${THEMES[key]} theme first.`);
        }
        return patch;
    }
}
