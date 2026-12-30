// SPDX-License-Identifier: MIT
// Test-only entry point installed in the disposable screenshot session.
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
import {runWindow} from './application.js';

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

async function capture({deck, hub, window}) {
    // This driver only uses sample data. Never query real PIDs or containers.
    hub.sources.autostart.list = () => ({errors: [], entries: [
        ['Calendar', 'Show appointment reminders', 'org.gnome.Calendar', 'gnome-calendar', true],
        ['Files', 'Open the home folder', 'org.gnome.Nautilus', 'nautilus', false],
        ['Terminal', 'Start a terminal', 'org.gnome.Terminal', 'gnome-terminal', true],
        ['Software', 'Check for application updates', 'org.gnome.Software', 'gnome-software --gapplication-service', true],
    ].map(([name, description, icon, cmd, enabled], i) => ({name, description, icon, cmd, enabled, key: icon,
        user: i < 3, system: i === 3, path: `~/.config/autostart/${icon}.desktop`}))});
    const activity = {
        'All sources': [50, '14:32:19', 6, 2], 'Kernel': [50, '14:32:13', 2, 1],
        'User session': [50, '14:32:08', 0, 0], 'USB & disks': [18, '14:31:06', 1, 0],
        'GNOME Shell': [39, '14:30:52', 0, 0], 'Services': [50, '14:31:40', 2, 0],
        'Network': [50, '14:32:19', 3, 0], 'Login & SSH': [12, '14:22:05', 0, 0],
        'Bluetooth': [23, '14:21:48', 0, 0], 'Docker': [50, '14:26:15', 1, 1],
        'APT services': [4, '14:02:24', 0, 0],
    };
    hub.sources.logs.summary = async name => {
        const [count, time, warnings, errors] = activity[name];
        return {count, last: `2026-04-23 ${time}`, warnings, errors};
    };
    hub.sources.logs.follow = () => {};
    hub.sources.logs.fetch = async () => ({cursor: 'older', entries: [
        'Connection active on wlan0',
        'Updated DNS configuration',
        'DHCP lease acquired for 192.0.2.10',
        'Connected to access point Office',
        'Starting authentication',
        'Scanning for available wireless networks',
        'Retrying connection to Office',
        'Wi-Fi signal weak on wlan0',
        'Requesting a new DHCP lease',
        'Device wlan0 changed state from connected to disconnected',
        'Wi-Fi connection lost on wlan0. Retrying in 5 seconds.',
        'Using saved connection profile Office',
    ].map((message, index) => ({
        key: String(index), timestamp: `2026-04-23 14:32:${String(19 - index).padStart(2, '0')}`,
        program: 'NetworkManager', pid: '804', unit: '', message,
        level: [7, 10].includes(index) ? 'Warning' : 'Info',
    }))});
    hub.sources.cpu.fetchRow = async p => p;
    hub.sources.ports.fetchRow = async p => p.own;
    hub.sources.ssh.fetchRow = async session => session.own;
    hub.sources.flatpak.fetchRow = async app => app.runtime;
    hub.sources.docker.fetchRow = async () => ({cpu: '4.12%', mem: '182.4MiB', memPct: 0.6});
    hub.sources.apt.fetchRow = async p => ({
        sources: ['archive.ubuntu.com · noble · main'],
        dependencies: p.dependencies,
        requiredBy: hub.state.apt.data.filter(other => other.dependencies.includes(p.key)).map(other => other.key),
    });
    hub.sources.apt.fetchSources = async () => ['noble', 'noble-updates', 'noble-security'].map((suite, index) => ({
        site: index === 2 ? 'security.ubuntu.com' : 'archive.ubuntu.com', suite,
        labels: ['Ubuntu'], architectures: ['amd64', 'i386'], components: ['main', 'restricted', 'universe', 'multiverse'],
        packages: ['curl', 'git', 'libc6', 'libcurl4'].slice(index),
    }));
    const marker = GLib.build_filenamev([GLib.get_home_dir(), 'ready']);
    const save = async name => {
        await sleep(500);
        GLib.file_set_contents(marker, name);
        while (GLib.file_test(marker, GLib.FileTest.EXISTS))
            await sleep(100);
    };
    const style = Adw.StyleManager.get_default();
    for (const id of ['system', 'system-dark', 'cpu', 'ports', 'ssh', 'docker', 'images', 'volumes', 'apt', 'sources', 'flatpak', 'logs', 'autostart', 'editor', 'clipboard']) {
        style.color_scheme = ['system-dark', 'cpu', 'docker', 'images', 'volumes', 'flatpak'].includes(id)
            ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
        const tab = id === 'editor' ? 'panel' : id === 'sources' ? 'apt' : ['images', 'volumes'].includes(id) ? 'docker' : id.split('-')[0];
        deck.select(tab);
        const view = deck._views[tab];
        if (id === 'sources')
            view._select(true);
        if (tab === 'docker')
            view._select(id === 'docker' ? 'containers' : id);
        await sleep(900);
        if (id === 'cpu' || id === 'apt')
            view._foldAll.emit('clicked');
        if (!['system', 'clipboard', 'logs', 'panel'].includes(tab)) {
            const rows = [...view._list].filter(w => w.has_css_class('opsdeck-expandable'));
            const row = rows[['ports', 'cpu', 'apt'].includes(id) ? 1 : 0];
            const header = row.get_first_child();
            const summary = id === 'autostart' ? header.get_first_child() : header;
            (summary.has_css_class('opsdeck-summary') ? summary : summary.get_last_child()).emit('clicked');
        }
        if (tab === 'panel') {
            view._enabled.active = true;
            await sleep(400);
        }
        await save(id);
        if (tab === 'panel')
            view._undo.emit('clicked');
        if (id === 'logs') {
            view.open('Network');
            await save('stream');
            view.windows.get('Network').window.close();
        }
        if (id === 'images') {
            view._imageDialog(hub.state.docker.details[0], 'preview', false);
            const dialog = [...Gtk.Window.get_toplevels()].find(w => w.transient_for === window);
            const [command, interactive] = [...dialog.extra_child];
            command.text = '/bin/sh';
            interactive.active = true;
            await save('run');
            dialog.response('cancel');
        }
    }
}

runWindow(ctx => {
    capture(ctx).catch(e => console.log(`SHOTS FAIL ${e.message} ${e.stack}`));
});
