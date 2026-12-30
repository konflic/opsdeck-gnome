// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AutostartSource} from '../extension/sources/autostart.js';

const root = GLib.dir_make_tmp('opsdeck-login-XXXXXX');
const home = root + '/user';
const system = root + '/system';
const source = new AutostartSource(home, [system]);
const entry = key => source.list().entries.find(e => e.key === key);
const check = (v, msg) => {
    if (!v)
        throw new Error(msg);
};
function rejects(fn) {
    try {
        fn();
    } catch {
        return;
    }
    throw new Error('Expected unsafe or duplicate change to fail');
}
function clean(dir) {
    const list = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    for (let info; (info = list.next_file(null));) {
        const child = dir.get_child(info.get_name());
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            clean(child);
        else
            child.delete(null);
    }
    list.close(null);
    dir.delete(null);
}
try {
    GLib.mkdir_with_parents(system + '/autostart', 0o700);
    const original = '[Desktop Entry]\nType=Application\nName=Demo\nName[fr]=Essai\nExec=/bin/true\nX-Demo=keep\n';
    const put = (key, extra = '') => GLib.file_set_contents(system + '/autostart/' + key, original + extra);
    put('demo.desktop');
    put('managed.desktop', 'X-GNOME-Autostart-Phase=Initialization\nNoDisplay=true\n');
    put('other.desktop', 'OnlyShowIn=OtherDesktop;\n');
    check(!GLib.file_test(home, GLib.FileTest.EXISTS), 'Unexpected user directory');
    const before = entry('demo.desktop');
    check(!before.user && before.enabled && before.system, 'System startup missing');
    rejects(() => source.remove(before));
    rejects(() => source.toggle(entry('managed.desktop')));
    rejects(() => source.toggle(entry('other.desktop')));
    source.toggle(before);
    let item = entry('demo.desktop');
    check(item.user && item.system && !item.enabled && source.list().entries.length === 3, 'Override precedence');
    rejects(() => source.toggle(before));
    source.toggle(item);
    item = entry('demo.desktop');
    check(item.enabled, 'Could not re-enable');
    source.save(item, {name: 'Renamed', cmd: '/bin/false'});
    const saved = new TextDecoder().decode(GLib.file_get_contents(item.path)[1]);
    check(saved.includes('X-Demo=keep') && saved.includes('Name[fr]=Essai'), 'Lost custom fields');
    check(new TextDecoder().decode(GLib.file_get_contents(before.path)[1]) === original, 'Changed system entry');
    source.remove(entry('demo.desktop'));
    check(!entry('demo.desktop').user && entry('demo.desktop').enabled, 'Failed to restore default');
    const custom = {name: 'Example', cmd: '/bin/true --example', id: 'example.desktop'};
    rejects(() => source.save(null, {...custom, id: '../oops.desktop'}));
    rejects(() => source.save(null, {...custom, cmd: 'missing-opsdeck-command'}));
    source.save(null, custom);
    rejects(() => source.save(null, custom));
    const own = entry(custom.id);
    GLib.file_set_contents(own.path, original);
    rejects(() => source.remove(own));
    source.remove(entry(custom.id));
    Gio.File.new_for_path(own.path).make_symbolic_link(before.path, null);
    check(!entry(custom.id) && source.list().errors.includes(custom.id), 'Symlink followed');
    rejects(() => source.save(null, custom));
    print('✓ Autostart add, edit, toggle, system defaults, restrictions and conflicts');
} finally {
    clean(Gio.File.new_for_path(root));
}
