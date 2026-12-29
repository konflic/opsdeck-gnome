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

async function capture({deck}) {
    const marker = GLib.build_filenamev([GLib.get_home_dir(), 'ready']);
    for (const id of ['system', 'system-lower', 'cpu', 'ports', 'ssh', 'docker', 'images', 'volumes', 'apt', 'flatpak', 'clipboard']) {
        const tab = ['images', 'volumes'].includes(id) ? 'docker' : id.split('-')[0];
        deck.select(tab);
        const view = deck._views[tab];
        if (tab === 'docker')
            view._select(id === 'docker' ? 'containers' : id);
        await sleep(900);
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
