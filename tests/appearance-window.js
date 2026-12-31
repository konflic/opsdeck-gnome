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
const theme = home + '/.icons/A-Preview';
const folderIcon = theme + '/scalable/folder.svg';
GLib.mkdir_with_parents(theme + '/scalable', 0o700);
GLib.file_set_contents(theme + '/index.theme',
    '[Icon Theme]\nName=A-Preview\nDirectories=scalable\n[scalable]\nSize=48\nType=Scalable\n');
GLib.file_set_contents(folderIcon,
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="20"/></svg>');
Adw.init();
const scope = new Scope();
const window = new Gtk.Window({default_width: 540, default_height: 570});
const css = new Gtk.CssProvider();
css.load_from_path('extension/ui/window.css');
Gtk.StyleContext.add_provider_for_display(window.get_display(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
let enabled = false;
const source = new AppearanceSource(async method => {
    if (method === 'GetExtensionInfo')
        return {uuid: 'test', state: enabled ? 1 : 2};
    enabled = method === 'EnableExtension';
    return true;
});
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
    for (let i = 0; i < 100; i++) {
        await scope.sleep(50);
        if (!view.busy && (!view._rescan || view._dialog) && view._loaded)
            return;
    }
    check(false, 'Could not load view');
}

try {
    view.render();
    await settle();
    check(find(view._list, w => w.label === 'Cursor size'), 'Missing overview');
    const originalIcons = source.get('icon-theme');
    click(view.actor, 'Preview icon themes');
    const picker = view._picker;
    const candidate = [...picker._list].find(row => row._themeName === 'A-Preview');
    check(candidate, 'Missing alternative icon theme');
    const small = () => find(candidate, w => w instanceof Gtk.Image && w.pixel_size === 26);
    for (let i = 0; i < 50 && !small(); i++)
        await scope.sleep(50);
    check(small()?.paintable.get_file()?.get_path() === folderIcon, 'Wrong small preview');
    picker._list.select_row(candidate);
    const large = find(picker._preview, w => w instanceof Gtk.Image && w.pixel_size === 52);
    check(large?.paintable.get_file()?.get_path() === folderIcon, 'Wrong large preview');
    check(source.get('icon-theme') === originalIcons, 'Preview changed desktop icons');
    click(picker.window, 'Cancel');
    check(source.get('icon-theme') === originalIcons && !view._picker, 'Cancel changed desktop icons');
    click(view.actor, 'Preview icon themes');
    view._picker._list.select_row([...view._picker._list].find(row => row._themeName === candidate._themeName));
    click(view._picker.window, 'Apply icons');
    check(source.get('icon-theme') === candidate._themeName, 'Icon theme did not apply');
    click(view.actor, 'Undo');
    check(source.get('icon-theme') === originalIcons, 'Could not undo icon theme');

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
    click(view.actor, 'Installed');
    check(!find(view.actor, w => w.label === 'Discover'), 'Unexpected remote catalog');
    const external = GLib.get_user_data_dir() + '/themes/External/gnome-shell';
    const detected = () => source.entries.some(e => e.name === 'External');
    GLib.mkdir_with_parents(external, 0o700);
    await scope.sleep(700);
    GLib.file_set_contents(external + '/gnome-shell.css', '/* external */');
    for (let i = 0; i < 50 && !detected(); i++)
        await scope.sleep(100);
    check(detected() && find(view._list, w => w.label === 'External'), 'External addition not detected');
    GLib.unlink(external + '/gnome-shell.css');
    for (let i = 0; i < 50 && detected(); i++)
        await scope.sleep(100);
    check(!detected(), 'External removal not detected');
    await settle();
    click(view.actor, 'Install…');
    view._dialog.response('cancel');
    const folder = home + '/Demo';
    GLib.mkdir_with_parents(folder + '/gnome-shell', 0o700);
    GLib.file_set_contents(folder + '/gnome-shell/gnome-shell.css', '/* sample */');
    view.choose = (_title, mode, callback) => {
        check(mode === 'SELECT_FOLDER', 'Wrong local picker mode');
        callback(Gio.File.new_for_path(folder));
    };
    click(view.actor, 'Install…');
    click(view._dialog, 'Choose folder…');
    await settle();
    check(view._dialog?.heading === 'Choose themes', 'Missing review');
    view._dialog.response('ok');
    await settle();
    const row = source.entries.find(e => e.name === 'Demo');
    check(row?.removable, 'Installed theme missing');
    if (source.keys.has('shell')) {
        click(view.actor, 'Overview');
        click(view.actor, 'Enable User Themes');
        check(!enabled, 'Enabling User Themes bypassed confirmation');
        view._dialog.response('cancel');
        check(!enabled, 'Cancel enabled User Themes');
        click(view.actor, 'Enable User Themes');
        view._dialog.response('ok');
        await settle();
        check(enabled && view._dialog.heading === 'Keep this Shell theme?', 'Missing preview confirmation');
        view._dialog.response('cancel');
        await settle();
        check(!enabled, 'Revert did not disable User Themes');
        click(view.actor, 'Enable User Themes');
        view._dialog.response('ok');
        await settle();
        view._dialog.response('ok');
        check(enabled && find(view.actor, w => w.tooltip_text === 'Disable User Themes'), 'Control disappeared');
        click(view.actor, 'Installed');
        click(view.actor, 'Expand Demo');
        click(view.actor, 'Apply GNOME Shell');
        check(source.get('shell') === 'Demo', 'Could not set Shell theme');
        view._dialog.response('cancel');
        check(!source.get('shell'), 'Did not revert Shell theme');
        click(view.actor, 'Apply GNOME Shell');
        view._dialog.response('ok');
        check(source.get('shell') === 'Demo', 'Confirmed theme was not kept');
        click(view.actor, 'Overview');
        click(view.actor, 'Disable User Themes');
        view._dialog.response('ok');
        await settle();
        check(!enabled && source.get('shell') === 'Demo', 'Disabling reset the saved choice');
        click(view.actor, 'Enable User Themes');
        check(view._dialog.body.includes('Demo'), 'Saved Shell theme not disclosed');
        view._dialog.response('ok');
        await settle();
        view._dialog.response('ok');
        click(view.actor, 'Installed');
    }
    view.library.remove(row);
    view._dialog.response('ok');
    await settle();
    check(!source.entries.some(e => e.name === 'Demo'), 'Theme removal failed');
    check(!source.get('shell'), 'Removing an active theme did not restore the default');
    view.cancelDetails();
    check(!source._monitors.length, 'Appearance kept watching after leaving');
    print('✓ Icon previews, User Themes confirmation, folder monitoring, profiles, local install and Trash');
} finally {
    view.cancelDetails();
    scope.dispose();
    window.destroy();
}
