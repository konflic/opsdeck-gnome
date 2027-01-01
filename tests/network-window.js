// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {Scope} from '../extension/lib/scope.js';
import {authorizedCapture, Recorder} from '../extension/sources/recorder.js';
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
let prompts = 0;
// Substitute the entire authorization command. Never run real pkexec or capture tools.
view._recorder = new Recorder((device, filter) => {
    prompts++;
    const args = authorizedCapture(device, filter, () => true);
    return [home + '/tcpdump', ...args.slice(3)];
});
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
    if (prompts)
        throw new Error('Unnecessary authorization for a syntax error or permitted capture');
    click('Recorder');
    await wait('recorder', () => find(view.actor, 'Start recording'));
    // Replace the simulated recorder output with a short Ethernet PCAP.
    const packet = 'd4c3b2a10200040000000000000000000001000001000000' +
        '01000000000000002a0000002a000000' +
        '00000000000000000000000008004500001c0000000040110000c0000201c0000202c001003500080000';
    GLib.file_set_contents(view._saved, Uint8Array.from(packet.match(/../g), byte => parseInt(byte, 16)));
    click('View capture');
    const viewer = view._viewer;
    await wait('packet', () => find(viewer.actor, '192.0.2.1:49153  →  192.0.2.2:53'));
    if (view._timer || view._request || view._tab !== 'Viewer')
        throw new Error('Viewing a file started polling');
    viewer._entry.text = 'udp port:5';
    if (find(viewer.actor, '#1'))
        throw new Error('Partial port match in capture');
    viewer._entry.text = 'udp port:53 #1';
    viewer._list.get_last_child().get_first_child().emit('clicked');
    if (!find(viewer.actor, '42 of 42 bytes captured'))
        throw new Error('Missing expanded packet');
    click('Open file…');
    viewer._chooser.emit('response', Gtk.ResponseType.CANCEL);
    if (!viewer._data?.rows || viewer._chooser)
        throw new Error('Chooser cancellation lost the capture');
    const har = Gio.File.new_for_path(home + '/test.har');
    const entries = Array.from({length: 41}, (_, i) => ({
        request: {method: 'GET', url: `https://example.test/${i}?secret=1`},
        response: {status: i === 40 ? 404 : 200}, timings: {wait: 4},
    }));
    GLib.file_set_contents(har.get_path(), JSON.stringify({log: {entries}}));
    viewer.open(har);
    await wait('HAR', () => find(viewer.actor, '1–40 of 41 requests'));
    click('Next');
    if (!find(viewer.actor, 'GET https://example.test/40'))
        throw new Error('HAR paging or URL redaction failed');
    viewer._entry.text = 'get status:404';
    if (!find(viewer.actor, '1 of 41 requests') || !find(viewer.actor, '#41'))
        throw new Error('HAR search did not reset paging or preserve request numbers');
    viewer._list.get_last_child().get_first_child().emit('clicked');
    if (!find(viewer.actor, 'wait 4 ms'))
        throw new Error('Missing request timing');
    GLib.file_set_contents(har.get_path(), 'malformed');
    await view.refresh();
    if (!viewer._data.error || find(viewer.actor, '#41'))
        throw new Error('Refresh left stale HAR data');
    click('Close');
    viewer.open(har);
    const pending = viewer._request;
    click('Recorder');
    if (!pending.is_cancelled() || viewer._file || viewer._data)
        throw new Error('Viewer did not release its file');
    await wait('recorder after viewing', () => find(view.actor, 'Start recording'));
    GLib.unlink(home + '/args');
    GLib.file_set_contents(home + '/deny', 'cancel');
    click('Start recording');
    await wait('authentication cancelled', () => find(view.actor, 'Recording cancelled.'));
    if (prompts !== 1 || GLib.file_test(view._recorder.path, GLib.FileTest.EXISTS))
        throw new Error('Abandoned capture left a file or prompted more than once');
    GLib.file_set_contents(home + '/deny', 'fail');
    click('Start recording');
    await wait('missing authentication agent', () => view._captureError?.includes('No authentication agent'));
    GLib.file_set_contents(home + '/deny', 'wait');
    click('Start recording');
    await wait('waiting for authorization', () => find(view.actor, 'Waiting for authorization…'));
    await wait('authorized recording', () => find(view.actor, '● Recording on enp4s0'));
    const args = read(home + '/args').trim().split('\n');
    if (prompts !== 3 || args[0] !== '-Z' || args[1] !== GLib.get_user_name() ||
        args[args.indexOf('-i') + 1] !== 'enp4s0' || args.at(-1) !== view._filter.text)
        throw new Error('Authorization changed capture parameters');
    click('Stop recording');
    await wait('authorized capture saved', () => view._saved?.endsWith('.pcap'));
    if (read(view._saved) !== 'simulated capture\nflushed\n')
        throw new Error('Capture pipe lost data');
    GLib.unlink(home + '/args');
    click('Start recording');
    await wait('pending authorization', () => find(view.actor, 'Waiting for authorization…'));
    view.cancelDetails();
    await wait('stop during authorization', () => !view._recorder.active);
    if (GLib.file_test(home + '/args', GLib.FileTest.EXISTS))
        throw new Error('Started after leaving during authorization');
    view.render();
    await wait('recorder after cancellation', () => find(view.actor, 'Start recording'));
    GLib.file_set_contents(home + '/deny', 'ok');
    click('Start recording');
    await wait('second capture', () => GLib.file_test(home + '/args', GLib.FileTest.EXISTS));
    view.cancelDetails();
    await wait('stop on leave', () => !view._recorder.active);
    if (view._timer || view._request)
        throw new Error('Background poll after leaving Network');
    print('✓ Network GTK filtering, firewall access, recorder, file viewer and cleanup');
} finally {
    view.cancelDetails();
    window.destroy();
    scope.dispose();
}
