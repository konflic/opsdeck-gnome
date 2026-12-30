// SPDX-License-Identifier: MIT
// Test-only entry point installed in the disposable screenshot session.
import GLib from 'gi://GLib';
import {runWindow} from './application.js';

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

async function capture({deck, hub}) {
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
    for (const id of ['system', 'system-lower', 'cpu', 'ports', 'ssh', 'docker', 'images', 'volumes', 'apt', 'sources', 'flatpak', 'clipboard']) {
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
        if (id === 'system-lower')
            deck._scroll.vadjustment.value = deck._scroll.vadjustment.upper;
        if (!['system', 'clipboard'].includes(tab)) {
            const rows = [...view._list].filter(w => w.has_css_class('opsdeck-expandable'));
            const row = rows[['ports', 'cpu', 'apt'].includes(id) ? 1 : 0];
            const header = row.get_first_child();
            (header.has_css_class('opsdeck-summary') ? header : header.get_last_child()).emit('clicked');
        }
        await sleep(400);
        GLib.file_set_contents(marker, id);
        while (GLib.file_test(marker, GLib.FileTest.EXISTS))
            await sleep(100);
    }
}

runWindow(ctx => {
    capture(ctx).catch(e => console.log(`SHOTS FAIL ${e.message} ${e.stack}`));
});
