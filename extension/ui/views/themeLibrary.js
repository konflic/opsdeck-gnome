// SPDX-License-Identifier: MIT
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {matchesQuery} from '../../lib/format.js';
import {THEMES, themeAction} from '../../sources/appearance.js';
import {button, chip, hbox, label, vbox} from '../widgets.js';

const CATALOG = [
    ['PapirusDevelopmentTeam/papirus-icon-theme', 'Papirus', 'Icons', 'master/preview.png'],
    ['ful1e5/Bibata_Cursor', 'Bibata', 'Cursors',
        'https://github.com/ful1e5/Bibata_Cursor/assets/24286590/04df0fbe-36fc-47bd-ad0a-c70eaea871f3'],
    ['catppuccin/gtk', 'Catppuccin', 'GTK · GNOME Shell'],
    ['catppuccin/cursors', 'Catppuccin cursors', 'Cursors'],
];

function scroll(child) {
    return new Gtk.ScrolledWindow({child, propagate_natural_height: true, max_content_height: 260,
        hscrollbar_policy: Gtk.PolicyType.NEVER});
}

export class ThemeLibrary {
    constructor(view) {
        this.view = view;
        this.releases = new Map();
        this.results = [];
        this.topic = 0;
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
        const url = new Gtk.Entry({placeholder_text: 'HTTPS archive URL or GitHub owner/repo'});
        fields.append(url);
        view.dialog('Install a theme', 'Choose or drop a folder or archive, or paste a download link. Only install themes you trust.',
            fields, 'Inspect', () => {
                const source = url.text.trim().replace(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?$/u, '$1');
                if (/^[\w-]+\/[\w.-]+$/u.test(source))
                    this.release(source);
                else if (source.startsWith('https://'))
                    this.inspect(source);
                else
                    throw new Error('Enter an HTTPS archive URL or GitHub owner/repository.');
            });
    }

    inspect(source, release = null, digest = null) {
        const view = this.view;
        return view.work('Inspecting theme files…', async () => {
            const {token, items} = await themeAction('prepare', source, release, digest);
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

    discover(list) {
        const view = this.view;
        const installed = view.source.entries.filter(e => e.release);
        const projects = new Map(CATALOG.map(([repo, ...details]) => [repo, details]));
        for (const {release} of installed) {
            if (/^[\w-]+\/[\w.-]+$/u.test(release.repo) && !projects.has(release.repo))
                projects.set(release.repo, [release.repo, 'Installed via GitHub']);
        }
        const searchBar = hbox();
        const topics = ['icon-theme', 'cursor-theme', 'gnome-shell-theme', 'gtk-theme', 'sound-theme'];
        const picker = new Gtk.DropDown({model: Gtk.StringList.new(Object.values(THEMES)), selected: this.topic});
        picker.connect('notify::selected', () => { this.topic = picker.selected; });
        searchBar.append(picker);
        searchBar.append(button({label: 'Search GitHub', accessibleName: 'Send the search text and category to GitHub',
            onClick: () => view.work('Searching GitHub…', async () => {
                const topic = topics[this.topic];
                const matches = await themeAction('search', topic, view.query.trim());
                this.results = matches.map(repo => [repo, repo.split('/')[1], Object.values(THEMES)[this.topic]]);
                this.searchQuery = view.query;
                if (!matches.length && view._live)
                    view.ctx.toast('No repositories found. Try a different category.');
            })}));
        list.append(searchBar);
        const remote = this.searchQuery === view.query && this.results.length;
        if (remote) {
            projects.clear();
            for (const [repo, name, category] of this.results)
                projects.set(repo, [name, category]);
            list.append(label('Community projects may require a build. Review the project before installing.',
                'opsdeck-meta', {wrap: true, ellipsize: 0}));
        }
        const head = hbox();
        head.append(label(remote ? 'Community results' : 'GitHub releases', 'heading', {hexpand: true}));
        if (remote) {
            head.append(button({label: 'Back to catalog', onClick: () => {
                this.results = [];
                view._entry.text = '';
                view.render();
            }}));
        } else
            head.append(button({label: 'Check updates', sensitive: installed.length > 0, onClick: () =>
            view.work('Checking for theme updates…', async () => {
                const repos = [...new Set(installed.map(e => e.release.repo))].filter(repo => projects.has(repo));
                let failed = false;
                for (const repo of repos) {
                    if (!view._live)
                        return;
                    try {
                        // eslint-disable-next-line no-await-in-loop -- limit requests and helper processes
                        this.releases.set(repo, await themeAction('latest', repo));
                    } catch {
                        this.releases.delete(repo);
                        failed = true;
                    }
                }
                if (failed)
                    throw new Error('Some releases could not be checked. Try again later.');
                if (view._live)
                    view.ctx.toast('Checked ' + repos.length + ' repositories.');
            })}));
        list.append(head);
        for (const [repo, [name, category, image]] of projects) {
            if (!remote && !matchesQuery(view.query, repo, name, category))
                continue;
            const row = vbox({css_classes: ['opsdeck-usage']});
            const title = hbox();
            title.append(label(name, 'heading', {hexpand: true}));
            title.append(label(category, 'opsdeck-meta'));
            row.append(title);
            row.append(label(repo, 'opsdeck-meta'));
            const actions = hbox();
            const version = this.releases.get(repo);
            const local = installed.filter(e => e.release.repo === repo);
            const update = version && local.some(e => e.release.tag !== version.tag);
            actions.append(button({label: update ? 'Review update' : 'Releases…', onClick: () => this.release(repo)}));
            if (image)
                actions.append(button({label: 'Preview', onClick: () => this._preview(name,
                    image.startsWith('https:') ? image : 'https://raw.githubusercontent.com/' + repo + '/' + image)}));
            actions.append(view.openUrlButton('https://github.com/' + repo + '#readme', 'Project and screenshots'));
            if (local.length)
                actions.append(chip(update ? 'New release' : version ? 'Up to date' : 'Installed'));
            row.append(actions);
            list.append(row);
        }
        list.append(label('Use Install to inspect another GitHub repository or an HTTPS archive.', 'opsdeck-meta',
            {wrap: true, ellipsize: 0}));
    }

    _preview(name, url) {
        const view = this.view;
        view.work('Loading project preview…', async () => {
            const data = await themeAction('preview', url);
            if (view._live) {
                const texture = Gdk.Texture.new_from_bytes(new GLib.Bytes(GLib.base64_decode(data)));
                const picture = new Gtk.Picture({paintable: texture, can_shrink: true, height_request: 220});
                view.dialog(name, '', picture, null);
            }
        });
    }

    release(repo) {
        const view = this.view;
        view.work('Checking GitHub releases…', async () => {
            let release;
            try {
                release = await themeAction('latest', repo);
            } catch (e) {
                if (e.message.includes('404'))
                    throw new Error('No published release. Open the project for download options.');
                throw e;
            }
            this.releases.set(repo, release);
            if (!view._live)
                return;
            const list = vbox();
            for (const asset of release.assets) {
                const item = button({accessibleName: asset.name, onClick: () => {
                    view._dialog.response('cancel');
                    this.inspect(asset.url, {repo, tag: release.tag}, asset.digest);
                }});
                item.child = label(asset.name, '', {max_width_chars: 45});
                list.append(item);
            }
            view.dialog(repo + ' · ' + release.tag, 'Choose a Linux theme archive. Source archives work only when they contain ready-to-use themes.',
                scroll(list), null);
        });
    }
}
