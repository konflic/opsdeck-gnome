// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {PACKAGE_VERSION} from 'resource:///org/gnome/Shell/Extensions/js/misc/config.js';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {missingTool} from './lib/availability.js';
import {lastUpdate, runUpdate, updateMessage} from './lib/updates.js';

const MODULES = [
    {id: 'system', title: 'System',
        subtitle: 'CPU, memory, disks, network, temperature and GPU of this machine.'},
    {id: 'cpu', title: 'CPU',
        subtitle: 'Search and sort all visible processes. Samples run while the CPU tab is open.'},
    {id: 'logs', title: 'Logs',
        subtitle: 'Browse the local system journal on demand with your account’s permissions.'},
    {id: 'appearance', title: 'Appearance',
        subtitle: 'Choose desktop themes, wallpapers and fonts. Install themes and save profiles.'},
    {id: 'panel', title: 'Panel',
        subtitle: 'Use the Panel editor in OpsDeck. Turn this off to restore the GNOME layout.'},
    {id: 'autostart', title: 'Autostart',
        subtitle: 'Manage applications that start when you sign in.'},
    {id: 'network', title: 'Network',
        subtitle: 'Inspect connections, interfaces and firewall rules. Recording starts only on request.'},
    {id: 'ports', title: 'Listening Ports',
        subtitle: 'TCP and UDP sockets from ss, with process, kill and open-in-browser.'},
    {id: 'ssh', title: 'SSH',
        subtitle: 'Monitor sessions and tunnels, connect to hosts and manage SSH keys.'},
    {id: 'docker', title: 'Docker',
        subtitle: 'Containers, images and volumes in the active Docker context.'},
    {id: 'kubernetes', title: 'Kubernetes',
        subtitle: 'Check clusters with kubectl while the tab is open. Only add trusted folders. Kubeconfigs, including files added later, can run local commands.'},
    {id: 'apt', title: 'APT',
        subtitle: 'Installed packages, dependencies and enabled APT repositories.'},
    {id: 'flatpak', title: 'Flatpak',
        subtitle: 'Browse installed apps and purge individual installations with confirmation.'},
    {id: 'notes', title: 'Notes',
        subtitle: 'Write regular notes or protect hidden notes with a PIN. Disabling this module keeps your saved notes.'},
    {id: 'clipboard', title: 'Clipboard',
        subtitle: 'Keep text and local file references in memory until disabled or the session ends. Unmarked passwords may be saved. Pause before copying secrets.'},
];

export default class OpsDeckPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings; // keep alive for the window's lifetime
        window.resizable = true;
        for (const prop of ['default-width', 'default-height', 'maximized'])
            settings.bind(`prefs-${prop}`, window, prop, Gio.SettingsBindFlags.DEFAULT);

        const iconTheme = Gtk.IconTheme.get_for_display(window.get_display());
        iconTheme.add_search_path(this.dir.get_child('icons').get_path());
        window.icon_name = 'io.github.konflic.OpsDeck';

        window.add(this._generalPage(settings));
        window.add(this._modulesPage(settings));
        window.add(this._updatesPage(settings));
    }

    _generalPage(settings) {
        const page = new Adw.PreferencesPage({title: 'General', icon_name: 'opsdeck-settings'});

        const panel = new Adw.PreferencesGroup({
            title: 'Top Bar',
            description: 'Counters shown next to the OpsDeck icon.',
        });
        page.add(panel);
        panel.add(this._switch(settings, 'show-panel-counters', 'Show counters'));
        for (const m of MODULES) {
            if (['cpu', 'apt', 'flatpak', 'logs', 'autostart', 'panel', 'appearance', 'kubernetes', 'network'].includes(m.id) || missingTool(m.id))
                continue; // Sampled only when visible.
            const row = this._switch(settings, `show-${m.id}-counter`, m.title);
            settings.bind('show-panel-counters', row, 'sensitive', Gio.SettingsBindFlags.GET);
            panel.add(row);
        }
        panel.add(this._switch(settings, 'hide-zero-counters', 'Hide zero counters',
            'Only show a counter when there is something running.'));

        const calendar = new Adw.PreferencesGroup({title: 'Calendar'});
        page.add(calendar);
        calendar.add(this._switch(settings, 'week-starts-on-monday', 'Week starts on Monday',
            'Turn off to use the GNOME calendar default.'));

        const spacing = new Adw.PreferencesGroup({title: 'Status Area'});
        page.add(spacing);
        spacing.add(this._switch(settings, 'custom-status-spacing', 'Custom horizontal spacing',
            'Adjust all status buttons on the right side of the panel.'));
        const padding = this._spin(settings, 'status-padding', 'Horizontal padding', 'Pixels on each side of a button');
        settings.bind('custom-status-spacing', padding, 'sensitive', Gio.SettingsBindFlags.GET);
        spacing.add(padding);

        const behaviour = new Adw.PreferencesGroup({title: 'Behaviour'});
        page.add(behaviour);
        behaviour.add(this._switch(settings, 'confirm-destructive', 'Confirm destructive actions',
            'Kill, end, stop and restart need a second click.'));

        return page;
    }

    _modulesPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Modules', icon_name: 'opsdeck-modules'});

        for (const m of MODULES) {
            const group = new Adw.PreferencesGroup({title: m.title, description: m.subtitle});
            page.add(group);

            const missing = missingTool(m.id);
            const enable = missing
                ? new Adw.ActionRow({title: 'Unavailable', subtitle: `Requires ${missing}`, sensitive: false})
                : this._switch(settings, `enable-${m.id}`, 'Enabled');
            enable.add_prefix(new Gtk.Image({icon_name: `opsdeck-${m.id}`, pixel_size: 20}));
            group.add(enable);
            if (!missing && m.id === 'kubernetes') {
                this._kubernetesFolders(settings, group);
                continue;
            }
            if (missing || ['logs', 'autostart', 'panel', 'appearance', 'network', 'notes'].includes(m.id))
                continue;

            const extra = m.id === 'clipboard' ? [
                this._spin(settings, 'clipboard-limit', 'Recent items', 'Up to 20 pinned items are kept separately.'),
                this._switch(settings, 'clipboard-hide-previews', 'Hide all previews',
                    'Hide text and file names and exclude them from search. Capture continues.'),
                this._switch(settings, 'clipboard-paused', 'Pause capture', 'Existing items stay available.'),
                this._switch(settings, 'clipboard-shortcut-enabled', 'Open with Ctrl+F9', 'Jump straight to clipboard search.'),
            ] : [this._spin(settings, `refresh-interval-${m.id}`, 'Refresh every', 'Seconds')];
            if (m.id === 'apt') {
                settings.bind('apt-auto-refresh', extra[0], 'visible', Gio.SettingsBindFlags.GET);
                extra.unshift(this._switch(settings, 'apt-auto-refresh', 'Auto-refresh',
                    'Reload local package data while APT is open.'));
            }
            if (m.id === 'system') {
                extra.push(this._comboRow(settings, 'system-panel-metric', 'Top bar shows',
                    ['cpu', 'memory', 'temp'], ['CPU usage', 'Memory usage', 'CPU temperature']));
            }
            if (m.id === 'ports') {
                extra.push(this._switch(settings, 'ports-show-udp', 'Include UDP',
                    'UDP sockets are mostly system services (mDNS, DNS, media).'));
                extra.push(this._spin(settings, 'port-range-min', 'Lowest port', 'Hide ports below this'));
                extra.push(this._spin(settings, 'port-range-max', 'Highest port', 'Hide ports above this'));
            }
            if (m.id === 'docker')
                extra.push(this._switch(settings, 'docker-show-stopped', 'Show stopped containers'));

            for (const row of extra) {
                settings.bind(`enable-${m.id}`, row, 'sensitive', Gio.SettingsBindFlags.GET);
                group.add(row);
            }
        }
        return page;
    }

    _kubernetesFolders(settings, group) {
        const key = 'kubernetes-folders';
        const add = new Adw.ActionRow({title: 'Add trusted folder', subtitle: 'For example, ~/.kube. Subfolders are skipped.'});
        const choose = new Gtk.Button({icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER, tooltip_text: 'Choose folder'});
        add.add_suffix(choose);
        add.activatable_widget = choose;
        group.add(add);
        const append = path => {
            const row = new Adw.ActionRow({title: path, use_markup: false});
            const remove = new Gtk.Button({icon_name: 'list-remove-symbolic', valign: Gtk.Align.CENTER,
                tooltip_text: 'Stop watching this folder and keep its files'});
            remove.connect('clicked', () => {
                settings.set_strv(key, settings.get_strv(key).filter(p => p !== path));
                group.remove(row);
            });
            row.add_suffix(remove);
            group.add(row);
        };
        settings.get_strv(key).forEach(append);
        choose.connect('clicked', () => {
            const dialog = new Gtk.FileDialog({title: 'Choose a trusted local folder', accept_label: 'Trust folder'});
            const kube = Gio.File.new_for_path(GLib.get_home_dir()).get_child('.kube');
            if (kube.query_exists(null))
                dialog.initial_folder = kube;
            dialog.select_folder(add.get_root(), null, (picker, result) => {
                try {
                    const path = picker.select_folder_finish(result).get_path();
                    const paths = settings.get_strv(key);
                    if (!path)
                        add.subtitle = 'Choose a local folder.';
                    else if (!paths.includes(path) && settings.set_strv(key, [...paths, path]))
                        append(path);
                } catch (e) {
                    if (!e.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        add.subtitle = 'Could not open this folder.';
                }
            });
        });
    }

    _updatesPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Updates', icon_name: 'opsdeck-refresh'});
        const releases = new Adw.PreferencesGroup({title: 'GitHub Releases',
            description: 'Checks konflic/opsdeck-gnome on GitHub. No account is needed.'});
        page.add(releases);
        const current = new Adw.ActionRow({use_markup: false});
        const check = new Gtk.Button({label: 'Check now', valign: Gtk.Align.CENTER});
        current.add_suffix(check);
        releases.add(current);
        const install = new Gtk.Button({valign: Gtk.Align.CENTER, css_classes: ['suggested-action']});
        const available = new Adw.ActionRow({title: 'New release', use_markup: false});
        available.add_suffix(install);
        releases.add(available);

        const options = new Adw.PreferencesGroup({title: 'Preferences'});
        page.add(options);
        options.add(this._switch(settings, 'update-checks', 'Automatically check for updates'));
        for (const row of [
            this._comboRow(settings, 'update-frequency', 'Check frequency', ['daily', 'weekly'], ['Daily', 'Weekly']),
            this._switch(settings, 'update-install', 'Automatically install updates',
                'Back up the current version and install verified packages for your next login.'),
        ]) {
            settings.bind('update-checks', row, 'sensitive', Gio.SettingsBindFlags.GET);
            options.add(row);
        }
        options.add(this._comboRow(settings, 'update-channel', 'Update channel',
            ['stable', 'preview'], ['Stable', 'Stable and release candidates']));

        const recovery = new Adw.PreferencesGroup({title: 'Recovery',
            description: 'Updates keep your settings. Log out and back in after installing or restoring a version.'});
        page.add(recovery);
        const rollback = new Adw.ActionRow({title: 'Previous version', use_markup: false});
        const restore = new Gtk.Button({label: 'Roll back', valign: Gtk.Align.CENTER});
        rollback.add_suffix(restore);
        recovery.add(rollback);

        const backup = this.dir.get_parent().get_parent().resolve_relative_path('opsdeck-updates/previous');
        const readVersion = dir => {
            try {
                const [, bytes] = dir.get_child('metadata.json').load_contents(null);
                return JSON.parse(new TextDecoder().decode(bytes))['version-name'];
            } catch {
                return null;
            }
        };
        let busy = false;
        const refresh = () => {
            const installed = readVersion(this.dir);
            const previous = readVersion(backup);
            const last = lastUpdate(settings);
            const result = last.channel === settings.get_string('update-channel') ? last : {};
            current.title = `OpsDeck ${installed ?? ''}`;
            current.subtitle = updateMessage(result);
            if (result.time)
                current.subtitle += `\n${new Date(result.time).toLocaleString()}`;
            available.visible = Boolean(result.available && result.available !== installed);
            install.label = `Install ${result.available ?? ''}`;
            restore.visible = Boolean(previous && previous !== installed);
            rollback.subtitle = restore.visible ? `OpsDeck ${previous}` : 'No previous update to restore';
        };
        const execute = async (action, expected) => {
            if (busy)
                return;
            busy = true;
            page.sensitive = false;
            current.subtitle = action === 'check' ? 'Checking GitHub…' : 'Preparing files…';
            try {
                await runUpdate(settings, this.dir, PACKAGE_VERSION, action, expected);
            } finally {
                busy = false;
                page.sensitive = true;
                refresh();
            }
        };
        check.connect('clicked', () => execute('check'));
        install.connect('clicked', () => execute('install', lastUpdate(settings).available));
        restore.connect('clicked', () => {
            const target = readVersion(backup);
            const hasUpdater = backup.resolve_relative_path('lib/updater.py').query_exists(null);
            const dialog = new Adw.MessageDialog({transient_for: page.get_root(), modal: true,
                heading: `Restore OpsDeck ${target}?`,
                body: hasUpdater ? 'This replaces the installed version and turns off automatic installation.'
                    : 'This older version has no updater. Install a newer version manually to get updates again.'});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('restore', 'Roll back');
            dialog.default_response = dialog.close_response = 'cancel';
            dialog.connect('response', (_dialog, response) => {
                if (response === 'restore')
                    execute('rollback', target);
            });
            dialog.present();
        });
        let ids;
        page.connect('map', () => {
            refresh();
            ids = ['update-channel', 'update-result'].map(key =>
                settings.connect(`changed::${key}`, () => {
                    if (!busy)
                        refresh();
                }));
        });
        page.connect('unmap', () => ids.forEach(id => settings.disconnect(id)));
        refresh();
        return page;
    }

    _switch(settings, key, title, subtitle = '') {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _spin(settings, key, title, subtitle) {
        const range = settings.settings_schema.get_key(key).get_range().deepUnpack()[1].deepUnpack();
        const row = new Adw.SpinRow({
            title,
            subtitle,
            adjustment: new Gtk.Adjustment({lower: range[0], upper: range[1], step_increment: 1, page_increment: 10}),
        });
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _comboRow(settings, key, title, values, labels) {
        const row = new Adw.ComboRow({title, model: Gtk.StringList.new(labels)});
        row.selected = Math.max(0, values.indexOf(settings.get_string(key)));
        row.connect('notify::selected', () => settings.set_string(key, values[row.selected]));
        return row;
    }
}
