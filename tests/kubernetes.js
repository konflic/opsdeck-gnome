// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {missingTool} from '../extension/lib/availability.js';
import {Scope} from '../extension/lib/scope.js';
import {KubernetesSource} from '../extension/sources/kubernetes.js';

function check(value, message) {
    if (!value)
        throw new Error(message);
}

const home = GLib.get_home_dir();
check(home === GLib.getenv('OPSDECK_KUBE_TEST') && GLib.find_program_in_path('kubectl') === home + '/kubectl' &&
    GLib.find_program_in_path('xdg-terminal-exec') === home + '/xdg-terminal-exec' &&
    GLib.find_program_in_path('gio') === home + '/gio' &&
    GLib.get_user_data_dir() === home + '/data', 'Run with make test-kubernetes');
const settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.opsdeck'});
const scope = new Scope();
const source = new KubernetesSource(settings);
const dir = home + '/trusted folder';
const kube = home + '/.kube';
for (const path of [dir, kube, home + '/data'])
    GLib.mkdir_with_parents(path, 0o700);
const put = (name, data) => GLib.file_set_contents(dir + '/' + name, data + '\n');
const file = name => source.files.get(dir + '/' + name);
const row = name => file(name)?.rows[0];
const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]).trimEnd();
const eligible = () => [...source.files.values()].filter(f => source.eligible(f));
async function wait(test, message) {
    for (let n = 0; n < 180; n++) {
        if (test())
            return;
        await scope.sleep(35);
    }
    throw new Error(message);
}

async function exerciseSource() {
    check(!settings.get_boolean('enable-kubernetes') && !settings.get_strv('kubernetes-folders').length, 'Opt-in defaults');
    check(missingTool('kubernetes', () => false) === 'kubectl' && !missingTool('kubernetes'), 'kubectl availability');
    settings.set_strv('kubernetes-folders', [kube, dir]);
    GLib.file_set_contents(kube + '/config', 'offline\n');
    put('foo-kubeconfig', 'admin reader managed');
    put('mixed.yaml', 'offline admin');
    put('a.json', 'offline dns');
    put('b.kubeconfig', 'timeout');
    put('broken-kubeconfig', 'invalid');
    put('login.yml', 'tls auth expired');
    const special = "team's $HOME & (dev).yaml";
    put(special, 'admin');
    put('split:path.yaml', 'admin');
    put('pod.yaml', 'manifest');
    put('ignore.tmp', 'offline');
    Gio.File.new_for_path(dir + '/link.yaml').make_symbolic_link(dir + '/a.json', null);
    source.start(() => {}, () => false);
    await wait(() => !source.busy, 'Checks stalled');
    const [admin, reader, managed] = file('foo-kubeconfig').rows;
    check(admin.status === 'Reachable' && admin.current && admin.user === 'alice' &&
        admin.nodes === '1/3' && admin.control === 2, 'Identity or node counts');
    check(reader.status === 'Reachable' && reader.nodes === 'Restricted' && managed.control === 'Unknown', 'Limited results');
    check(file('login.yml').rows.map(r => r.status ?? '').join(',') === ',,Reachable', 'Auth and TLS handling');
    check(file('broken-kubeconfig').error && file('pod.yaml').ignore && !file('ignore.tmp') && !file('link.yaml'), 'File filtering');
    const dns = file('a.json').rows[1];
    check(dns.status === 'Unreachable' && dns.error === 'DNS lookup failed', 'Resolver failure was not recognized');
    check(!source.canRemove(file('pod.yaml')) && source.canRemove(file('broken-kubeconfig')), 'Individual file filtering');
    check(!(await source.openTerminal(file('mixed.yaml'), row('mixed.yaml'))).ok, 'Unreachable terminal');
    check(!(await source.openTerminal(file('split:path.yaml'), row('split:path.yaml'))).ok, 'Ambiguous KUBECONFIG path');
    check(!exists(home + '/exported'), 'Unexpected terminal launch');
    check((await source.openTerminal(file(special), row(special))).ok, 'Terminal launch');
    check(read(home + '/shell') === GLib.getenv('SHELL') && read(home + '/exported') === dir + '/' + special &&
        GLib.getenv('KUBECONFIG') === home + '/original', 'Default shell or exported KUBECONFIG');
    put(special, 'offline');
    check(!(await source.openTerminal(file(special), row(special))).ok, 'Replaced kubeconfig opened');
    GLib.unlink(dir + '/' + special);
    print('✓ Kubernetes terminal shell, literal path, isolated environment and stale file protection');
    check(eligible().length === 2 && source.eligible(file('a.json')) && source.eligible(file('b.kubeconfig')), 'Unsafe candidates');
    const shared = file('mixed.yaml');
    check((await source.trash([shared])).skipped === 1 && exists(shared.path), 'Single-item bulk must protect mixed files');
    check((await source.trash([shared], {bulk: false})).moved === 1 && !exists(shared.path), 'Individual multi-context removal');
    await wait(() => !file('mixed.yaml') && !source.busy, 'Removed file still present');
    const replaced = file('login.yml');
    put('login.yml', 'admin');
    check((await source.trash([replaced], {bulk: false})).skipped === 1 && exists(replaced.path), 'Replaced file was removed');
    await wait(() => !source.busy, 'Replacement scan stalled');
    const stale = eligible();
    await source.refresh();
    check(!eligible().length, 'Files being rechecked must be protected');
    await wait(() => !source.busy, 'Refresh stalled');
    check((await source.trash(stale)).skipped === 2, 'A stale confirmation survived a new check');
    await wait(() => !source.busy, 'Rescan stalled');
    const batch = eligible();
    put('a.json', 'admin');
    put('new.yaml', 'offline');
    const report = await source.trash(batch);
    check(report.moved === 1 && report.skipped === 1 && !report.failed, JSON.stringify(report));
    check(exists(home + '/data/Trash/files/b.kubeconfig') && exists(dir + '/a.json') &&
        exists(dir + '/new.yaml') && exists(kube + '/config'), 'Batch changed unconfirmed files');
    await wait(() => row('a.json')?.status === 'Reachable' && source.eligible(file('new.yaml')), 'Replacement');
    const failing = file('new.yaml');
    failing.handle.trash_async = async () => { throw new Error('Unsupported'); };
    put('another.yaml', 'timeout');
    await wait(() => row('another.yaml')?.status === 'Unreachable', 'Addition detection');
    const partial = await source.trash([failing, file('another.yaml')]);
    check(partial.failed === 1 && partial.moved === 1 && exists(failing.path) && !exists(dir + '/another.yaml'),
        'Trash failure must preserve the failed file and continue');
    GLib.rename(dir + '/new.yaml', dir + '/renamed.yaml');
    await wait(() => !file('new.yaml') && row('renamed.yaml')?.status === 'Unreachable', 'Rename detection');
    put('renamed.yaml', 'admin');
    await wait(() => row('renamed.yaml')?.status === 'Reachable', 'Change detection');
    GLib.unlink(dir + '/renamed.yaml');
    await wait(() => !file('renamed.yaml'), 'Delete detection');
    for (let n = 0; n < 40; n++)
        put(n + '-kubeconfig', 'slow');
    await wait(() => exists(home + '/start'), 'New configs not discovered');
    await scope.sleep(200);
    source.stop();
    await scope.sleep(100);
    const started = new TextDecoder().decode(GLib.file_get_contents(home + '/start')[1]).trim().split('\n');
    check(started.length === 4 && !source.files.size, 'Concurrent checks or cancellation');
    print('✓ Kubernetes discovery, reachability, partial access, guarded Trash, file monitoring and cancellation');
}

async function exerciseWindow() {
    const {default: Gtk} = await import('gi://Gtk?version=4.0');
    const {default: Adw} = await import('gi://Adw?version=1');
    const {KubernetesView} = await import('../extension/ui/views/kubernetes.js');
    Adw.init();
    const window = new Gtk.Window({default_width: 460, default_height: 480});
    const hub = {sources: {kubernetes: source}, state: {kubernetes: {enabled: true}}};
    const messages = [];
    let launch;
    const view = new KubernetesView({hub, scope, window, scrollTop() {}, toast: msg => messages.push(msg),
        isBusy: () => false, runAction: (_id, _key, fn, options) => {
            check(!options.refresh, 'Opening a window should leave the tab in place');
            launch = fn();
        }});
    const scroll = new Gtk.ScrolledWindow({child: view.actor});
    window.child = scroll;
    window.present();
    function find(parent, value) {
        if (parent.label === value || parent.tooltip_text === value || parent.icon_name === value || parent.has_css_class(value))
            return parent;
        for (let child = parent.get_first_child(); child; child = child.get_next_sibling()) {
            const found = find(child, value);
            if (found)
                return found;
        }
        return null;
    }
    function click(value) {
        const widget = find(view.actor, value);
        check(widget?.sensitive, 'Missing button ' + value);
        widget.emit('clicked');
    }
    try {
        view.render();
        check(find(view.actor, 'Choose a trusted folder'), 'Missing onboarding');
        put('one.yaml', 'unknown');
        put('two.yaml', 'offline timeout');
        put('three.yaml', 'admin');
        settings.set_strv('kubernetes-folders', [dir]);
        await wait(() => find(view.actor, 'Reachable') && view._clean.sensitive, 'Statuses');
        const terminal = 'utilities-terminal-symbolic';
        view._entry.text = 'Unreachable';
        check(!find(view.actor, terminal), 'Terminal icon on an unreachable row');
        click('opsdeck-files');
        check((await launch).ok && read(home + '/folder') === Gio.File.new_for_path(dir).get_uri(),
            'Folder action must open the containing directory, including spaces in its name');
        view._entry.text = 'Reachable';
        check(find(view.actor, 'opsdeck-files'), 'Missing folder icon on a reachable row');
        click(terminal);
        check((await launch).ok && read(home + '/exported') === dir + '/three.yaml', 'Terminal used the wrong file');
        click('Remove file…');
        check(find(view._dialog, dir + '/three.yaml\nadmin'), 'Wrong file in confirmation');
        view._dialog.response('cancel');
        check(exists(dir + '/three.yaml'), 'Cancel removed reachable file');
        view._entry.text = '';
        click('opsdeck-summary');
        check(find(view.actor, dir + '/one.yaml'), 'Cannot expand details');
        const original = file('one.yaml');
        click('Retry');
        await wait(() => file('one.yaml') !== original && !source.busy, 'Retry');
        view.render();
        check(!row('one.yaml').status && !source.eligible(file('one.yaml')), 'Unknown status must stay out of bulk cleanup');
        check(find(view._widgets.get(row('one.yaml')), 'opsdeck-files'), 'Missing folder icon on an unverified row');
        click('Remove file…');
        check(view._dialog.default_response === 'cancel', 'Destructive default');
        view._dialog.response('cancel');
        check(exists(original.path), 'Cancel removed file');
        click('Remove file…');
        view._dialog.response('trash');
        await wait(() => !file('one.yaml') && messages.length === 1, 'Single removal');
        put('four.yaml', 'offline');
        await wait(() => eligible().length === 2, 'New candidate');
        view._entry.text = 'three.yaml';
        click('Clean unreachable');
        check(view._dialog.heading.includes('2 kubeconfigs'), 'Bulk action must include hidden rows once per file');
        view._dialog.response('cancel');
        check(exists(dir + '/two.yaml') && exists(dir + '/four.yaml'), 'Bulk cancel');
        click('Clean unreachable');
        view._dialog.response('trash');
        await wait(() => !view._clean.sensitive && messages.length === 2, 'Bulk removal');
        check(messages[1].startsWith('2 moved') && exists(dir + '/three.yaml') &&
            !exists(dir + '/two.yaml') && !exists(dir + '/four.yaml'), 'Wrong files moved');
        click('Remove file…');
        view._dialog.response('trash');
        await wait(() => !exists(dir + '/three.yaml') && messages.length === 3, 'Reachable removal');
        GLib.file_set_contents(kube + '/config', 'dns\n');
        view._entry.text = '';
        settings.set_strv('kubernetes-folders', [kube]);
        await wait(() => find(view.actor, 'DNS lookup failed') && !view._clean.sensitive, 'Default file in bulk cleanup');
        click('opsdeck-files');
        check((await launch).ok && read(home + '/folder') === Gio.File.new_for_path(kube).get_uri(),
            'Folder action used the previous watched directory');
        click('Remove file…');
        check(view._dialog.heading.includes('default kubeconfig'), 'Default file warning missing');
        view._dialog.response('trash');
        await wait(() => !exists(kube + '/config') && messages.length === 4, 'Default kubeconfig removal');
        settings.set_strv('kubernetes-folders', []);
        await wait(() => !view._toolbar.visible && !source.files.size, 'Stop watching folder');
        print('✓ Kubernetes GTK search, expansion, Retry, cancel, individual and bulk Trash');
    } finally {
        view.cancelDetails();
        window.destroy();
    }
}

try {
    if (ARGV[0] === 'test-kubernetes-window')
        await exerciseWindow();
    else
        await exerciseSource();
} finally {
    source.stop();
    scope.dispose();
}
