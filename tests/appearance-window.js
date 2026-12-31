// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {Scope} from '../extension/lib/scope.js';
import {AppearanceSource} from '../extension/sources/appearance.js';
import {AppearanceView} from '../extension/ui/views/appearance.js';

const home = GLib.get_home_dir();
if (home !== GLib.getenv('OPSDECK_APPEARANCE_TEST') || GLib.getenv('GSETTINGS_BACKEND') !== 'memory')
    throw new Error('Use make test-appearance-window');
Adw.init();
const scope = new Scope();
const window = new Gtk.Window({default_width: 540, default_height: 570});
const css = new Gtk.CssProvider();
css.load_from_path('extension/ui/window.css');
Gtk.StyleContext.add_provider_for_display(window.get_display(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
const source = new AppearanceSource();
const hub = {state: {appearance: {enabled: true}}, sources: {appearance: source}};
const settings = Gio.Settings.new('org.gnome.shell.extensions.opsdeck');
const messages = [];
const view = new AppearanceView({hub, scope, window, settings, isBusy: () => false, scrollTop() {}, toast: msg => messages.push(msg)});
window.child = new Gtk.ScrolledWindow({child: view.actor});
window.present();

function find(widget, predicate) {
    if (predicate(widget))
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const match = find(child, predicate);
        if (match)
            return match;
    }
    return null;
}

function check(ok, message) {
    if (!ok)
        throw new Error([message, view._error, ...messages].join(' '));
}

function click(root, title) {
    const b = find(root, w => w instanceof Gtk.Button && (w.label === title || w.tooltip_text === title));
    check(b?.sensitive, 'Missing button ' + title);
    b.emit('clicked');
}

async function settle() {
    for (let i = 0; i < 80 && view.busy; i++)
        await scope.sleep(50);
    await scope.sleep(100);
    check(!view.busy && view._loaded, 'Could not load view');
}

try {
    view.render();
    await settle();
    check(find(view._list, w => w.label === 'Cursor size'), 'Missing overview');
    const original = source.get('cursor-size');
    const size = find(view._list, w => w.label === 'Cursor size').get_parent();
    const menu = find(size, w => w instanceof Gtk.DropDown);
    menu.selected = Array.from({length: menu.model.get_n_items()}, (_, i) => menu.model.get_string(i)).indexOf('48 px');
    check(source.get('cursor-size') === 48, 'Cursor size did not apply');
    click(view.actor, 'Undo');
    check(source.get('cursor-size') === original, 'Undo failed');
    click(view.actor, 'Profiles');
    click(view.actor, 'Save current…');
    view._dialog.extra_child.text = 'Test';
    view._dialog.response('ok');
    check(JSON.parse(settings.get_string('appearance-profiles'))[0]?.name === 'Test', 'Profile save failed');
    view._change({'cursor-size': 32});
    click(view.actor, 'Expand Test');
    click(view.actor, 'Apply');
    check(source.get('cursor-size') === original, 'Profile did not restore');
    const profile = Gio.File.new_for_path(home + '/profile.json');
    view.choose = (_title, _mode, callback) => callback(profile);
    click(view.actor, 'Export…');
    await settle();
    check(profile.query_exists(null), 'Profile export failed');
    click(view.actor, 'Remove');
    view._dialog.response('ok');
    click(view.actor, 'Import…');
    await settle();
    check(view._dialog?.extra_child.text === 'Test', 'Profile import failed');
    view._dialog.response('ok');
    click(view.actor, 'Discover');
    check(find(view._list, w => w.label === 'Bibata'), 'Missing catalog');
    click(view.actor, 'Install…');
    view._dialog.response('cancel');
    const folder = home + '/Demo';
    GLib.mkdir_with_parents(folder + '/gnome-shell', 0o700);
    GLib.file_set_contents(folder + '/gnome-shell/gnome-shell.css', '/* sample */');
    await view.library.inspect(folder);
    check(view._dialog?.heading === 'Choose themes', 'Missing review');
    view._dialog.response('ok');
    await settle();
    const row = source.entries.find(e => e.name === 'Demo');
    check(row?.removable, 'Installed theme missing');
    if (source.keys.has('shell')) {
        source.shellEnabled = true;
        view.render();
        click(view.actor, 'Expand Demo');
        click(view.actor, 'Apply GNOME Shell');
        check(source.get('shell') === 'Demo', 'Could not set Shell theme');
        view._dialog.response('cancel');
        check(!source.get('shell'), 'Did not revert Shell theme');
        click(view.actor, 'Apply GNOME Shell');
        view._dialog.response('ok');
        check(source.get('shell') === 'Demo', 'Confirmed theme was not kept');
    }
    view.library.remove(row);
    view._dialog.response('ok');
    await settle();
    check(!source.entries.some(e => e.name === 'Demo'), 'Theme removal failed');
    check(!source.get('shell'), 'Removing an active theme did not restore the default');
    print('✓ Appearance overview, undo, profiles, catalog, install, revert and Trash');
} finally {
    view.cancelDetails();
    scope.dispose();
    window.destroy();
}
