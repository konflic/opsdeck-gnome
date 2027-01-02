// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

if (GLib.getenv('GSETTINGS_BACKEND') !== 'memory')
    throw new Error('Use make test-prefs-window');
Adw.init();
const resources = GLib.getenv('GNOME_SHELL_DATADIR') || '/usr/share/gnome-shell';
Gio.resources_register(Gio.Resource.load(resources + '/org.gnome.Shell.Extensions.src.gresource'));
const dir = Gio.File.new_for_commandline_arg(ARGV[0]);
const metadata = JSON.parse(new TextDecoder().decode(dir.get_child('metadata.json').load_contents(null)[1]));
const {default: Preferences} = await import(dir.get_child('prefs.js').get_uri());
const prefs = new Preferences({...metadata, dir, path: dir.get_path()});
const window = new Adw.PreferencesWindow();
prefs.fillPreferencesWindow(window);
window.present();

function find(widget, type, title) {
    if (widget instanceof type && widget.title === title)
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const found = find(child, type, title);
        if (found)
            return found;
    }
    return null;
}

const general = find(window, Adw.PreferencesPage, 'General');
const modules = find(window, Adw.PreferencesPage, 'Modules');
if (!general || !modules || !find(window, Adw.PreferencesPage, 'Updates'))
    throw new Error('Missing preferences page');
if (!find(general, Adw.SwitchRow, 'System') || find(general, Adw.SwitchRow, 'Notes'))
    throw new Error('Incorrect top bar counter controls');
const notes = find(modules, Adw.PreferencesGroup, 'Notes');
const enabled = find(notes, Adw.SwitchRow, 'Enabled');
const settings = prefs.getSettings();
const previous = settings.get_boolean('enable-notes');
enabled.active = !previous;
if (settings.get_boolean('enable-notes') === previous || find(notes, Adw.SpinRow, 'Refresh every'))
    throw new Error('Incorrect Notes controls');
window.close();
print('✓ Preferences open with General, Modules and Updates, and a working Notes switch');
