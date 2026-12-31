// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {matchesQuery} from '../../lib/format.js';
import {run} from '../../lib/subprocess.js';
import {THEMES} from '../../sources/appearance.js';
import {banner, button, chip, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';
import {IconPicker, IconPreviews} from './iconPicker.js';
import {ThemeLibrary} from './themeLibrary.js';

const USER_THEMES_URL = 'https://extensions.gnome.org/extension/19/user-themes/';
const TITLES = {
    ...THEMES, 'color-scheme': 'Color scheme', 'accent-color': 'Accent color',
    'cursor-size': 'Cursor size', 'event-sounds': 'Event sounds',
    'picture-uri': 'Wallpaper', 'picture-uri-dark': 'Dark wallpaper', 'picture-options': 'Position',
    'font-name': 'Interface', 'document-font-name': 'Documents', 'monospace-font-name': 'Monospace',
    'titlebar-font': 'Title bars', 'titlebar-uses-system-font': 'Use system title font',
    'text-scaling-factor': 'Text scaling',
};

function dropdown(names, selected, callback) {
    const menu = new Gtk.DropDown({model: Gtk.StringList.new(names), selected, enable_search: names.length > 8,
        valign: Gtk.Align.CENTER});
    const factory = new Gtk.SignalListItemFactory();
    factory.connect('setup', (_factory, item) => {
        item.child = label('', '', {max_width_chars: 22});
    });
    factory.connect('bind', (_factory, item) => {
        item.child.label = item.item.string;
        item.child.tooltip_text = item.item.string;
    });
    menu.factory = factory;
    menu.connect('notify::selected', () => callback(menu.selected));
    return menu;
}

function preview(row, previews) {
    const box = hbox({spacing: 4, valign: Gtk.Align.CENTER});
    if (row?.kinds.includes('icon-theme'))
        box.append(previews.strip(row.name));
    if (row?.cursor) {
        const [width, height, encoded] = row.cursor;
        const texture = Gdk.MemoryTexture.new(width, height, Gdk.MemoryFormat.B8G8R8A8_PREMULTIPLIED,
            new GLib.Bytes(GLib.base64_decode(encoded)), width * 4);
        box.append(new Gtk.Image({paintable: texture, pixel_size: 30}));
    }
    return box;
}

export class AppearanceView extends SourceView {
    constructor(ctx) {
        super(ctx, 'appearance', {searchHint: 'Search themes'});
        this.source = ctx.hub.sources.appearance;
        this.library = new ThemeLibrary(this);
        this._previews = new IconPreviews(ctx.scope);
        this._wallpapers = new Map();
        this._tab = 0;
        const tabs = hbox({homogeneous: true, spacing: 4});
        this.actor.prepend(tabs);
        this._tabs = ['Overview', 'Installed', 'Profiles'].map((name, i) => {
            const item = button({label: name, styleClass: 'opsdeck-button opsdeck-column', onClick: () => {
                this._tab = i;
                this._entry.text = '';
                this.ctx.scrollTop();
                this.render();
            }});
            tabs.append(item);
            return item;
        });
        this._filter = dropdown(['All types', ...Object.values(THEMES)], 0, () => this.render());
        this.addToolbarButton(this._filter);
        this._undo = button({label: 'Undo', onClick: () => this._change(this.source.history.at(-1), true)});
        this.addToolbarButton(this._undo);
        this._reset = button({label: 'Restore defaults', onClick: () => this.dialog('Restore appearance defaults?',
            'Reset all writable desktop settings shown here. Installed themes and profiles will stay.',
            null, 'Reset', () => this._change(Object.fromEntries([...this.source.keys.keys()]
                .filter(key => this.source.available(key)).map(key => [key, null]))))});
        this.addToolbarButton(this._reset);
        this._install = button({label: 'Install…', styleClass: 'suggested-action', onClick: () => this.library.install()});
        this.addToolbarButton(this._install);
        const drop = Gtk.DropTarget.new(Gio.File.$gtype, Gdk.DragAction.COPY);
        drop.connect('drop', (_target, file) => {
            if (!file.get_path() || !this._loaded || this.busy || this._dialog)
                return false;
            this.library.inspect(file.get_path());
            return true;
        });
        this.actor.add_controller(drop);
    }

    cancelDetails() {
        super.cancelDetails();
        this._dialog?.response('cancel');
        this._picker?.close();
        this._chooser?.destroy();
        this._chooser = null;
        this._pending = this.ctx.scope.clear(this._pending);
        this._rescan = this.ctx.scope.clear(this._rescan);
        this.source.disconnect();
        this._previews.clear();
        this._wallpapers.clear();
        this._live = false;
        this._loaded = false;
        this._error = '';
    }

    async work(message, action, quiet = false) {
        if (this.busy)
            return;
        this.busy = message;
        if (quiet)
            this.actor.sensitive = false;
        else
            this.render();
        try {
            await action();
        } catch (e) {
            if (this._live)
                this.ctx.toast(e.message);
        } finally {
            this.busy = '';
            if (quiet && !this.ctx.scope.disposed)
                this.actor.sensitive = true;
            if (this._live)
                this.render();
        }
    }

    refresh() {
        if (!this.busy && this._live) {
            this._loaded = false;
            this._error = '';
            this.render();
        }
    }

    _rescanSoon() {
        if (!this._live)
            return;
        this.ctx.scope.clear(this._rescan);
        this._rescan = this.ctx.scope.timeout(300, async () => {
            this._rescan = 0;
            if (this.busy || this._dialog || this._chooser) {
                this._rescanSoon();
                return;
            }
            await this.work('Updating themes…', () => this._load(), true);
            if (this._live)
                this._picker?.refresh();
        });
    }

    async _load() {
        this._rescan = this.ctx.scope.clear(this._rescan);
        try {
            const addedFolders = await this.source.load();
            if (this._live) {
                this._previews.clear();
                this._error = '';
                this._loaded = true;
                this.source.watch(() => {
                    if (this._live && !this._pending)
                        this._pending = this.ctx.scope.timeout(50, () => {
                            this._pending = 0;
                            if (this._live)
                                this.render();
                        });
                }, () => this._rescanSoon());
                // An unpacker may have populated new subfolders between the
                // directory scan and attaching their first monitors.
                if (addedFolders)
                    this._rescanSoon();
            }
        } catch (e) {
            this._error = e.message;
        }
    }

    _renderList() {
        if (!this.ctx.hub.state.appearance.enabled)
            return super._renderList();
        this._live = true;
        this._tabs.forEach((tab, i) => tab[i === this._tab ? 'add_css_class' : 'remove_css_class']('checked'));
        this._toolbar.visible = true;
        this._toolbar.sensitive = this._loaded && !this.busy;
        this._entry.visible = this._tab !== 0;
        this._entry.placeholder_text = this._tab === 2 ? 'Search profiles' : 'Search themes';
        this._filter.visible = this._tab === 1;
        this._install.visible = this._tab !== 2;
        this._reset.visible = this._tab === 0;
        this._undo.visible = this._tab === 0 || this._tab === 1;
        this._undo.sensitive = this.source.history.length > 0;
        if (this.busy) {
            this._list.append(emptyState({title: this.busy}));
        } else if (this._error) {
            this._list.append(banner(this._error));
        } else if (!this._loaded) {
            this.work('Reading desktop themes…', () => this._load());
        } else if (this._tab === 0) {
            this._overview();
        } else if (this._tab === 1) {
            this._installed();
        } else {
            this._profiles();
        }
    }

    dialog(heading, body, child, accept, callback, cancel = null) {
        const dialog = new Adw.MessageDialog({transient_for: this.ctx.window, modal: true, heading, body});
        this._dialog = dialog;
        if (child)
            dialog.extra_child = child;
        dialog.add_response('cancel', cancel ? 'Revert' : 'Cancel');
        dialog.close_response = 'cancel';
        if (accept) {
            dialog.add_response('ok', accept);
            if (['Remove', 'Replace', 'Reset'].includes(accept))
                dialog.set_response_appearance('ok', Adw.ResponseAppearance.DESTRUCTIVE);
        }
        dialog.connect('response', (_d, response) => {
            this._dialog = null;
            this.ctx.scope.clear(dialog._revertTimer);
            dialog.transient_for = null;
            dialog.destroy();
            try {
                if (response === 'ok')
                    callback();
                else
                    cancel?.();
            } catch (e) {
                this.ctx.toast(e.message);
            }
        });
        dialog.present();
        return dialog;
    }

    choose(title, mode, action) {
        const chooser = this._chooser = new Gtk.FileChooserNative({title, transient_for: this.ctx.window, modal: true,
            action: Gtk.FileChooserAction[mode]});
        if (['Wallpaper', 'Dark wallpaper'].includes(title)) {
            const filter = new Gtk.FileFilter({name: 'Images'});
            filter.add_pixbuf_formats();
            chooser.add_filter(filter);
        }
        if (mode === 'SAVE')
            chooser.set_current_name('appearance.json');
        chooser.connect('response', (_dialog, response) => {
            const file = chooser.get_file();
            chooser.destroy();
            this._chooser = null;
            if (response === Gtk.ResponseType.ACCEPT && this._live) {
                if (file?.get_path())
                    action(file);
                else
                    this.ctx.toast('Choose a local file or folder.');
            }
        });
        chooser.show();
    }

    _change(patch, undo = false) {
        if (!patch)
            return;
        try {
            const before = this.source.write(patch);
            const keep = () => {
                if (undo)
                    this.source.history.pop();
                else if (Object.keys(before).length) {
                    this.source.history.push(before);
                    if (this.source.history.length > 50)
                        this.source.history.shift();
                }
                this.render();
            };
            if (Object.hasOwn(before, 'shell')) {
                this._confirmShell(keep, () => {
                    this.source.write(before, {rollback: true});
                    this.render();
                });
            } else {
                keep();
            }
        } catch (e) {
            this.ctx.toast(e.message);
            this.render();
        }
    }

    _overview() {
        const list = this._list;
        this.heading(list, 'Desktop');
        for (const key of ['color-scheme', 'accent-color', 'picture-uri', 'picture-uri-dark', 'picture-options'])
            this._setting(key);
        this.heading(list, 'Themes');
        for (const key of ['icon-theme', 'cursor-theme', 'cursor-size'])
            this._setting(key);
        this._userThemes();
        for (const key of ['gtk-theme', 'theme-name', 'event-sounds'])
            this._setting(key);
        list.append(label('GTK themes affect compatible apps. Many modern apps follow the color scheme instead.',
            'opsdeck-meta', {wrap: true, ellipsize: 0}));
        this.heading(list, 'Fonts');
        for (const key of ['font-name', 'document-font-name', 'monospace-font-name', 'titlebar-uses-system-font',
            'titlebar-font', 'text-scaling-factor'])
            this._setting(key);
    }

    _thumbnail(key, file, picture) {
        file.read_async(GLib.PRIORITY_DEFAULT, null, (f, result) => {
            let stream;
            try {
                stream = f.read_finish(result);
            } catch {
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 108, 76, true, null, (_s, loaded) => {
                try {
                    const texture = Gdk.Texture.new_for_pixbuf(GdkPixbuf.Pixbuf.new_from_stream_finish(loaded));
                    if (this._live && picture.get_parent()) {
                        picture.paintable = texture;
                        this._wallpapers.set(key, {value: file.get_uri(), texture});
                    }
                } catch {
                    // A missing thumbnail must not prevent changing the wallpaper.
                } finally {
                    stream.close(null);
                }
            });
        });
    }

    _userThemes() {
        const src = this.source;
        const line = hbox({css_classes: ['opsdeck-usage']});
        const text = vbox({spacing: 2, hexpand: true});
        const saved = src.get('shell') || 'Default';
        text.append(label('User Themes', 'heading'));
        line.append(text);
        if (!src.shellInstalled) {
            text.append(label('Required for custom GNOME Shell themes', 'opsdeck-meta'));
            line.append(this.openUrlButton(USER_THEMES_URL, 'Get User Themes'));
        } else {
            const enabled = src.shellEnabled;
            const state = enabled ? 'On · Controls GNOME Shell colors and styling' : 'Off · Saved theme: ' + saved;
            text.append(label(state, 'opsdeck-meta', {tooltip_text: state}));
            line.append(button({label: enabled ? 'Disable…' : 'Enable…', sensitive: src.keys.has('shell'),
                accessibleName: enabled ? 'Disable User Themes' : 'Enable User Themes',
                onClick: () => this.dialog(enabled ? 'Disable User Themes?' : 'Enable User Themes?',
                    enabled ? 'GNOME will restore its normal Shell styling. Your saved theme will stay available.' :
                        'GNOME will immediately load “' + saved + '”. This can change the panel, menus and background colors.',
                    null, enabled ? 'Disable' : 'Enable', () => this._toggleThemes(!enabled))}));
        }
        this._list.append(line);
        if (src.shellEnabled)
            this._setting('shell');
    }

    _toggleThemes(enabled) {
        return this.work('Updating User Themes…', async () => {
            await this.source.setShellEnabled(enabled);
            await this._load();
            if (this._error || this.source.shellEnabled !== enabled) {
                if (enabled)
                    await this.source.setShellEnabled(false);
                throw new Error('Check User Themes in GNOME Extensions.');
            }
            if (enabled) {
                if (!this._live) {
                    await this.source.setShellEnabled(false);
                    return;
                }
                this._confirmShell(() => {}, () => this._toggleThemes(false));
            }
        }, true);
    }

    _confirmShell(keep, revert) {
        const dialog = this.dialog('Keep this Shell theme?', 'Changes will revert in 15 seconds.',
            null, 'Keep', keep, revert);
        dialog._revertTimer = this.ctx.scope.timeout(15000, () => dialog.response('cancel'));
    }

    _icons(selected) {
        this._picker = new IconPicker(this.ctx.window, this.source, this._previews, selected, name => {
            this._picker = null;
            if (name)
                this._change({'icon-theme': name});
        });
    }

    _setting(key) {
        const src = this.source;
        const value = src.get(key);
        const line = hbox({css_classes: ['opsdeck-usage']});
        line.append(label(TITLES[key], 'heading', {hexpand: true}));
        if (value === undefined)
            return;
        const change = next => this._change({[key]: next});
        if (key === 'icon-theme') {
            const choose = button({label: value, accessibleName: 'Preview icon themes', onClick: () => this._icons(value)});
            const content = hbox();
            content.append(this._previews.strip(value));
            content.append(label(value, '', {max_width_chars: 16}));
            content.append(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            choose.child = content;
            line.append(choose);
        } else if (typeof value === 'boolean') {
            const toggle = new Gtk.Switch({active: value, valign: Gtk.Align.CENTER});
            toggle.connect('state-set', (_switch, state) => {
                if (value !== state)
                    change(state);
                return true;
            });
            line.append(toggle);
        } else if (key.startsWith('picture-uri')) {
            const file = value.startsWith('file:///') ? Gio.File.new_for_uri(value) : null;
            if (file && !value.endsWith('.xml')) {
                const picture = new Gtk.Image({pixel_size: 54});
                const cached = this._wallpapers.get(key);
                if (cached?.value === value)
                    picture.paintable = cached.texture;
                else
                    this._thumbnail(key, file, picture);
                line.append(picture);
            }
            line.append(button({label: 'Choose…', accessibleName: file?.get_basename() || TITLES[key],
                onClick: () => this.choose(TITLES[key], 'OPEN', f => change(f.get_uri()))}));
        } else if (key.endsWith('font') || key.endsWith('font-name')) {
            const font = new Gtk.FontButton({font: value, use_font: false});
            font.sensitive = key !== 'titlebar-font' || !src.get('titlebar-uses-system-font');
            font.connect('font-set', () => change(font.font));
            line.append(font);
        } else {
            if (key === 'cursor-theme') {
                const row = src.entries.find(e => e.name === value && e.kinds.includes(key));
                if (row)
                    line.append(preview({...row, kinds: [key]}));
            }
            const values = key === 'cursor-size' ? [16, 24, 32, 48, 64, 96, 128] :
                key === 'text-scaling-factor' ? [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] : src.choices(key);
            if (!values.includes(value))
                values.unshift(value);
            const names = values.map(v => {
                if (key === 'text-scaling-factor')
                    return Math.round(v * 100) + '%';
                if (key === 'cursor-size')
                    return v + ' px';
                if (key === 'color-scheme')
                    return {'prefer-light': 'Light', 'prefer-dark': 'Dark', default: 'Default'}[v] || v;
                if (['picture-options', 'accent-color'].includes(key))
                    return v[0].toUpperCase() + v.slice(1);
                return v || 'Default';
            });
            line.append(dropdown(names, values.indexOf(value), i => change(values[i])));
        }
        line.append(button({iconName: 'edit-undo-symbolic', styleClass: 'flat', accessibleName: 'Reset ' + TITLES[key],
            onClick: () => change(null)}));
        line.sensitive = src.available(key);
        this._list.append(line);
    }

    _installed() {
        const key = Object.keys(THEMES)[this._filter.selected - 1];
        const shown = this.source.entries.filter(e => (!key || e.kinds.includes(key)) &&
            matchesQuery(this.query, e.name, e.path, ...e.kinds.map(k => THEMES[k])))
            .sort((a, b) => Number(b.user) - Number(a.user) || a.name.localeCompare(b.name));
        this._list.append(label(shown.length + ' folders · Expand a theme to manage it', 'opsdeck-meta'));
        for (const row of shown) {
            const line = hbox();
            const title = vbox({hexpand: true, spacing: 2});
            title.append(label(row.name, 'opsdeck-row-title'));
            title.append(label([row.user ? 'User' : 'System', ...row.kinds.map(k => THEMES[k])].join(' · '), 'opsdeck-meta'));
            line.append(title);
            line.append(preview(row, this._previews));
            const effective = k => this.source.entries.find(e => e.name === row.name && e.kinds.includes(k)) === row;
            const active = k => effective(k) && this.source.get(k) === row.name && (k !== 'shell' || this.source.shellEnabled);
            if (row.kinds.some(active))
                line.append(chip('Active'));
            this._list.append(this.expandable(row.path, row.name, line, (box, actions) => {
                this.detail(box, 'Location', row.path);
                this.detail(box, 'Inherits', row.inherits.join(', '));
                for (const k of row.kinds) {
                    if (k === 'icon-theme' && effective(k)) {
                        actions.append(button({label: 'Preview icons', onClick: () => this._icons(row.name)}));
                        continue;
                    }
                    const status = !effective(k) ? 'Overridden' : active(k) ? 'Active' :
                        k === 'shell' && !this.source.shellEnabled ? 'Enable User Themes in Overview' : '';
                    actions.append(button({label: status ? THEMES[k] : 'Apply ' + THEMES[k],
                        accessibleName: status || 'Apply ' + THEMES[k], sensitive: !status && this.source.available(k),
                        onClick: () => this._change({[k]: row.name})}));
                }
                if (row.removable)
                    actions.append(button({label: 'Remove', styleClass: 'destructive-action', onClick: () => this.library.remove(row)}));
                if (!row.user)
                    actions.append(button({label: 'Package', onClick: () => this._package(row)}));
            }));
        }
    }

    _package(row) {
        this.work('Looking up the owning package…', async () => {
            const result = await run(['dpkg-query', '-S', row.path]);
            const name = result.stdout.split(':')[0];
            if (!result.ok || !/^[a-z0-9][a-z0-9+.-]*$/u.test(name))
                throw new Error('No owning package found.');
            if (!this._live)
                return;
            const apt = this.ctx.hub.state.apt.enabled;
            this.dialog(name, 'This theme is managed by the system package. Removing it may affect other themes.',
                null, apt ? 'View in APT' : null, () => this.ctx.openPackage(name));
        });
    }

    _profiles() {
        const list = this._list;
        let profiles;
        try {
            profiles = JSON.parse(this.ctx.settings.get_string('appearance-profiles'));
            if (!Array.isArray(profiles))
                throw new Error();
        } catch {
            list.append(banner('Saved appearance profiles are unreadable.'));
            return;
        }
        const save = items => {
            const json = JSON.stringify(items);
            if (new TextEncoder().encode(json).length > 48000 || !this.ctx.settings.set_string('appearance-profiles', json))
                throw new Error('Cannot save more profiles. Export or remove a profile first.');
            this.render();
        };
        const add = ({name, values}) => {
            this.source.validate(values);
            const entry = new Gtk.Entry({placeholder_text: 'Profile name', text: typeof name === 'string' ? name : '',
                max_length: 60});
            this.dialog('Save appearance profile', 'Profiles refer to installed themes and local wallpaper files.',
                entry, 'Save', () => {
                    const title = entry.text.trim();
                    if (!title || profiles.some(p => p.name === title))
                        throw new Error('Choose a unique profile name.');
                    save([...profiles, {name: title, values}]);
                });
        };
        const head = hbox();
        head.append(button({label: 'Save current…', styleClass: 'suggested-action', onClick: () => {
            try {
                add({values: this.source.snapshot()});
            } catch (e) {
                this.ctx.toast(e.message);
            }
        }}));
        head.append(button({label: 'Import…', onClick: () => this.choose('Import profile', 'OPEN', file =>
            this.work('Reading profile…', async () => {
                const info = file.query_info('standard::size,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > 32768)
                    throw new Error('Choose a JSON profile smaller than 32 KiB.');
                const [data] = await file.load_contents_async(null);
                const profile = JSON.parse(new TextDecoder().decode(data));
                if (profile.version !== 1)
                    throw new Error('Unknown appearance profile format.');
                if (this._live)
                    add(profile);
            }))}));
        list.append(head);
        for (const profile of profiles.filter(p => matchesQuery(this.query, p.name))) {
            const line = hbox();
            line.append(label(profile.name, 'heading', {hexpand: true}));
            line.append(chip(Object.keys(profile.values).length + ' settings'));
            list.append(this.expandable(profile.name, profile.name, line, (box, actions) => {
                for (const [k, value] of Object.entries(profile.values))
                    this.detail(box, TITLES[k] || k, String(value) || 'Default');
                actions.append(button({label: 'Apply', onClick: () => this._change(profile.values)}));
                actions.append(button({label: 'Export…', onClick: () => this.choose('Export profile', 'SAVE', file =>
                    this.work('Exporting profile…', async () => {
                        const data = new TextEncoder().encode(JSON.stringify({version: 1, ...profile}, null, 2));
                        file.replace_contents(data, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                    }))}));
                actions.append(button({label: 'Remove', onClick: () => this.dialog('Remove ' + profile.name + '?',
                    'Desktop settings and theme files will stay.', null, 'Remove', () => save(profiles.filter(p => p !== profile)))}));
            }));
        }
        if (!profiles.length)
            list.append(label('Save your current settings to switch back to them later.', 'opsdeck-meta'));
    }
}
