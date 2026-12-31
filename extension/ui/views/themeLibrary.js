// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {THEMES, themeAction} from '../../sources/appearance.js';
import {button, label, vbox} from '../widgets.js';

function scroll(child) {
    return new Gtk.ScrolledWindow({child, propagate_natural_height: true, max_content_height: 260,
        hscrollbar_policy: Gtk.PolicyType.NEVER});
}

export class ThemeLibrary {
    constructor(view) {
        this.view = view;
    }

    install() {
        const view = this.view;
        const fields = vbox();
        for (const [title, mode] of [['Open archive…', 'OPEN'], ['Choose folder…', 'SELECT_FOLDER']]) {
            fields.append(button({label: title, onClick: () => {
                view._dialog.response('cancel');
                view.choose(title, mode, f => this.inspect(f.get_path()));
            }}));
        }
        view.dialog('Install a local theme', 'Choose a ZIP or TAR archive, or an unpacked theme folder. You can also drop it onto Appearance.',
            fields, null);
    }

    inspect(source) {
        const view = this.view;
        return view.work('Inspecting theme files…', async () => {
            const {token, items} = await themeAction('prepare', source);
            if (!view._live) {
                await themeAction('commit', token, []);
                return;
            }
            const list = vbox();
            const checks = items.map(item => {
                const existing = view.source.entries.find(e => e.name === item.name && e.kinds.some(k => item.kinds.includes(k)));
                const active = [...item.kinds, ...(existing?.kinds ?? [])].some(k => view.source.get(k) === item.name);
                const conflict = Boolean(existing);
                const blocked = item.blocked || active;
                const note = item.blocked ? 'Protected folder or external links' : active ? 'Switch away from this theme first' :
                    item.stamp ? 'Replace and back up' : conflict ? 'Same name as an installed theme' : '';
                const check = new Gtk.CheckButton({sensitive: !blocked, active: !blocked && !conflict && items.length === 1});
                const text = vbox({spacing: 1});
                text.append(label(item.name, 'heading', {tooltip_text: item.name}));
                text.append(label([...item.kinds.map(k => THEMES[k]), note].filter(Boolean).join(' · '),
                    note ? 'warning' : 'opsdeck-meta', {wrap: true, ellipsize: 0}));
                text.append(label(item.destination, 'opsdeck-meta', {tooltip_text: item.destination, max_width_chars: 48}));
                if (item.requires.length)
                    text.append(label('Also select ' + item.requires.map(r => GLib.path_get_basename(r)).join(', '), 'opsdeck-meta'));
                check.child = text;
                list.append(check);
                return check;
            });
            const commit = selected => view.work('Installing themes…', async () => {
                const backup = await themeAction('commit', token, selected);
                if (!selected.length)
                    return;
                await view._load();
                if (view._live) {
                    view._tab = 1;
                    view._entry.text = '';
                    view._filter.selected = 0;
                    if (backup)
                        view.dialog('Themes installed', 'Previous versions are saved in ' + backup, null, null);
                    else
                        view.ctx.toast('Themes installed. Expand a theme to apply it.');
                }
            });
            const dialog = view.dialog('Choose themes', 'Install for your account only. Replacing a folder backs up all components. Installation does not apply the theme.',
                scroll(list), 'Install', () => commit(checks.flatMap((c, i) => c.active ? [i] : [])));
            const update = () => {
                const selected = items.filter((_item, i) => checks[i].active);
                dialog.set_response_enabled('ok', selected.length > 0 && selected.every(item =>
                    item.requires.every(rel => selected.some(other => other.rel === rel && item.group === other.group))));
            };
            checks.forEach(c => c.connect('toggled', update));
            update();
            dialog.connect('response', (_d, response) => {
                if (response !== 'ok')
                    themeAction('commit', token, []).catch(() => {});
            });
        });
    }

    remove(row) {
        const view = this.view;
        const source = view.source;
        const dependents = source.entries.filter(e => e.inherits.includes(row.name)).map(e => e.name);
        const description = ['Move the entire folder to Trash?', row.path,
            'Includes ' + row.kinds.map(k => THEMES[k]).join(', '),
            'Active components will switch to a fallback.',
            dependents.length ? 'Inherited by ' + dependents.join(', ') : ''].filter(Boolean).join('\n');
        view.dialog('Remove ' + row.name + '?', description, null, 'Remove', () => view.work('Moving to Trash…', async () => {
            const before = source.write(source.fallback(row));
            try {
                await themeAction('trash', row.path, row.stamp);
            } catch (e) {
                source.write(before, {rollback: true});
                throw e;
            }
            source.history = [];
            await view._load();
            if (view._live)
                view.ctx.toast('Theme moved to Trash.');
        }));
    }
}
