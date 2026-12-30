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
    for (const id of ['system', 'system-dark', 'cpu', 'ports', 'ssh', 'docker', 'images', 'volumes', 'apt', 'sources', 'flatpak', 'clipboard']) {
        style.color_scheme = ['system-dark', 'cpu', 'docker', 'images', 'volumes', 'flatpak'].includes(id)
            ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
        const tab = id === 'sources' ? 'apt' : ['images', 'volumes'].includes(id) ? 'docker' : id.split('-')[0];
        deck.select(tab);
        const view = deck._views[tab];
        if (id === 'sources')
            view._select(true);
        if (tab === 'docker')
            view._select(id === 'docker' ? 'containers' : id);
        await sleep(900);
        if (id === 'cpu' || id === 'apt')
            view._foldAll.emit('clicked');
        if (!['system', 'clipboard'].includes(tab)) {
            const rows = [...view._list].filter(w => w.has_css_class('opsdeck-expandable'));
            const row = rows[['ports', 'cpu', 'apt'].includes(id) ? 1 : 0];
            const header = row.get_first_child();
            (header.has_css_class('opsdeck-summary') ? header : header.get_last_child()).emit('clicked');
        }
        await save(id);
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
