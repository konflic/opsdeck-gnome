// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {Scope} from '../extension/lib/scope.js';
import {NetworkView} from '../extension/ui/views/network.js';

const home = GLib.getenv('OPSDECK_NETWORK_TEST');
if (!home || home !== GLib.get_home_dir() ||
    ['dumpcap', 'tcpdump', 'ip', 'ss', 'nft', 'iptables-save'].some(n => GLib.find_program_in_path(n) !== home + '/' + n))
    throw new Error('Use make test-network-window with fixture commands');
Adw.init();
const scope = new Scope();
const window = new Gtk.Window({default_width: 460, default_height: 550});
const hub = {state: {network: {enabled: true}}};
const view = new NetworkView({scope, hub, window, scrollTop() {}, toast() {}});
window.child = new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.NEVER, child: view.actor});
window.present();
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
async function wait(name, predicate) {
    for (let i = 0; i < 80; i++) {
        if (predicate())
            return;
        await scope.sleep(30);
    }
    throw new Error('Missing ' + name);
}
function find(widget, value) {
    if (widget.label === value)
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const match = find(child, value);
        if (match)
            return match;
    }
    return null;
}
const click = name => find(view.actor, name).emit('clicked');
try {
    view.render();
    await wait('connections', () => view._rows?.length === 2);
    await wait('live refresh', () => view._history?.length);
    click('Pause');
    view._entry.text = 'tcp port:443';
    if (view._timer || view._rows.length !== 1 || !find(view.actor, 'browser (12)'))
        throw new Error('Filtering while paused failed');
    click('Interfaces');
    await wait('routes', () => find(view.actor, 'default via 192.0.2.254 dev enp4s0'));
    click('Firewall');
    await wait('permission error', () => find(view.actor, 'Permission denied'));
    view._backend.selected = 1;
    await wait('iptables', () => view._data?.rules.includes('INPUT'));
    view._entry.text = 'accept';
    if (!find(view.actor, '-A INPUT -i lo -j ACCEPT'))
        throw new Error('Rule search failed');
    click('Interfaces');
    await wait('links', () => view._data?.interfaces.length);
    click('Recorder');
    await wait('recorder', () => find(view.actor, 'Start recording'));
    if (view._recorder.active || GLib.file_test(home + '/args', GLib.FileTest.EXISTS))
        throw new Error('Unexpected automatic capture');
    view._filter.text = 'bad-filter';
    click('Start recording');
    await wait('capture error', () => find(view.actor, 'Invalid capture filter'));
    if (!view._filter.get_mapped() || !view._device.get_mapped() || !view._filter.is_sensitive())
        throw new Error('Capture controls not available for retry');
    view._device.selected = 1;
    view._filter.text = 'net 192.0.2.0/24 and udp';
    click('Start recording');
    await wait('capture', () => GLib.file_test(home + '/args', GLib.FileTest.EXISTS));
    if (!read(home + '/args').includes('enp4s0\n') || !read(home + '/args').includes('-f\n' + view._filter.text + '\n'))
        throw new Error('Capture arguments mismatch');
    click('Activity');
    click('Stop recording');
    await wait('closed file', () => view._saved);
    const info = Gio.File.new_for_path(view._saved).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
    if ((info.get_attribute_uint32('unix::mode') & 0o777) !== 0o600)
        throw new Error('Capture is not private');
    if (!read(view._saved).endsWith('flushed\n'))
        throw new Error('Capture was not flushed');
    click('Recorder');
    await wait('recorder', () => find(view.actor, 'Start recording'));
    GLib.unlink(home + '/args');
    click('Start recording');
    await wait('second capture', () => GLib.file_test(home + '/args', GLib.FileTest.EXISTS));
    view.cancelDetails();
    await wait('stop on leave', () => !view._recorder.active);
    if (view._timer || view._request)
        throw new Error('Background poll after leaving Network');
    print('✓ Network GTK filtering, firewall access, recorder and cleanup');
} finally {
    view.cancelDetails();
    window.destroy();
    scope.dispose();
}
