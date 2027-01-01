// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {Scope} from '../extension/lib/scope.js';
import {SystemView} from '../extension/ui/views/system.js';

const home = GLib.getenv('OPSDECK_DISK_TEST');
if (!home || home !== GLib.get_home_dir() || !import.meta.url.startsWith('file://' + home + '/'))
    throw new Error('Use make test-disk-window with a private fixture');
Adw.init();
const css = new Gtk.CssProvider();
css.load_from_path(home + '/extension/ui/window.css');
Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(home + '/extension/icons');
const scope = new Scope();
const window = new Gtk.Window({default_width: 710, default_height: 520});
const mount = home + '/test disk';
GLib.mkdir_with_parents(mount + '/Documents', 0o700);
const content = new Uint8Array(1024 * 1024).fill(42);
GLib.file_set_contents(mount + '/Documents/report', content);
GLib.file_set_contents(mount + '/copy', content);
GLib.file_set_contents(mount + '/unique', 'small');
const disk = {mount, name: 'Test disk', device: '/dev/test', fstype: 'ext4', used: 3000000, free: 2000000, pct: 60};
const system = {enabled: true, details: {gpus: [], disks: [disk, {mount: null, device: '/dev/gone'}]},
    data: {load: [0, 0, 0], cpu: {total: 0, cores: [0]}, memPct: 0, mem: {}, history: {cpu: [0, 0], rx: [0, 0], tx: [0, 0]}, net: []}};
const view = new SystemView({window, hub: {state: {system}}});
window.child = new Gtk.ScrolledWindow({child: view.actor});
window.present();

function find(widget, value) {
    if (widget.label === value || widget.tooltip_text === value)
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const match = find(child, value);
        if (match)
            return match;
    }
    return null;
}
const launches = () => GLib.file_test(home + '/launches', GLib.FileTest.EXISTS)
    ? new TextDecoder().decode(GLib.file_get_contents(home + '/launches')[1]).trim().split('\n') : [];
const analyzer = () => [...view.windows.values()][0];
async function wait(check, why) {
    for (let i = 0; i < 100; i++) {
        if (check())
            return;
        await scope.sleep(30);
    }
    throw new Error(why + ' ' + analyzer()?._status.label);
}
const open = name => find(view.actor, name).get_ancestor(Gtk.Button).emit('clicked');
const get = name => find(analyzer().window, name);
const click = name => get(name).emit('clicked');
try {
    view.render();
    open('/dev/gone');
    if (get('Analyze').sensitive)
        throw new Error('Unmounted disk allowed a scan');
    analyzer().window.close();
    open('Test disk');
    const original = analyzer();
    if (original.window.modal || original.window.transient_for)
        throw new Error('Analyzer blocked the dashboard');
    view.cancelDetails();
    view.render();
    open('Test disk');
    open('/dev/gone');
    if (view.windows.size !== 2 || original !== analyzer())
        throw new Error('Tab change, refresh or opening another disk lost the window');
    [...view.windows.values()][1].window.close();
    await scope.sleep(250);
    if (launches().length || !get('Analyze').visible)
        throw new Error('Opening System, the disk or a refresh started analysis');
    click('Analyze');
    await wait(() => get('Duplicates')?.sensitive, 'Missing results');
    view.cancelDetails();
    view.render();
    await scope.sleep(100);
    if (!get('Files & Folders').active || !get('Size on disk ↓') || !get('Documents') ||
        !get('copy') || !get('unique') || !get('1.0 MiB') || !get('4.0 KiB'))
        throw new Error('Missing mixed file and folder sizes');
    get('Documents').get_ancestor(Gtk.Button).emit('clicked');
    await wait(() => get(mount + '/Documents') && get('report') && get('1.0 MiB'), 'Folder drill down failed');
    click('Parent folder');
    if (!get('unique'))
        throw new Error('Parent navigation lost files');
    click('Large Files');
    if (!get('report') || !get('unique'))
        throw new Error('Missing file paths');
    click('Duplicates');
    const group = get('2 copies × 1.0 MiB · 1.0 MiB extra');
    group.expanded = true;
    if (!get('report') || !get('copy') || get('unique') || launches().length !== 1)
        throw new Error('Duplicate groups or manual scan gating failed');
    for (let i = 0; i < 105; i++) {
        const path = mount + '/folder-' + String(i).padStart(3, '0');
        GLib.mkdir_with_parents(path, 0o700);
        GLib.file_set_contents(path + '/file', 'test');
    }
    analyzer()._minimum.selected = 3;
    click('Analyze');
    await wait(() => get('Next page') && get('Analyze').visible, 'Missing wide folder');
    click('Next page');
    await wait(() => get('folder-104'), 'Folder paging failed');
    get('folder-104').get_ancestor(Gtk.Button).emit('clicked');
    await wait(() => get('file'), 'Missing file outside global top 100');
    click('Parent folder');
    if (get('Duplicates') || !get('folder-104'))
        throw new Error('Skip or return to page failed');
    click('Previous page');
    await wait(() => get('Documents'), 'Cannot return to first page');
    GLib.file_set_contents(home + '/slow-check', '');
    analyzer()._minimum.selected = 0;
    click('Analyze');
    await wait(() => get('Stop duplicate check'), 'Duplicate check unavailable');
    get('Documents').get_ancestor(Gtk.Button).emit('clicked');
    await wait(() => get('report'), 'Navigation blocked by duplicate check');
    click('Stop duplicate check');
    await wait(() => get('Analyze').visible && get('report'), 'Stopping checks lost the file list');
    click('Parent folder');
    click('Next page');
    await wait(() => get('folder-104'), 'Stopping checks broke browsing');
    GLib.file_set_contents(home + '/wait', '');
    click('Analyze');
    await wait(() => launches().length === 4, 'No retry');
    click('Cancel');
    await wait(() => get('Analysis canceled') && get('Analyze').visible, 'Cancel failed');
    click('Analyze');
    await wait(() => launches().length === 5, 'No rescan');
    view.cancelDetails();
    if (!analyzer()?.window.visible)
        throw new Error('Switching tabs interrupted analysis');
    view.closeAll();
    await wait(() => !analyzer() && launches().every(pid =>
        !Gio.File.new_for_path('/proc/' + pid).query_exists(null)), 'Workers survived cancel or close');
    print('Disk analyzer window passed');
} finally {
    view.closeAll();
    window.destroy();
    scope.dispose();
}
