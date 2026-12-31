// SPDX-License-Identifier: MIT
// Run only with make test-ssh-window (isolated HOME, display and fake terminal).
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {Scope} from '../extension/lib/scope.js';
import {SshView} from '../extension/ui/views/ssh.js';

const home = GLib.get_home_dir();
if (home !== GLib.getenv('OPSDECK_SSH_TEST') || GLib.find_program_in_path('xdg-terminal-exec') !== home + '/xdg-terminal-exec')
    throw new Error('Use make test-ssh-window');
Adw.init();
const extension = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('extension');
const css = new Gtk.CssProvider();
css.load_from_file(extension.resolve_relative_path('ui/window.css'));
const display = Gdk.Display.get_default();
Gtk.StyleContext.add_provider_for_display(display, css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
Gtk.IconTheme.get_for_display(display).add_search_path(extension.get_child('icons').get_path());
const scope = new Scope();
const window = new Gtk.Window({default_width: 540, default_height: 570});
const hub = {state: {ssh: {enabled: true, data: {incoming: [], outgoing: []}}}};
let toast;
const view = new SshView({hub, scope, window, scrollTop() {}, toast: msg => { toast = msg; }});
window.child = view.actor;
window.present();
view.render();

function find(widget, predicate) {
    if (!widget || predicate(widget))
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const match = find(child, predicate);
        if (match)
            return match;
    }
    return null;
}

async function wait(description, predicate) {
    for (let i = 0; i < 80; i++) {
        const match = predicate();
        if (match)
            return match;
        await scope.sleep(50);
    }
    throw new Error('Missing ' + description);
}

function click(root, name) {
    const target = find(root, w => w instanceof Gtk.Button && w.label === name);
    if (!target?.sensitive)
        throw new Error('Missing action ' + name);
    target.emit('clicked');
}

const dialog = heading => wait(heading, () => view._dialogs.dialog?.heading === heading && view._dialogs.dialog);
const row = name => wait(name, () => find(view._list, w => w instanceof Gtk.Label && w.label === name));
const read = path => new TextDecoder().decode(GLib.file_get_contents(home + '/' + path)[1]);

try {
    click(view.actor, 'New connection');
    (await dialog('New SSH connection')).response('cancel');
    click(view.actor, 'Keys');
    await row('lab');
    find(view._list, w => w.has_css_class('opsdeck-summary')).emit('clicked');
    click(view.actor, 'Copy public key');
    await wait('copy', () => toast === 'Public key copied.');
    const clipboard = display.get_clipboard();
    const publicKey = await new Promise(resolve => {
        clipboard.read_text_async(null, (obj, res) => resolve(obj.read_text_finish(res)));
    });
    if (publicKey !== read('.ssh/lab.pub').trim())
        throw new Error('Public key clipboard mismatch');
    click(view.actor, 'Connect…');
    const connect = await dialog('New SSH connection');
    if (find(connect, w => w instanceof Gtk.DropDown).selected !== 1)
        throw new Error('Key not preselected');
    find(connect, w => w instanceof Gtk.Entry).text = 'bastion';
    click(connect, 'Connect');
    await wait('mock terminal', () => GLib.file_test(home + '/log', GLib.FileTest.EXISTS));
    if (!read('log').includes('-o IdentitiesOnly=yes -i ' + home + '/.ssh/lab -- bastion'))
        throw new Error('Incorrect terminal arguments');
    await wait('closed dialog', () => !view._dialogs.dialog);
    click(view.actor, 'Hosts');
    await row('No saved hosts');
    click(view.actor, 'New host');
    const edit = await dialog('New SSH host');
    find(edit, w => w instanceof Gtk.Entry && w.tooltip_text === 'Alias').text = 'staging';
    find(edit, w => w instanceof Gtk.Entry && w.tooltip_text === 'Hostname or IP address').text = 'example.org';
    find(edit, w => w instanceof Gtk.DropDown && w.tooltip_text === 'Identity').selected = 1;
    click(edit, 'Review changes');
    click(await dialog('Review changes'), 'Back to editor');
    const back = await dialog('New SSH host');
    if (find(back, w => w instanceof Gtk.Entry).text !== 'staging')
        throw new Error('Lost draft');
    click(back, 'Review changes');
    click(await dialog('Review changes'), 'Save changes');
    await row('staging');
    if (!read('.ssh/config').includes('IdentityFile ~/.ssh/lab'))
        throw new Error('Missing identity in config');
    find(view._list, w => w.has_css_class('opsdeck-summary')).emit('clicked');
    click(view.actor, 'Remove…');
    click(await dialog('Remove host?'), 'Remove host');
    await row('No saved hosts');
    click(view.actor, 'Restore backup…');
    click(await dialog('Restore SSH config?'), 'Restore');
    await row('staging');
    click(view.actor, 'Keys');
    await row('lab');
    click(view.actor, 'Remove…');
    const deletion = await dialog('Delete key pair?');
    if (!find(deletion, w => w instanceof Gtk.Label && w.label.includes('staging')))
        throw new Error('Missing reference warning');
    deletion.response('cancel');
    click(view.actor, 'New key');
    const create = await dialog('New SSH key');
    find(create, w => w instanceof Gtk.Entry).text = 'lab';
    click(create, 'Create in terminal');
    await wait('duplicate key warning', () => find(create, w => w instanceof Gtk.Label &&
        w.label.includes('already exists')));
    create.response('cancel');
    click(view.actor, 'Sessions');
    await row('No SSH sessions');
    print('SSH GTK dialogs, key selection, mock terminal, config review and restore passed');
} finally {
    scope.dispose();
    window.destroy();
}
