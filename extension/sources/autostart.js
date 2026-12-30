// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const GROUP = 'Desktop Entry';
const FLAGS = GLib.KeyFileFlags.KEEP_COMMENTS | GLib.KeyFileFlags.KEEP_TRANSLATIONS;
const changed = () => new Error('This entry changed. Refresh Autostart and try again.');

function read(file) {
    const info = file.query_info('standard::type,standard::size', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > 1024 * 1024)
        throw new Error('Unsupported file');
    const [, bytes, etag] = file.load_contents(null);
    const data = new GLib.KeyFile();
    data.load_from_data(new TextDecoder('utf-8', {fatal: true}).decode(bytes), bytes.length, FLAGS);
    if (!data.has_group(GROUP))
        throw new Error('Invalid desktop entry');
    return {data, etag};
}

function value(data, key, local = false) {
    try {
        return local ? data.get_locale_string(GROUP, key, null) : data.get_string(GROUP, key);
    } catch {
        return '';
    }
}

function describe(key, file, user, system) {
    const {data, etag} = read(file);
    const get = k => value(data, k);
    const yes = k => get(k).toLowerCase() === 'true';
    const name = value(data, 'Name', true) || key;
    const cmd = get('Exec');
    const enabled = !yes('Hidden') && get('X-GNOME-Autostart-enabled').toLowerCase() !== 'false';
    const desktops = (GLib.getenv('XDG_CURRENT_DESKTOP') || 'GNOME').split(':');
    const matches = k => get(k).split(';').some(s => s && desktops.includes(s));
    const managed = yes('X-GNOME-HiddenUnderSystemd') || yes('X-systemd-skip') ||
        Boolean(get('X-GNOME-Autostart-Phase') && get('X-GNOME-Autostart-Phase') !== 'Applications');
    let reason = '';
    if (managed)
        reason = 'Managed by the desktop session';
    else if ((get('OnlyShowIn') && !matches('OnlyShowIn')) || matches('NotShowIn'))
        reason = 'For another desktop environment';
    else if (get('TryExec') && !GLib.find_program_in_path(get('TryExec')))
        reason = 'Required executable unavailable';
    else if (!cmd || get('Type') !== 'Application')
        reason = 'No launch command';
    const condition = get('AutostartCondition');
    return {key, etag, path: file.get_path(), user, system, name, cmd, enabled, reason, condition,
        description: value(data, 'Comment', true), delay: get('X-GNOME-Autostart-Delay'),
        icon: get('Icon'), background: !user && (yes('NoDisplay') || Boolean(reason))};
}

export class AutostartSource {
    constructor(home = GLib.get_user_config_dir(), dirs = GLib.get_system_config_dirs()) {
        this._home = Gio.File.new_for_path(home).get_child('autostart');
        this._dirs = [this._home, ...dirs.map(dir => Gio.File.new_for_path(dir).get_child('autostart'))];
    }

    list() {
        const files = new Map();
        const errors = [];
        for (const dir of this._dirs) {
            let children;
            try {
                children = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                for (let info; (info = children.next_file(null));) {
                    const key = info.get_name();
                    if (!key.endsWith('.desktop') || key.startsWith('.'))
                        continue;
                    if (!files.has(key))
                        files.set(key, {file: dir.get_child(key), user: dir === this._home, system: false});
                    if (dir !== this._home)
                        files.get(key).system = true;
                }
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    errors.push(dir.get_path());
            } finally {
                children?.close(null);
            }
        }
        const entries = [];
        for (const [key, {file, user, system}] of files) {
            try {
                entries.push(describe(key, file, user, system));
            } catch {
                // A broken user file still masks the matching system entry.
                errors.push(key);
            }
        }
        entries.sort((a, b) => Number(b.user) - Number(a.user) || a.name.localeCompare(b.name));
        return {entries, errors};
    }

    applications() {
        return Gio.AppInfo.get_all().filter(app => app.should_show() && app.get_commandline() && app.get_id())
            .map(app => ({name: app.get_display_name(), cmd: app.get_commandline(), id: app.get_id(),
                icon: app.get_icon()?.get_names?.()[0] || ''}))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    _target(key) {
        if (key.includes('/') || key.startsWith('.') || !key.endsWith('.desktop'))
            throw new Error('Invalid desktop entry filename');
        if (!this._home.query_exists(null))
            this._home.make_directory_with_parents(null);
        if (this._home.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) !== Gio.FileType.DIRECTORY)
            throw new Error('The autostart folder must be a regular directory.');
        return this._home.get_child(key);
    }

    _current(item) {
        const file = item.user ? this._target(item.key) : Gio.File.new_for_path(item.path);
        const {etag, data} = read(file);
        if (!etag || etag !== item.etag)
            throw changed();
        return data;
    }

    _write(key, data, etag = null) {
        const file = this._target(key);
        const bytes = new TextEncoder().encode(data.to_data()[0]);
        if (etag) {
            file.replace_contents(bytes, etag, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } else {
            // An exclusive create prevents overwriting a newly added user file.
            const stream = file.create(Gio.FileCreateFlags.PRIVATE, null);
            try {
                stream.write_all(bytes, null);
            } finally {
                stream.close(null);
            }
        }
    }

    toggle(item) {
        if (item.reason)
            throw new Error(item.reason);
        const data = this._current(item);
        data.set_boolean(GROUP, 'Hidden', item.enabled);
        data.set_boolean(GROUP, 'X-GNOME-Autostart-enabled', !item.enabled);
        this._write(item.key, data, item.user ? item.etag : null);
    }

    save(item, {name, cmd, icon, id}) {
        if (item && (!item.user || item.reason))
            throw changed();
        name = name.trim();
        cmd = cmd.trim();
        if (!name || !cmd || /[\r\n]/u.test(name + cmd))
            throw new Error('Enter a name and a single-line command.');
        const [, argv] = GLib.shell_parse_argv(cmd);
        if (!GLib.find_program_in_path(argv[0]))
            throw new Error('Choose an installed executable or enter its full path.');
        const data = item ? this._current(item) : new GLib.KeyFile();
        const key = item?.key ?? id ?? `opsdeck-${GLib.uuid_string_random()}.desktop`;
        if (!item && this.list().entries.some(e => e.key === key || e.cmd === cmd))
            throw new Error('Already listed in Autostart. Enable or edit the existing entry.');
        data.set_string(GROUP, 'Type', 'Application');
        if (item && name !== item.name && data.get_locale_for_key(GROUP, 'Name', null))
            data.set_locale_string(GROUP, 'Name', data.get_locale_for_key(GROUP, 'Name', null), name);
        else if (!item || name !== item.name)
            data.set_string(GROUP, 'Name', name);
        data.set_string(GROUP, 'Exec', cmd);
        if (icon)
            data.set_string(GROUP, 'Icon', icon);
        this._write(key, data, item?.etag);
    }

    remove(item) {
        if (!item.user)
            throw new Error('System entries cannot be removed.');
        this._current(item);
        this._target(item.key).delete(null);
    }
}
