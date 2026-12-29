// SPDX-License-Identifier: MIT
// Installed as ui/main.js only inside the smoke test's private HOME.
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {runWindow} from './application.js';

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

function check(ok, message) {
    if (!ok)
        throw new Error(message);
}

function children(box) {
    const widgets = [];
    for (let w = box.get_first_child(); w; w = w.get_next_sibling())
        widgets.push(w);
    return widgets;
}

function find(parent, test) {
    if (test(parent))
        return parent;
    for (const child of children(parent)) {
        const match = find(child, test);
        if (match)
            return match;
    }
    return null;
}

async function exercise({window, deck, hub, settings}) {
    // The scenario runs on the second open, via the clipboard shortcut.
    await sleep(900);
    if (deck._active !== 'clipboard')
        return;
    const select = async id => {
        deck._navButtons[id].actor.emit('clicked');
        await sleep(id === 'cpu' ? 1400 : 350);
        check(deck._active === id, `Could not select ${id}`);
        return deck._views[id];
    };
    const rows = view => children(view._list).filter(w => w.has_css_class('opsdeck-expandable'));
    const click = (parent, name) => {
        const control = find(parent, w => w instanceof Gtk.Button && (w.label === name || w.tooltip_text === name));
        check(control, `Missing control ${name}`);
        control.emit('clicked');
    };
    const expand = view => {
        const first = rows(view)[0];
        check(first, `Missing ${view.id} row`);
        find(first, w => w.has_css_class('opsdeck-summary')).emit('clicked');
        view.render();
        check(rows(view)[0].has_css_class('checked'), `Lost expanded ${view.id} row`);
    };
    const nav = Object.values(deck._navButtons).map(({actor}) => actor.child);
    for (const col of [0, 1]) {
        const xs = nav.map(line => children(line)[col].compute_bounds(window)[1].get_x());
        check(Math.max(...xs) - Math.min(...xs) < 2, 'Sidebar is not aligned');
    }
    const clip = deck._views.clipboard;
    clip._entry.set_text('isolated');
    click(clip._list, 'Pin item');
    await sleep(180);
    click(clip._list, 'Copy text');
    await sleep(350);
    click(clip._list, 'Unpin item');
    await sleep(200);
    click(clip.actor, 'Pause');
    await sleep(250);
    check(hub.state.clipboard.data.paused, 'Pause did not propagate');
    click(clip.actor, 'Resume');
    await sleep(250);
    click(clip._list, 'Remove from history');
    await sleep(250);
    check(!hub.state.clipboard.data.items.length, 'Remove failed');
    console.log('SMOKE GTK sidebar and clipboard actions passed');

    const cpu = await select('cpu');
    check(hub.state.cpu.data.some(p => p.pid === 1), 'Missing process list');
    const fold = find(cpu._list, w => w.has_css_class('branch'));
    check(fold, 'Missing process branch');
    fold.emit('clicked');
    check(cpu._collapsed.size === 1, 'Collapse failed');
    cpu._entry.set_text('gnome-shell');
    check(rows(cpu).length, 'CPU search failed');
    expand(cpu);
    cpu._entry.set_text('');
    cpu._mode.emit('clicked');
    click(cpu._list, 'Sort by PID ascending');
    check(settings.get_string('cpu-sort') === 'pid-asc' && !cpu._tree, 'List or sort failed');
    if (cpu._next.sensitive) {
        cpu._next.emit('clicked');
        check(cpu._page === 1, 'Paging failed');
    }
    console.log('SMOKE GTK process tree, filter, sort, paging and expansion passed');
    expand(await select('ports'));
    const ssh = await select('ssh');
    expand(ssh);
    click(ssh._list, 'End');
    await sleep(150);
    check(find(ssh._list, w => w instanceof Gtk.Button && w.label === 'End?'), 'SSH confirmation missing');
    const docker = await select('docker');
    expand(docker);
    for (const [section, title] of [['images', 'sample:latest'], ['volumes', 'demo_data']]) {
        docker._buttons[section].emit('clicked');
        await sleep(300);
        expand(docker);
        check(find(docker._list, w => w instanceof Gtk.Label && w.label === title), `Missing ${section}`);
        docker._entry.set_text('missing');
        check(rows(docker).length === 0, 'Docker filter failed');
    }
    docker._buttons.containers.emit('clicked');
    await sleep(300);
    check(hub.state.docker.details instanceof Map, 'Docker stats missing');
    console.log('SMOKE GTK Ports, SSH, containers, images and volumes passed');

    const apt = await select('apt');
    for (let i = 0; i < 80 && !hub.state.apt.data; i++)
        await sleep(200);
    check(hub.state.apt.data?.length && apt._tree, 'APT inventory failed');
    apt._entry.set_text('apt');
    expand(apt);
    click(apt._list, 'Copy name');
    apt._mode.emit('clicked');
    check(!apt._tree && !settings.get_boolean('apt-tree') && cpu._tree === false, 'APT list mode failed');
    apt._entry.set_text('');
    check(apt._packages.length === hub.state.apt.data.length, 'APT package count mismatch');
    apt._mode.emit('clicked');
    check(apt._tree && settings.get_boolean('apt-tree') && !settings.get_boolean('cpu-tree'),
        'APT and CPU view modes must be independent');
    console.log(`SMOKE GTK APT tree, filter and list passed (${apt._packages.length} packages)`);

    const flatpak = await select('flatpak');
    check(hub.state.flatpak.data[0]?.id === 'org.example.Demo', 'Only use the test app');
    expand(flatpak);
    click(flatpak._list, 'Purge');
    await sleep(250);
    const dialog = () => [...Gtk.Window.get_toplevels()].find(w => w.transient_for === window);
    dialog().response('cancel');
    await sleep(300);
    const log = GLib.build_filenamev([GLib.get_home_dir(), 'purge.log']);
    check(!GLib.file_test(log, GLib.FileTest.EXISTS), 'Purge ran on cancel');
    click(flatpak._list, 'Purge');
    await sleep(250);
    dialog().response('purge');
    await sleep(750);
    const argv = new TextDecoder().decode(GLib.file_get_contents(log)[1]).trim();
    check(argv === 'uninstall --user --app --delete-data --noninteractive --assumeyes app/org.example.Demo/x86_64/stable',
        'Purge arguments incorrect');
    check(!rows(flatpak).length, 'Flatpak list not refreshed');
    console.log('SMOKE GTK Flatpak cancel, exact mock purge and refresh passed');
    GLib.file_set_contents(GLib.build_filenamev([GLib.get_home_dir(), 'gtk-passed']), 'ok');
}

runWindow(ctx => {
    exercise(ctx).catch(e => console.log(`SMOKE FAIL ${e.message} ${e.stack}`));
});
