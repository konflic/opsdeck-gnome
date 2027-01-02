// SPDX-License-Identifier: MIT
// Installed as ui/main.js only inside the smoke test's private HOME.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {which} from '../lib/subprocess.js';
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
    await sleep(900);
    if (deck._active === 'panel' && GLib.getenv('PANEL_ONLY')) {
        const panel = deck._views.panel;
        check(panel._status?.active && panel._enabled.active && !panel._undo.sensitive, 'Missing live panel');
        check(!find(panel._list, w => ['Hidden blocks', '+ Show desktop', '+ Activities', '+ Show apps'].includes(w.label)),
            'Retired shortcuts still present in layout');
        find(panel._list, w => w.tooltip_text === 'Taskbar settings').emit('clicked');
        const taskbar = panel._taskbar.window;
        const gap = find(taskbar.child, w => w.title === 'Gap between buttons');
        const original = settings.get_string('panel-profile');
        settings.set_string('panel-profile', JSON.stringify({...JSON.parse(original), iconGap: 3}));
        await sleep(200);
        check(gap.value === 3 && !panel._undo.sensitive, 'External taskbar change did not sync');
        settings.set_string('panel-profile', original);
        await sleep(200);
        check(gap.value === 0, 'Legacy taskbar spacing did not restore');
        taskbar.close();
        const control = name => {
            const row = children(panel._list).find(line => children(line).some(w => w instanceof Gtk.Label && w.label === name));
            check(row, `Missing setting ${name}`);
            return row.get_last_child();
        };
        const clock = find(panel._list, w => w instanceof Gtk.DropDown);
        clock.selected = 2;
        await sleep(300);
        check(panel._profile.groups[2].includes('clock') && panel._undo.sensitive, 'Clock did not move');
        const languageRow = () => children(panel._list).find(row =>
            children(row).some(w => w instanceof Gtk.Label && w.label === 'Keyboard language'));
        const selectLanguageZone = zone => find(languageRow(), w => w instanceof Gtk.DropDown).selected = zone;
        selectLanguageZone(3);
        await sleep(200);
        check(!languageRow() && panel._profile.groups[3].includes('language'), 'Keyboard did not hide');
        panel._undo.emit('clicked');
        check(languageRow() && panel._profile.groups[2].includes('language'), 'Keyboard undo failed');
        selectLanguageZone(0);
        await sleep(200);
        check(panel._profile.groups[0].includes('language'), 'Keyboard language move did not persist');
        panel._tabs[1].emit('clicked');
        // Preferences can override a value while the saved profile stays unchanged.
        settings.set_int('status-padding', 9);
        await sleep(200);
        check(control('Status padding').value === 9 && !panel._undo.sensitive, 'External spacing did not sync');
        control('Status padding').value = 3;
        await sleep(200);
        check(settings.get_int('status-padding') === 3 && panel._undo.sensitive, 'Could not restore the original padding');
        const height = control('Panel height');
        for (let n = 33; n <= 37; n++)
            height.value = n;
        control('Status padding').value = 6;
        await sleep(350);
        check(settings.get_int('status-padding') === 6 && panel._profile.height === 37, 'Rapid changes lost');
        panel._undo.emit('clicked');
        await sleep(200);
        check(settings.get_int('status-padding') === 3 && panel._profile.height === 37, 'Undo lost earlier changes');
        control('Status padding').value = 6;
        panel._tabs[2].emit('clicked');
        find(panel._list, w => w instanceof Gtk.Button && w.label === 'Taskbar settings…').emit('clicked');
        const dialog = panel._taskbar.window;
        const row = title => find(dialog.child, w => w.title === title);
        const shape = title => find(row(title), w => w instanceof Gtk.DropDown);
        await sleep(250);
        check(dialog.get_mapped() && dialog.transient_for === window, 'Taskbar settings did not open');
        row('Icon size').value = 25;
        row('Gap between buttons').value = 7;
        row('Icon padding').value = 5;
        shape('Active').selected = 1;
        shape('Focused').selected = 2;
        const color = find(row('Focused'), w => w instanceof Gtk.ColorButton);
        const rgba = color.rgba;
        rgba.parse('#2080ff');
        color.rgba = rgba;
        color.emit('color-set');
        row('Highlight under the pointer').active = false;
        row('Delay').value = 150;
        row('Show on hover').selected = 1;
        row('Show on hover').selected = 2;
        check(!row('Delay').sensitive, 'Hover delay should be disabled');
        find(dialog, w => w instanceof Gtk.Button && w.label === 'Undo').emit('clicked');
        check(row('Delay').sensitive && row('Show on hover').selected === 1, 'Taskbar undo lost hover mode');
        dialog.close();
        check(!panel._taskbar && panel._profile.focusedColor === '#2080ff', 'Taskbar changes did not persist');
        control('OpsDeck indicator').selected = 2;
        await sleep(250);
        check(settings.get_boolean('show-panel-counters'), 'Counters preference out of sync');
        control('OpsDeck indicator').selected = 1;
        await sleep(250);
        check(!settings.get_boolean('show-panel-counters'), 'Counters were not cleared');
        deck.select('system');
        await sleep(200);
        deck.select('panel');
        await sleep(300);
        check(panel._status.active && panel._profile.deck === 'Grid' && panel._undo.sensitive, 'Module change lost edits');
        GLib.file_set_contents(GLib.build_filenamev([GLib.get_home_dir(), 'live-panel']), 'ok');
        console.log('SMOKE GTK live layout, rapid changes, undo, counters, icons and persistence passed');
        return;
    }
    // The full scenario runs on the second open, via the clipboard shortcut.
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
        const summary = find(first, w => w.has_css_class('opsdeck-summary'));
        const details = () => find(first, w => w.has_css_class('opsdeck-details'));
        summary.emit('clicked');
        check(details(), `Missing ${view.id} details`);
        summary.emit('clicked');
        check(!details(), `Could not collapse ${view.id} row`);
        summary.emit('clicked');
        view.render();
        check(rows(view)[0].has_css_class('checked'), `Lost expanded ${view.id} row`);
    };
    const requests = [];
    let summaries = 0;
    hub.sources.logs.summary = async () => {
        summaries++;
        return {count: 50, last: '2026-04-23 09:00:00', errors: 2, warnings: 7};
    };
    const streams = [];
    hub.sources.logs.follow = (opts, head, cancel, receive) => streams.push({opts, head, cancel, receive});
    hub.sources.logs.fetch = async (options, cursor, cancel) => {
        requests.push({options, cursor, cancel});
        if (options.query === 'slow')
            await sleep(900);
        return {head: 'newest', cursor: cursor || options.query ? null : 'next', entries: Array.from(
            {length: options.query ? 1 : 50}, (_, i) => ({
                key: String((cursor ? 50 : 0) + i), timestamp: '2026-04-23 09:00:00', level: 'Warning', priority: 4,
                program: 'demo', pid: '123', unit: 'demo.service', message: options.query || 'Example <demo> & text',
            }))};
    };
    const nav = Object.values(deck._navButtons).filter(({actor}) => actor.visible).map(({actor}) => actor.child);
    for (const col of [0, 1]) {
        const xs = nav.map(line => children(line)[col].compute_bounds(window)[1].get_x());
        check(Math.max(...xs) - Math.min(...xs) < 2, 'Sidebar is not aligned');
    }
    const clip = deck._views.clipboard;
    const clipItem = () => hub.state.clipboard.data.items[0];
    click(clip._list, 'Hide preview');
    await sleep(220);
    check(!('text' in clipItem()) && !find(clip._list, w => w.tooltip_text?.includes('isolated') ||
        w.label?.includes?.('isolated')), 'Preview text leaked');
    clip._entry.set_text('isolated');
    check(!find(clip._list, w => w.has_css_class('opsdeck-clip-row')), 'Found hidden item in search');
    clip._entry.set_text('');
    click(clip._list, 'Copy text');
    await sleep(300);
    check(!('text' in clipItem()), 'Copy unmasked a hidden item');
    click(clip._list, 'Show preview');
    await sleep(220);
    check(clipItem().text === 'isolated smoke text', 'Show preview failed');
    click(clip.actor, 'Hide all previews');
    await sleep(250);
    check(!clip._entry.visible && !('text' in clipItem()), 'Global mask failed');
    click(clip.actor, 'Show previews');
    await sleep(250);
    check(clip._entry.visible && clipItem().text, 'Global mask not restored');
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

    const system = await select('system');
    system.open({mount: '/media/demo', device: '/dev/demo', name: 'Sample disk'});
    await sleep(250);
    const [analyzer] = system.windows.values();
    check(analyzer.window.visible && !analyzer.window.modal && !analyzer.window.transient_for,
        'Disk analyzer must be an independent window');
    // The GNOME driver brings the dashboard forward and clicks CPU.
    const [, bounds] = deck._navButtons.cpu.actor.compute_bounds(window);
    GLib.file_set_contents(GLib.build_filenamev([GLib.get_home_dir(), 'cpu-button']),
        JSON.stringify([bounds.get_x() + bounds.get_width() / 2, bounds.get_y() + bounds.get_height() / 2]));
    for (let i = 0; i < 80 && deck._active !== 'cpu'; i++)
        await sleep(100);
    check(deck._active === 'cpu', 'Dashboard did not receive the sidebar click');
    check(analyzer.window.visible && !analyzer._worker, 'Changing tabs closed the analyzer or started a scan');
    window.close();
    await sleep(150);
    check(!window.visible && analyzer.window.visible, 'Closing the dashboard interrupted the disk analyzer');
    deck.resume();
    window.present();
    analyzer.window.close();
    check(!system.windows.size, 'Closed disk analyzer still tracked');
    console.log('SMOKE independent disk analyzer, dashboard focus and manual scan gating passed');

    if (deck._navButtons.network.actor.visible) {
        const network = await select('network');
        check(network._active && !network._recorder.active, 'Network should open without recording');
        settings.set_boolean('enable-network', false);
        check(!network._active && !network._timer && !network._request, 'Network polling did not stop');
        settings.set_boolean('enable-network', true);
        console.log('SMOKE Network opened without capture and stopped on disable');
    }

    check(!deck._navButtons.kubernetes.actor.visible, 'Kubernetes should be opt-in');
    const clusters = GLib.get_home_dir() + '/clusters';
    check(clusters.startsWith('/tmp/opsdeck-smoke.') &&
        GLib.find_program_in_path('kubectl') === GLib.get_home_dir() + '/bin/kubectl', 'Require isolated kubectl');
    settings.set_strv('kubernetes-folders', [clusters]);
    settings.set_boolean('enable-kubernetes', true);
    check(deck._navButtons.kubernetes.actor.visible, 'Missing Kubernetes tab');
    const kubernetes = await select('kubernetes');
    const kube = hub.sources.kubernetes;
    for (let tries = 0; tries < 40 && kube.busy; tries++)
        await sleep(50);
    kubernetes.render();
    check(rows(kubernetes).length === 3 && find(kubernetes.actor, w => w.label === 'Reachable') &&
        find(kubernetes.actor, w => w.label === 'Unreachable'), 'Kubernetes results missing');
    click(kubernetes.actor, 'Clean unreachable');
    check(kubernetes._dialog.heading.includes('2 kubeconfigs'), 'Unexpected bulk removal count');
    kubernetes._dialog.response('cancel');
    check(kube.files.size === 3, 'Kubernetes cancel failed');
    settings.set_boolean('enable-kubernetes', false);
    check(!kube.files.size && !deck._navButtons.kubernetes.actor.visible, 'Kubernetes did not stop');
    console.log('SMOKE GTK opt-in Kubernetes checks, confirmation and disable passed');

    const scrollBatch = async view => {
        await sleep(250);
        const adj = deck._scroll.vadjustment;
        const total = view._rows.length;
        check(rows(view).length === Math.min(total, 50), `Wrong first batch for ${view.id}`);
        if (total <= 50)
            return;
        const bottom = adj.upper - adj.page_size;
        adj.value = bottom;
        await sleep(350);
        check(rows(view).length === Math.min(total, 100), `Wrong second batch for ${view.id}`);
        check(adj.value >= bottom - 1, `Lost scroll position in ${view.id}`);
        // A real click focuses the row. Emitting clicked alone cannot
        // reproduce GTK scrolling back to the first button on removal.
        const index = rows(view).findIndex(row => row.compute_bounds(deck._scroll)[1].get_y() >= 0);
        const key = view._rows[index].key;
        const toggle = rows(view)[index].get_first_child();
        toggle.grab_focus();
        toggle.emit('clicked');
        await sleep(300);
        const checkRefresh = async () => {
            const offset = adj.value;
            deck.update(view.id);
            await sleep(350);
            const current = rows(view)[view._positions.get(key)];
            check(current?.has_css_class('checked') && window.get_focus() === current.get_first_child(),
                `Lost expanded row or keyboard focus in ${view.id}`);
            check(rows(view).length === Math.min(total, 100) && Math.abs(adj.value - offset) < 1,
                `Lost loaded rows or scroll offset in ${view.id}: ${offset} to ${adj.value}`);
        };
        await checkRefresh();
        adj.value = bottom / 2;
        await sleep(100);
        await checkRefresh();
        check(deck._scroll.child.scroll_to_focus, 'Keyboard scrolling stayed disabled');
        console.log(`SMOKE ${view.id} kept scroll position and expanded row across focused refreshes`);
    };
    const calls = {};
    hub.sources.ssh.fetchRow = async () => true;
    for (const id of ['cpu', 'ports', 'ssh', 'docker', 'apt', 'flatpak']) {
        calls[id] = [];
        const source = hub.sources[id];
        const fetch = source.fetchRow.bind(source);
        source.fetchRow = (item, cancel) => {
            calls[id].push(item.key ?? item.id ?? item.pid);
            return fetch(item, cancel);
        };
    }
    const exerciseFolds = view => {
        check(view._foldAll.visible && view._rows.every(p => !p.depth), `${view.id} did not start folded`);
        click(view.actor, 'Unfold all');
        check(view._rows.length === hub.state[view.id].data.length && !calls[view.id].length, 'Unfold all failed');
        click(view.actor, 'Fold all');
        view.render();
        check(view._rows.every(p => !p.depth), 'Lost folds after refresh');
        click(view.actor, 'Unfold all');
    };
    const cpu = await select('cpu');
    exerciseFolds(cpu);
    check(hub.state.cpu.data.some(p => p.pid === 1), 'Missing process list');
    const childIndex = rows(cpu).findIndex(row => row.margin_start > 0);
    check(childIndex > 0, 'Missing process indentation');
    const parent = rows(cpu)[childIndex - 1];
    check(parent.get_first_child().has_css_class('opsdeck-summary'), 'Unexpected tree prefix');
    check(!calls.cpu.length && !('threads' in hub.state.cpu.data[0]), 'CPU details loaded early');
    parent.get_first_child().emit('clicked');
    check(calls.cpu.length === 1, 'Expected one CPU lookup');
    const fold = find(parent, w => w.has_css_class('branch'));
    check(fold, 'Missing process branch');
    fold.emit('clicked');
    check(cpu._collapsed.exceptions.size === 1, 'Collapse failed');
    find(cpu._list, w => w.has_css_class('branch')).emit('clicked');
    check(cpu._collapsed.exceptions.size === 0, 'Restoring children failed');
    cpu._entry.set_text('gnome-shell');
    check(rows(cpu).length, 'CPU search failed');
    expand(cpu);
    cpu._entry.set_text('');
    cpu._mode.emit('clicked');
    click(cpu._list, 'Sort by PID ascending');
    check(settings.get_string('cpu-sort') === 'pid-asc' && !cpu._tree, 'List or sort failed');
    await scrollBatch(cpu);
    console.log('SMOKE GTK process tree, filter, sort, scroll loading and expansion passed');
    check(Gio.AppInfo.get_default_for_uri_scheme('http')?.get_id() === 'opsdeck-browser.desktop',
        'Only launch the mock browser');
    const openBrowser = async (id, port) => {
        const view = await select(id);
        expand(view);
        click(view._list, `Open localhost:${port} in browser`);
        const path = GLib.build_filenamev([GLib.get_home_dir(), 'browser.log']);
        const url = `http://localhost:${port}`;
        for (let i = 0; i < 30; i++) {
            await sleep(100);
            if (GLib.file_test(path, GLib.FileTest.EXISTS) &&
                new TextDecoder().decode(GLib.file_get_contents(path)[1]).trim() === url) {
                await sleep(250);
                check(window.get_mapped() && deck._active === id && rows(view)[0].has_css_class('checked'),
                    `Lost ${id} window or row after browser launch`);
                console.log(`SMOKE GTK ${id} browser launch preserved the open row`);
                return view;
            }
        }
        throw new Error(`Browser did not receive ${url}`);
    };
    await openBrowser('ports', 3456);
    const ssh = await openBrowser('ssh', 4567);
    click(ssh._list, 'End');
    await sleep(150);
    check(find(ssh._list, w => w instanceof Gtk.Button && w.label === 'End?'), 'SSH confirmation missing');
    const docker = await select('docker');
    check(which('docker') === GLib.get_home_dir() + '/bin/docker', 'Expected mock Docker');
    const dialog = () => [...Gtk.Window.get_toplevels()].find(w => w.transient_for === window);
    const dockerLog = GLib.build_filenamev([GLib.get_home_dir(), 'docker.log']);
    const commands = () => new TextDecoder().decode(GLib.file_get_contents(dockerLog)[1]).trim().split('\n');
    const inspect = async (row, kind, target) => {
        click(row, 'Inspect');
        const viewer = dialog();
        const text = find(viewer, w => w instanceof Gtk.TextView);
        // Let the compositor finish mapping the viewer before closing it.
        await sleep(250);
        for (let tries = 0; tries < 40 && text.buffer.text === 'Loading…'; tries++)
            await sleep(50);
        const [result] = JSON.parse(text.buffer.text);
        check(!text.editable && result.Kind === kind && result.Target === target, `Wrong ${kind} inspection`);
        check(find(viewer, w => w.label === 'Copy JSON')?.sensitive, 'Missing JSON copy');
        viewer.close();
        await sleep(250);
    };
    const destructive = async (parent, action, target, expected) => {
        const count = commands().length;
        for (const response of ['cancel', 'confirm']) {
            click(parent(), action);
            const prompt = dialog();
            await sleep(250);
            for (let tries = 0; tries < 40 && !prompt.get_response_enabled('confirm'); tries++)
                await sleep(50);
            check(prompt.default_response === 'cancel' && prompt.body.includes('smoke') &&
                prompt.body.includes(target), `Unsafe ${action} prompt for ${target}`);
            prompt.response(response);
            await sleep(250);
            check(commands().length === count + Number(response === 'confirm'), `Unexpected ${action} on ${response}`);
        }
        check(commands().at(-1) === expected, `Unexpected Docker command: ${commands().at(-1)}`);
    };
    const statsLog = GLib.build_filenamev([GLib.get_home_dir(), 'stats.log']);
    check(!calls.docker.length && !GLib.file_test(statsLog, GLib.FileTest.EXISTS), 'Docker stats loaded early');
    expand(docker);
    await sleep(100);
    check(find(docker._list, w => w.label === 'Resources'), 'Missing single-container stats');
    const stats = new TextDecoder().decode(GLib.file_get_contents(statsLog)[1]).trim().split('\n');
    check(stats.every(line => line.endsWith(' aaaaaaaaaaaa')), 'Unscoped stats command');
    click(docker._list, 'Attach');
    await sleep(300);
    rows(docker)[1].get_first_child().emit('clicked');
    click(docker._list, 'Start interactively');
    await sleep(300);
    check(commands()[0] === 'terminal attach --sig-proxy=false aaaaaaaaaaaa' &&
        commands()[1] === 'terminal start --attach --interactive bbbbbbbbbbbb', `Docker terminal args: ${JSON.stringify(commands())}`);
    check(find(rows(docker)[0], w => w instanceof Gtk.Button && w.label === 'Remove')?.sensitive === false,
        'Running container removal enabled');
    await inspect(rows(docker)[0], 'container', 'aaaaaaaaaaaa');
    await destructive(() => rows(docker)[1], 'Remove', 'stopped', 'container rm -- bbbbbbbbbbbb');
    // Check the prune result before image actions queue their own notifications.
    docker._entry.set_text('missing');
    await destructive(() => docker._toolbar, 'Prune', 'stopped containers', 'system prune --force');
    const summary = () => find(deck._overlay, w => w.label === 'Total reclaimed space: 123MB');
    for (let tries = 0; tries < 40 && !summary(); tries++)
        await sleep(50);
    check(summary(), 'Missing prune summary');
    for (const [section, title] of [['images', 'sample:latest'], ['volumes', 'demo_data']]) {
        docker._buttons[section].emit('clicked');
        await sleep(300);
        if (section === 'volumes') {
            const spinner = find(docker._list, w => w instanceof Gtk.Spinner);
            check(spinner?.spinning && spinner.get_mapped(), 'Missing live loading spinner');
            await sleep(850);
            check(!find(docker._list, w => w instanceof Gtk.Spinner), 'Loading spinner remained after data arrived');
            console.log('SMOKE GTK spinner appeared during delayed Docker load and cleared on completion');
        }
        expand(docker);
        check(find(docker._list, w => w instanceof Gtk.Label && w.label === title), `Missing ${section}`);
        if (section === 'images') {
            const image = 'sha256:' + '1'.repeat(64);
            await inspect(docker._list, 'image', image);
            click(docker._list, 'Start container');
            dialog().response('start');
            await sleep(400);
            check(commands().at(-1) === `run --pull=never --detach ${image}`, 'Detached run failed');
            click(docker._list, 'Start container');
            find(dialog(), w => w instanceof Gtk.CheckButton).active = true;
            find(dialog(), w => w instanceof Gtk.Entry).text = 'echo "hello world"';
            dialog().response('start');
            await sleep(400);
            check(commands().at(-1) === `terminal run --pull=never -it ${image} echo hello world`, 'Interactive run failed');
            await destructive(() => docker._list, 'Remove', title, 'image rm --no-prune -- sample:latest');
        } else {
            await inspect(docker._list, 'volume', title);
            await destructive(() => docker._list, 'Remove', title, 'volume rm -- demo_data');
        }
        docker._entry.set_text('missing');
        check(rows(docker).length === 0, 'Docker filter failed');
    }
    console.log('SMOKE mock Docker attach, image runs, inspect, confirmed removal and prune passed');
    docker._buttons.containers.emit('clicked');
    await sleep(300);
    check(hub.state.docker.details === null && calls.docker.every(id => id === 'aaaaaaaaaaaa'), 'Unscoped stats');
    console.log('SMOKE GTK Ports, SSH, containers, images and volumes passed');

    const appearance = await select('appearance');
    for (let tries = 0; tries < 40 && appearance.busy; tries++)
        await sleep(50);
    check(appearance._loaded && find(appearance._list, w => w.label === 'Icons'), 'Appearance did not load');
    click(appearance.actor, 'Installed');
    check(rows(appearance).length > 0, 'No installed themes');
    click(appearance.actor, 'Overview');
    click(appearance.actor, 'Preview icon themes');
    await sleep(200);
    check(find(appearance._picker.window, w => w instanceof Gtk.Image && w.pixel_size === 52), 'Missing icon preview');
    click(appearance._picker.window, 'Cancel');
    if (appearance.source.shellInstalled && !appearance.source.shellEnabled && appearance.source.keys.has('shell')) {
        click(appearance.actor, 'Enable User Themes');
        appearance._dialog.response('ok');
        for (let tries = 0; tries < 40 && appearance.busy; tries++)
            await sleep(100);
        check(appearance.source.shellEnabled && appearance._dialog?.heading === 'Keep this Shell theme?',
            'User Themes preview failed');
        appearance._dialog.response('cancel');
        for (let tries = 0; tries < 40 && appearance.busy; tries++)
            await sleep(100);
        check(!appearance.source.shellEnabled, 'User Themes was not reverted');
        console.log('SMOKE enabled and reverted User Themes');
    }
    click(appearance.actor, 'Profiles');
    click(appearance.actor, 'Overview');
    console.log('SMOKE appearance inventory, icon previews and profiles');

    const notes = await select('notes');
    const ready = async () => {
        for (let i = 0; i < 100 && notes._busy; i++)
            await sleep(50);
        check(!notes._busy, 'Notes helper timed out');
    };
    const noteAction = async name => {
        click(notes.actor, name);
        await ready();
    };
    const addNote = async (title, body) => {
        click(notes.actor, 'Add note');
        find(notes._editor, w => w instanceof Gtk.Entry).text = title;
        find(notes._editor, w => w instanceof Gtk.TextView).buffer.text = body;
        click(notes._editor, 'Save');
        await ready();
        check(!notes._editor && find(notes.actor, w => w.label === title), 'Note was not saved');
    };
    await ready();
    await addNote('Shopping list', 'Milk and bread');
    await noteAction('Hidden');
    const pin = '0912';
    const confirmPin = find(notes.actor, w => w.placeholder_text === 'Confirm PIN');
    notes._pin.text = pin;
    confirmPin.text = '0000';
    await noteAction('Set PIN');
    check(notes._setup && !notes._notes, 'PIN mismatch opened hidden notes');
    confirmPin.text = pin;
    await noteAction('Set PIN');
    await addNote('Private title', 'Hidden text');
    await noteAction('Lock');
    const locked = () => !notes._notes && !notes._entry && !notes._results &&
        !find(notes.actor, w => w.label === 'Private title' || w.label === 'Hidden text');
    check(locked(), 'Locked notes left private data in the view');
    notes._pin.text = '0000';
    await noteAction('Unlock');
    check(locked() && notes._error, 'Incorrect PIN accepted');
    notes._pin.text = pin;
    await noteAction('Unlock');
    check(find(notes.actor, w => w.label === 'Hidden text'), 'Correct PIN did not restore note');
    await noteAction('Open note');
    const body = find(notes._editor, w => w instanceof Gtk.TextView);
    check(body.buffer.text === 'Hidden text', 'Editor did not restore note body');
    body.buffer.text = 'Updated text';
    click(notes._editor, 'Save');
    await ready();
    notes._entry.text = 'Hidden text';
    check(!find(notes.actor, w => w.label === 'Private title'), 'Search matched old text');
    notes._entry.text = 'updated';
    check(find(notes.actor, w => w.label === 'Private title'), 'Search missed edited note');
    await noteAction('Delete note');
    notes._confirm.response('cancel');
    check(notes._notes.length === 1, 'Cancelling deleted the note');
    await noteAction('Delete note');
    notes._confirm.response('delete');
    await ready();
    check(notes._notes.length === 0 && notes._entry.get_mapped(), 'Note deletion did not refresh the list');
    await addNote('Private title', 'Hidden text');
    await noteAction('Regular');
    check(notes._notes.length === 1 && notes._notes[0].title === 'Shopping list', 'Regular notes changed');
    await noteAction('Hidden');
    notes._pin.text = pin;
    click(notes.actor, 'Unlock');
    deck.select('system');
    await sleep(550);
    check(locked() && !notes._channel, 'A pending unlock survived a module switch');
    await select('notes');
    await ready();
    check(locked() && notes._pin, 'Reopening notes did not require a PIN');
    notes._pin.text = pin;
    await noteAction('Unlock');
    settings.set_boolean('enable-notes', false);
    await sleep(200);
    check(locked() && !notes._channel && !deck._navButtons.notes.actor.visible, 'Disabled notes stayed open');
    settings.set_boolean('enable-notes', true);
    await sleep(250);
    check(locked() && notes._pin, 'Enabling notes bypassed the lock');
    const reset = async response => {
        await noteAction('Reset PIN…');
        const dialog = notes._confirm;
        const first = find(dialog, w => w.placeholder_text === 'New PIN');
        const second = find(dialog, w => w.placeholder_text === 'Confirm PIN');
        first.text = second.text = '1a34';
        check(!dialog.get_response_enabled('delete'), 'Accepted nonnumeric reset PIN');
        first.text = '0123';
        check(!dialog.get_response_enabled('delete'), 'Accepted mismatched reset PIN');
        second.text = first.text;
        check(dialog.get_response_enabled('delete'), 'Did not accept four digits with a leading zero');
        dialog.response(response);
        await ready();
    };
    await reset('cancel');
    notes._pin.text = pin;
    await noteAction('Unlock');
    check(notes._notes.length === 1, 'Cancelling PIN reset lost hidden notes');
    await reset('delete');
    check(notes._notes.length === 0, 'Reset did not clear hidden notes');
    await noteAction('Lock');
    notes._pin.text = pin;
    await noteAction('Unlock');
    check(locked(), 'Old PIN still worked after reset');
    notes._pin.text = '0123';
    await noteAction('Unlock');
    check(notes._notes.length === 0, 'New PIN did not open an empty notebook');
    await noteAction('Regular');
    check(notes._notes[0].title === 'Shopping list', 'Reset changed regular notes');
    console.log('SMOKE regular and hidden notes, PIN setup, unlock and automatic locking passed');

    const apt = await select('apt');
    for (let i = 0; i < 80 && !hub.state.apt.data; i++)
        await sleep(200);
    check(hub.state.apt.data?.length && apt._tree, 'APT inventory failed');
    check(!deck._heading.subtitle && !deck._refresh.visible, 'APT title or duplicate refresh button');
    check(!apt._autoRefresh.active && apt._refresh.visible, 'APT should start in manual mode');
    apt._autoRefresh.active = true;
    check(settings.get_boolean('apt-auto-refresh'), 'APT switch did not persist');
    settings.set_boolean('apt-auto-refresh', false);
    check(!apt._autoRefresh.active, 'APT switch did not follow preferences');
    const reloadApt = async () => {
        const before = hub.state.apt.updatedAt;
        click(apt.actor, 'Refresh local APT data');
        check(!apt._refresh.sensitive, 'Manual refresh did not show progress');
        for (let i = 0; i < 100 && hub.state.apt.updatedAt === before; i++)
            await sleep(100);
        check(hub.state.apt.updatedAt > before && apt._refresh.sensitive &&
            apt._refresh.icon_name === 'opsdeck-refresh', 'Manual APT reload failed');
    };
    await reloadApt();
    exerciseFolds(apt);
    check(!calls.apt.length && hub.state.apt.data.every(p => !('dependencies' in p)), 'APT links loaded early');
    await scrollBatch(apt);
    apt._entry.set_text('apt');
    check(rows(apt).length <= 50 && deck._scroll.vadjustment.value === 0, 'Filter did not reset scrolling');
    expand(apt);
    for (let i = 0; i < 80 && !find(apt._list, w => w.label === 'Required by'); i++)
        await sleep(100);
    check(find(apt._list, w => w.label === 'Depends on'), 'APT detail query failed');
    check(find(apt._list, w => w.label === 'Available from'), 'APT package sources missing');
    click(apt._list, 'Copy name');
    click(apt.actor, 'Sources');
    for (let i = 0; i < 80 && !rows(apt).length; i++)
        await sleep(100);
    check(rows(apt).length && !apt._foldAll.visible && !apt._mode.visible, 'APT source list failed');
    apt._entry.set_text('apt');
    await reloadApt();
    for (let i = 0; i < 80 && (!rows(apt).length || apt._details._running); i++)
        await sleep(100);
    check(apt._sources && apt.query === 'apt' && rows(apt).length, 'Refresh lost APT sources or search');
    console.log('SMOKE APT manual refresh in both views and auto-refresh switch passed');
    const sourceRow = rows(apt).find(row => {
        row.get_first_child().emit('clicked');
        return find(row, w => w.label === 'Show packages' && w.sensitive);
    });
    click(sourceRow, 'Show packages');
    check(apt._rows.length && rows(apt).every(row => !row.margin_start), 'Source packages missing');
    // A cached source list must not collapse to a loading label or drop
    // previously loaded batches while the next source lookup is pending.
    if (apt._rows.length > 50) {
        apt.loadMore();
        await sleep(180);
        const adj = deck._scroll.vadjustment;
        adj.value = 1200;
        const count = rows(apt).length;
        await reloadApt();
        check(adj.value === 1200 && rows(apt).length === count, 'APT jumped during source lookup');
        for (let i = 0; i < 80 && apt._details._running; i++)
            await sleep(100);
        await sleep(300);
        check(!apt._details._running && adj.value === 1200 && rows(apt).length === count,
            'APT lost rows after source lookup');
        console.log('SMOKE APT source packages retained scroll position and loaded batches');
    }
    click(apt.actor, 'All sources');
    click(apt.actor, 'Packages');
    console.log('SMOKE APT sources and matching packages passed');
    apt._mode.emit('clicked');
    check(!apt._tree && !apt._foldAll.visible && !settings.get_boolean('apt-tree') && cpu._tree === false, 'APT list mode failed');
    apt._entry.set_text('');
    for (let i = 0; i < 80 && 'parent' in hub.state.apt.data[0]; i++)
        await sleep(100);
    check(!('parent' in hub.state.apt.data[0]) && apt._rows.length === hub.state.apt.data.length, 'Flat APT list failed');
    apt._mode.emit('clicked');
    check(apt._tree && settings.get_boolean('apt-tree') && !settings.get_boolean('cpu-tree'),
        'APT and CPU view modes must be independent');
    for (let i = 0; i < 80 && !('parent' in hub.state.apt.data[0]); i++)
        await sleep(100);
    check('parent' in hub.state.apt.data[0], 'APT tree did not reload');
    console.log(`SMOKE GTK APT tree, filter and list passed (${hub.state.apt.data.length} packages)`);

    const flatpak = await select('flatpak');
    check(hub.state.flatpak.data[0]?.id === 'org.example.Demo', 'Only use the test app');
    check(!calls.flatpak.length, 'Flatpak info loaded early');
    expand(flatpak);
    await sleep(180);
    check(find(flatpak._list, w => w.label === 'org.example.Platform'), 'Flatpak runtime missing');
    click(flatpak._list, 'Purge');
    await sleep(250);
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
    const panel = await select('panel');
    if (panel._status.blocked) {
        check(!panel._enabled.sensitive && !panel._list.sensitive, 'Competing panel was not blocked');
    } else {
        check(!panel._list.sensitive, 'Stock panel controls should be inactive');
        panel._enabled.active = true;
        await sleep(450);
        check(panel._status.active && panel._undo.sensitive, 'Shell did not apply the switch');
        panel._move('clock', 2, 0);
        await sleep(300);
        const saved = () => JSON.parse(settings.get_string('panel-profile'));
        check(saved().groups[2][0] === 'clock', 'Clock did not move immediately');
        panel._undo.emit('clicked');
        await sleep(250);
        check(saved().groups[0][0] === 'clock' && panel._status.active, 'Failed to undo clock move');
        panel._undo.emit('clicked');
        await sleep(350);
        check(!panel._status.active && !settings.get_string('panel-profile') && !panel._undo.sensitive,
            'Undo did not restore GNOME');
        panel._enabled.active = true;
        await sleep(250);
        panel._enabled.active = false;
        await sleep(350);
        check(!panel._status.active && !saved().enabled, 'Switch did not restore GNOME');
        console.log('SMOKE GTK live panel switch, layout and multi-step undo passed');
    }
    const startup = await select('autostart');
    check(GLib.get_user_config_dir().startsWith('/tmp/opsdeck-smoke.'), 'Refuse to modify real startup entries');
    click(startup.actor, 'Add app');
    const fields = children(startup._dialog.extra_child).filter(w => w instanceof Gtk.Entry);
    fields[0].text = 'OpsDeck test';
    fields[1].text = '/bin/true --demo';
    click(startup._dialog.extra_child, 'Add to startup');
    startup._entry.text = 'OpsDeck test';
    check(rows(startup).length === 1, 'Failed to create a startup entry');
    expand(startup);
    const enabled = () => find(startup._list, w => w instanceof Gtk.Switch);
    enabled().active = false;
    await sleep(220);
    check(!enabled().active && rows(startup)[0].has_css_class('checked'), 'Startup toggle or row persistence failed');
    click(startup._list, 'Edit');
    children(startup._dialog.extra_child).filter(w => w instanceof Gtk.Entry)[1].text = '/bin/true --edited';
    click(startup._dialog.extra_child, 'Save changes');
    check(find(startup._list, w => w.label === '/bin/true --edited'), 'Autostart edit failed');
    click(startup._list, 'Remove');
    startup._dialog.response('cancel');
    check(rows(startup).length === 1, 'Removed on cancel');
    click(startup._list, 'Remove');
    startup._dialog.response('apply');
    check(!rows(startup).length, 'Autostart removal failed');
    console.log('SMOKE GTK startup create, toggle, edit, cancel and remove passed');
    check(!summaries && !requests.length, 'Logs loaded in the background');
    const logs = await select('logs');
    check(!requests.length && !rows(logs).length && summaries === logs._rows.size &&
        logs._rows.get('Kernel').errors.label === '2 errors', 'Expected only source summaries');
    click(logs._list, 'Open Kernel in a separate window');
    await sleep(200);
    const viewer = logs.windows.get('Kernel');
    check(viewer._text instanceof Gtk.TextView && !viewer._text.editable && viewer._lines.length === 50 &&
        viewer._buffer.text.includes('Example <demo> & text'), 'Text viewer did not load');
    const position = viewer._scroll.vadjustment;
    const atBottom = () => position.upper - position.value - position.page_size < 2;
    check(atBottom(), 'Did not scroll to the latest journal text');
    viewer._older.emit('clicked');
    await sleep(350);
    check(!atBottom(), 'Older logs snapped to the bottom');
    check(viewer._lines.length === 100 && requests.at(-1).cursor === 'next', 'Older journal text missing');
    const firstReader = streams.at(-1);
    check(firstReader.head === 'newest', 'Incorrect stream start');
    const push = i => firstReader.receive(String(i), {level: 'Info', message: `stream ${i}\ncontinued`, program: 'demo'});
    const anchor = position.value;
    push(-1);
    await sleep(200);
    check(Math.abs(position.value - anchor) < 2, 'Live text interrupted history reading');
    viewer._bottom();
    await sleep(100);
    for (let i = 0; i < 2050; i++)
        push(i);
    await sleep(250);
    check(viewer._lines.length === 2000 && !viewer._buffer.text.includes('stream 49\n') &&
        viewer._buffer.text.includes('stream 2049\n'), 'Stream did not trim complete entries');
    check(atBottom(), 'Lost the latest entry while trimming');
    viewer._live.active = false;
    check(firstReader.cancel.is_cancelled(), 'Pause did not cancel journalctl');
    viewer._live.active = true;
    check(streams.at(-1).head === '2049', 'Resume lost stream position');
    logs.open('Kernel');
    logs.open('Network');
    await sleep(150);
    check(logs.windows.size === 2 && logs.windows.get('Kernel') === viewer, 'Duplicate or missing log windows');
    viewer._time.selected = 1;
    viewer._level.selected = 1;
    viewer.window.present();
    await sleep(150);
    window.get_clipboard().set('demo search');
    viewer.window.lookup_action('find').activate(null);
    const input = viewer._entry.get_delegate();
    check(viewer.window.get_focus() === input, 'Find did not focus journal search');
    input.emit('paste-clipboard');
    await sleep(550);
    const opts = requests.at(-1).options;
    check(opts.source === 'Kernel' && opts.time === 'Previous boot' && opts.level === 'Errors+' &&
        opts.query === 'demo search' && !viewer._live.sensitive && !viewer._stream, 'Logs filters failed');
    viewer._copy.emit('clicked');
    const copied = await new Promise(resolve => {
        window.get_clipboard().read_text_async(null, (cb, result) => resolve(cb.read_text_finish(result)));
    });
    check(copied.includes('demo search') && copied.includes('demo[123]'), 'Incorrect copied text');
    window.close();
    await sleep(150);
    check(!window.visible && logs.windows.size === 2 && viewer.window.visible, 'Closing dashboard interrupted streams');
    deck.resume();
    window.present();
    await sleep(150);
    viewer._entry.set_text('slow');
    await sleep(450);
    settings.set_boolean('enable-logs', false);
    await sleep(150);
    check(requests.at(-1).options.query === 'slow' && requests.at(-1).cancel.is_cancelled() &&
        !logs.windows.size && !deck._navButtons.logs.actor.visible, 'Log windows retained when disabled');
    console.log('SMOKE GTK log summaries, text streaming, trim, pause, independent windows, filters and copy passed');
    GLib.file_set_contents(GLib.build_filenamev([GLib.get_home_dir(), 'gtk-passed']), 'ok');
}

runWindow(ctx => {
    exercise(ctx).catch(e => console.log(`SMOKE FAIL ${e.message} ${e.stack}`));
});
