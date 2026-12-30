// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {missingTool} from './lib/availability.js';

const MODULES = [
    {id: 'system', title: 'System',
        subtitle: 'CPU, memory, disks, network, temperature and GPU of this machine.'},
    {id: 'cpu', title: 'CPU',
        subtitle: 'Search and sort all visible processes. Samples run while the CPU tab is open.'},
    {id: 'ports', title: 'Listening Ports',
        subtitle: 'TCP and UDP sockets from ss, with process, kill and open-in-browser.'},
    {id: 'ssh', title: 'SSH Sessions',
        subtitle: 'Incoming logins (who) and outgoing ssh clients (ss).'},
    {id: 'docker', title: 'Docker',
        subtitle: 'Containers, images and volumes in the active Docker context.'},
    {id: 'apt', title: 'APT',
        subtitle: 'Installed packages, dependencies and enabled APT repositories.'},
    {id: 'flatpak', title: 'Flatpak',
        subtitle: 'Browse installed apps and purge individual installations with confirmation.'},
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
            if (['cpu', 'apt', 'flatpak'].includes(m.id) || missingTool(m.id))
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
            if (missing)
                continue;

            const extra = m.id === 'clipboard' ? [
                this._spin(settings, 'clipboard-limit', 'Recent items', 'Up to 20 pinned items are kept separately.'),
                this._switch(settings, 'clipboard-hide-previews', 'Hide all previews',
                    'Hide text and file names and exclude them from search. Capture continues.'),
                this._switch(settings, 'clipboard-paused', 'Pause capture', 'Existing items stay available.'),
                this._switch(settings, 'clipboard-shortcut-enabled', 'Open with Ctrl+F9', 'Jump straight to clipboard search.'),
            ] : [this._spin(settings, `refresh-interval-${m.id}`, 'Refresh every', 'Seconds')];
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
