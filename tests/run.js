// SPDX-License-Identifier: MIT
//
// Unit tests for the data layer. Run with:  gjs -m tests/run.js
// Only pure parsers and helpers are exercised; nothing here kills, stops
// or contacts anything.

import GLib from 'gi://GLib';
import System from 'system';

import {formatAgo, formatDuration, matchesQuery, usageLevel} from '../extension/lib/format.js';
import {isLoopback, parseUsers, splitHostPort} from '../extension/lib/sockets.js';
import {clipboardFormat, ClipHistory, decodeText, fileOffer, FILES, MAX_BYTES, MAX_PINS, parseFiles, preview,
    textFormat} from '../extension/lib/clipboard.js';
import {Emitter} from '../extension/lib/emitter.js';
import {escalate, isGone, isSessionCritical, signalBlocker} from '../extension/lib/process.js';
import {self} from '../extension/lib/subprocess.js';
import {Scope} from '../extension/lib/scope.js';
import {updateDue} from '../extension/lib/updates.js';
import {defaults, moveBlock, readProfile, serializeProfile, taskState, validateProfile} from '../extension/lib/panelLayout.js';
import {missingTool} from '../extension/lib/availability.js';
import {Hub, SOURCE_IDS} from '../extension/lib/hub.js';
import {cpuPercent, describeCmdline, diskInventory, formatBytes, formatRate, netRates, parseLoadavg, parseMeminfo, parseMounts, parseNetDev,
    parseNvidiaSmi, parseProcStat, parseTop, parseTopMem, parseUptime, pickCpuTemp} from '../extension/lib/procfs.js';
import {RowDetails} from '../extension/lib/rowDetails.js';
import {BranchFolds, treeRows} from '../extension/lib/tree.js';
import {AptSource, packageForest} from '../extension/sources/apt.js';
import {processDetail, processRows, processTree, sortedProcesses} from '../extension/sources/cpu.js';
import {parseFlatpaks, purgeArgs} from '../extension/sources/flatpak.js';
import {describePort, matchesPort, parseListening, visiblePorts} from '../extension/sources/ports.js';
import {matchesSession, parseEstablished, parseSshArgs, parseWho} from '../extension/sources/ssh.js';
import {connectionArgs} from '../extension/lib/ssh.js';
import {classifyDockerError, DockerSource, hostPortIndex, parseContainers, parseImages, parseLabels, parsePublished, parseStats, parseVolumes,
    publishedPorts, runImageArgs} from '../extension/sources/docker.js';
import {SystemSource} from '../extension/sources/system.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const fixture = name => new TextDecoder().decode(
    GLib.file_get_contents(`${here}/fixtures/${name}`)[1]);

let passed = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        passed++;
    } catch (e) {
        failures.push(`✗ ${name}\n    ${e.message}`);
    }
}

function eq(actual, expected, what = '') {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b)
        throw new Error(`${what ? `${what}: ` : ''}expected ${b}, got ${a}`);
}

// ── lib ───────────────────────────────────────────────────────────────────
test('panel edits keep the original layout intact and fit icons to the panel', () => {
    const saved = defaults();
    const draft = moveBlock(saved, 'apps', 0, 0);
    eq(saved.groups[0], ['clock']);
    eq(draft.groups.slice(0, 2), [['apps', 'clock'], []]);
    const overrides = {'org.gnome.Terminal.desktop': 'utilities-terminal'};
    const small = validateProfile({...draft, height: 26, size: 42, overrides});
    eq(small.size, 20);
    eq(small.overrides, overrides);
    eq(saved.enabled, false);
});

test('taskbar distinguishes pinned, background, active and focused apps across windows', () => {
    const here = {located_on_workspace: workspace => workspace === 1};
    const minimized = {...here, minimized: true};
    const elsewhere = {located_on_workspace: workspace => workspace === 2};
    eq(taskState([], null, 1), null);
    eq(taskState([elsewhere, minimized], null, 1), 'running');
    eq(taskState([elsewhere, minimized], null, 2), 'active');
    eq(taskState([minimized, here], elsewhere, 1), 'active');
    eq(taskState([elsewhere, here], here, 1), 'focused');
});

test('taskbar preserves old focus and hover preferences and round-trips the new controls', () => {
    const load = raw => readProfile({get_string: () => raw, get_boolean: () => false});
    const old = {enabled: true, groups: defaults().groups, edge: 'Top', height: 36, size: 25, padding: 3,
        idle: 0, active: 80, background: '#151219', icons: 'Symbolic', deck: 'Grid', secondary: false,
        marker: 'Underline', previews: false};
    const p = load(JSON.stringify(old));
    eq([p.focusedMarker, p.hoverMode, p.icons, p.size], ['Underline', 'App name', 'Symbolic', 25]);
    eq([p.iconGap, p.iconPadding, p.hoverDelay, p.runningMarker, p.activeMarker], [0, 2, 400, 'Dot', 'Dot']);
    const changed = {...p, focusedMarker: 'None', activeMarker: 'Dash', runningColor: '#112233',
        iconGap: 12, iconPadding: 8, hoverDelay: 0, hoverMode: 'Off', focusHighlight: false, hoverHighlight: false};
    for (const legacy of [true, false]) {
        const raw = serializeProfile(changed, legacy);
        eq(load(raw), changed);
        eq(JSON.parse(raw).previews, false);
        eq(JSON.parse(raw).marker, 'Dash');
    }
});

test('keyboard language follows the old status block and saves independent moves across upgrades', () => {
    const load = raw => readProfile({get_string: () => raw, get_boolean: () => false});
    const old = {...defaults(), groups: [['deck', 'clock'], ['apps'], ['tray', 'system'], ['grid', 'overview', 'desktop']]};
    const saved = load(JSON.stringify(old));
    eq(saved.groups[2], ['tray', 'language', 'system']);
    eq(saved.groups[0], ['deck', 'clock']);
    for (const zone of [0, 1, 2, 3]) {
        const moved = moveBlock(saved, 'language', zone, 1);
        const raw = serializeProfile(moved);
        eq(JSON.parse(raw).groups, moved.groups);
        const legacy = serializeProfile(moved, true);
        eq(JSON.parse(legacy).groups, old.groups);
        eq(load(legacy).groups, moved.groups);
        eq(load(raw).groups, moved.groups);
    }
    const hidden = {...old, groups: [['deck', 'clock'], ['apps'], ['system'], ['tray', 'grid', 'overview', 'desktop']]};
    eq(load(JSON.stringify(hidden)).groups[3][1], 'language');
});

test('retired shortcuts disappear from visible and hidden groups without shifting the keyboard', () => {
    const old = {...defaults(), groups: [['overview', 'clock', 'desktop'], ['apps'], ['deck', 'tray', 'system'], ['grid']],
        languagePosition: [0, 2]};
    const p = readProfile({get_string: () => JSON.stringify(old), get_boolean: () => false});
    eq(p.groups, [['clock', 'language'], ['apps'], ['deck', 'tray', 'system'], []]);
    eq(defaults().groups[3], []);
    eq(JSON.parse(serializeProfile(p)).groups, p.groups);
});

test('panel refuses missing or repeated blocks, hidden controls and invalid styles', () => {
    const p = defaults();
    for (const attempt of [
        () => moveBlock(p, 'deck', 3),
        () => moveBlock(p, 'system', 3),
        () => validateProfile({...p, groups: [['clock'], ['clock'], ...p.groups.slice(2)]}),
        () => validateProfile({...p, background: '#000000; color: red'}),
        () => validateProfile({...p, padding: -1}),
        () => validateProfile({...p, runningColor: '#123456; color: red'}),
        () => validateProfile({...p, activeMarker: 'Circle'}),
        () => validateProfile({...p, iconGap: 1.5}),
        () => validateProfile({...p, iconPadding: -1}),
        () => validateProfile({...p, hoverMode: 'unknown'}),
        () => validateProfile({...p, hoverDelay: 2001}),
        () => validateProfile({...p, hoverHighlight: 'false'}),
        () => validateProfile({...p, overrides: {'launcher.desktop': '/tmp/icon.svg'}}),
    ]) {
        let rejected = false;
        try {
            attempt();
        } catch {
            rejected = true;
        }
        eq(rejected, true);
    }
});

test('panel uses the saved layout and honors existing spacing and counter settings', () => {
    const settings = {get_boolean: () => true, get_int: () => 6,
        get_string: () => JSON.stringify({...defaults(), enabled: true, edge: 'Top'})};
    const p = readProfile(settings);
    eq([p.enabled, p.edge, p.padding, p.deck], [true, 'Top', 6, 'Counters']);
});

test('Shell manages eight shared sources separately from the window journal', () => {
    eq(SOURCE_IDS, ['system', 'cpu', 'ports', 'ssh', 'docker', 'apt', 'flatpak', 'clipboard']);
});

test('automatic checks respect frequency, channel, retry delays and opt-out', () => {
    const start = 1000000000;
    const values = {'update-checks': true, 'update-frequency': 'daily', 'update-channel': 'stable'};
    const settings = {get_boolean: k => values[k], get_string: k => values[k]};
    eq(updateDue(settings, start), true);
    const last = {channel: 'stable', time: start};
    values['update-result'] = JSON.stringify(last);
    eq(updateDue(settings, start + 86400000 - 1), false);
    eq(updateDue(settings, start + 86400000), true);
    values['update-frequency'] = 'weekly';
    eq(updateDue(settings, start + 86400000), false);
    values['update-result'] = JSON.stringify({...last, error: 'Offline'});
    eq(updateDue(settings, start + 3600000), true);
    values['update-channel'] = 'preview';
    eq(updateDue(settings, start), true);
    values['update-checks'] = false;
    eq(updateDue(settings, start), false);
});

test('module discovery checks only its required tools and accepts partial SSH support', () => {
    const installed = new Set(['who', 'apt', 'ps']);
    const find = name => installed.has(name);
    eq(SOURCE_IDS.filter(id => !missingTool(id, find, () => false)), ['system', 'cpu', 'ssh', 'clipboard']);
    eq(missingTool('apt', find, () => true), null);
    eq(missingTool('logs', () => false), 'systemd (journalctl)');
    eq(missingTool('logs', name => name === 'journalctl'), null);
    installed.add('ss').add('docker').add('flatpak');
    installed.delete('who');
    eq(SOURCE_IDS.filter(id => missingTool(id, find, () => true)), []);
});

test('Trees start folded, keep individual choices, and bulk actions apply to new parents', () => {
    const data = [{key: 'a'}, {key: 'b', parent: 'a'}, {key: 'c', parent: 'b'}];
    const folds = new BranchFolds();
    const rows = () => treeRows(data, p => p.key, null, folds).map(p => p.key);
    eq(rows(), ['a']);
    folds.toggle('a');
    eq(rows(), ['a', 'b']);
    folds.setAll(false);
    data.push({key: 'd', parent: 'c'});
    eq(rows(), ['a', 'b', 'c', 'd']);
    folds.toggle('b');
    eq(rows(), ['a', 'b']);
    folds.setAll(true);
    eq(rows(), ['a']);
    eq(treeRows(data, p => p.key, p => p.key === 'd', folds).length, 4);
    eq(rows(), ['a']);
});

test('APT tree summaries show each package once and omit detail lists', () => {
    const packages = packageForest([
        {key: 'a', auto: false, dependencies: ['lib', 'b']},
        {key: 'b', auto: false, dependencies: ['lib']},
        {key: 'lib', auto: true, dependencies: ['dep:i386']},
        {key: 'dep:i386', auto: true, dependencies: []},
    ]);
    eq(packages.map(p => p.parent), [null, null, 'a', 'lib']);
    eq(packages.some(p => 'requiredBy' in p || 'dependencies' in p), false);
    const search = treeRows(packages, p => p.key, p => p.key === 'dep:i386', new Set(['a']));
    eq(search.map(p => [p.key, p.depth]), [['a', 0], ['lib', 1], ['dep:i386', 2]]);
});

test('APT includes disconnected automatic dependency cycles and missing references', () => {
    const packages = packageForest([
        {key: 'a', auto: true, dependencies: ['b']},
        {key: 'b', auto: true, dependencies: ['a']},
        {key: 'c', auto: true, dependencies: ['missing']},
    ]);
    eq(treeRows(packages, p => p.key, null, new Set()).map(p => [p.key, p.depth]),
        [['a', 0], ['b', 1], ['c', 0]]);
});

test('process tree sorts siblings, handles missing parents and reveals matching descendants', () => {
    const data = [[4, 2, 15], [1, 0, 0], [3, 1, 20], [2, 1, 5], [8, 7, 1]]
        .map(([pid, parent, cpu]) => ({pid, parent, cpu, command: `task${pid}`, key: String(pid)}));
    const tree = (query, collapsed) => processTree(data, query, 'cpu-desc', new Set(collapsed))
        .map(p => [p.pid, p.depth]);
    eq(tree('', []), [[8, 0], [1, 0], [3, 1], [2, 1], [4, 2]]);
    eq(tree('', ['1']), [[8, 0], [1, 0]]);
    eq(tree('task4', ['1']), [[1, 0], [2, 1], [4, 2]]);
    eq(tree('missing', []), []);
    eq(processTree(data, 'task4', 'cpu-desc', new Set(), new Set(['2'])).map(p => p.pid), [1, 2]);
    data.push({pid: 7, parent: 8, key: '7', cpu: 5});
    eq(new Set(tree('', []).map(([pid]) => pid)).size, data.length);
});

test('Flatpak handles blank fields and selects a single fully qualified app', () => {
    const [app] = parseFlatpaks('org.example.App\tx86_64\tstable\tsystem\tflathub\tExample\t\t32 MB\torg.example.Sdk\n');
    eq([app.version, app.size], ['', '32 MB']);
    eq(purgeArgs(app), ['uninstall', '--system', '--app', '--delete-data', '--noninteractive', '--assumeyes',
        'app/org.example.App/x86_64/stable']);
    eq(purgeArgs({...app, installation: 'work'})[1], '--installation=work');
    for (const bad of [{id: ''}, {id: '--all'}, {arch: '*'}, {branch: undefined},
        {branch: '../stable'}, {installation: '-y'}])
        eq(purgeArgs({...app, ...bad}), null);
});

test('Docker images preserve tagged, untagged and digest references', () => {
    const rows = parseImages([
        {ID: 'sha256:0123456789abcdef', Repository: 'localhost:5000/api', Tag: 'prod', Digest: '<none>'},
        {ID: '123', Repository: '<none>', Tag: '<none>', Digest: '<none>'},
        {ID: '456', Repository: 'repo', Tag: '<none>', Digest: 'sha256:abcdef'},
    ].map(o => JSON.stringify(o)).join('\n'));
    eq(rows.map(i => [i.ref, i.shortId]), [['localhost:5000/api:prod', '0123456789ab'], ['', '123'],
        ['repo@sha256:abcdef', '456']]);
});

test('Docker volumes retain scope, driver and Compose project without arbitrary labels', () => {
    const rows = parseVolumes('diagnostic\nnull\n' + JSON.stringify({Name: 'shop_db', Driver: 'local',
        Scope: 'local', Labels: 'com.docker.compose.project=shop,extra=private'}));
    eq(rows, [{name: 'shop_db', driver: 'local', scope: 'local', project: 'shop'}]);
    eq(parseVolumes(''), []);
});

test('CPU keeps idle and multiword tasks, matches current samples and falls back to lifetime usage', () => {
    const rows = processRows([
        '1 0 root 4500 0.1 Mon Dec 21 09:00:00 2026 systemd',
        '27 1 alex 1234 7.5 Mon Dec 21 09:11:00 2026 Test Worker',
    ].join('\n'), 'PID USER PR NI VIRT RES SHR S %CPU %MEM TIME+ COMMAND\n27 alex 20 0 2g 1234 12 R 132.4 0.1 0:02.03 Test Worker');
    eq(rows.map(p => [p.command, p.cpu, p.average]), [['systemd', 0.1, true], ['Test Worker', 132.4, false]]);
    eq([rows[1].parent, rows[1].rss, 'threads' in rows[1], 'uid' in rows[1]], [1, 1234 * 1024, false, false]);
    const line = '27 1000 5 Rl 40 00:00:02 Mon Dec 21 09:11:00 2026 Test Worker';
    const details = processDetail(line, rows[1].key);
    eq([details.threads, details.state, details.uid], [5, 'R', 1000]);
    eq(processDetail(line.replace('09:11:00', '09:11:01'), rows[1].key), null);
    eq(sortedProcesses(rows, 'WORK', 'command-asc').map(p => p.pid), [27]);
    eq(sortedProcesses(rows, 'root', 'user-asc').map(p => p.pid), [1]);
});

test('all CPU sort columns work in both directions across a full process list', () => {
    const rows = Array.from({length: 110}, (_, i) => ({pid: i + 1, command: `task${1000 + i}`,
        user: `user${1000 + i}`, cpu: i, rss: i * 5000}));
    for (const field of ['pid', 'cpu', 'rss', 'user', 'command']) {
        eq(sortedProcesses(rows, '', `${field}-desc`)[0].pid, 110);
        eq(sortedProcesses(rows, '', `${field}-asc`)[0].pid, 1);
    }
    eq(sortedProcesses(rows, 'task1109', 'pid-asc')[0].pid, 110);
    eq(rows[0].pid, 1);
});

test('port details preserve both IPv4 and IPv6 endpoints', () => {
    const e = {proto: 'tcp', port: 80, hosts: ['127.0.0.1', '::1'], processes: []};
    eq(describePort(e), 'TCP 127.0.0.1:80, [::1]:80  unknown process');
    eq(matchesPort(e, '::1'), true);
});

test('clipboard round-trips local file groups without recording cuts, secrets or remote paths', () => {
    const uris = 'file:///tmp/one%20file\r\nfile:///tmp/two\r\n';
    const paths = '/tmp/one file\n/tmp/two';
    eq(clipboardFormat(['text/plain', 'text/uri-list', FILES]), FILES);
    eq(clipboardFormat(['text/plain', 'text/uri-list']), 'text/uri-list');
    eq(clipboardFormat(['text/uri-list', 'application/x-kde-cutselection']), null);
    eq(clipboardFormat([FILES, 'password']), null);
    eq(parseFiles(FILES, 'copy\n' + uris), paths);
    eq(parseFiles('text/uri-list', '# comment\n' + uris), paths);
    eq(parseFiles(FILES, fileOffer(paths)), paths);
    for (const bad of ['cut\n' + uris, 'copy\nfile:///tmp/bad%0Aname', 'copy\nfile://other/tmp/a',
        'copy\nfile:///tmp/good\nhttps://example.test/a', 'copy\nfile:///tmp/%xx', 'copy\n'])
        eq(parseFiles(FILES, bad), null);
});

test('clipboard redaction survives copying again and pinning, and distinguishes paths from plain text', () => {
    const history = new ClipHistory(5);
    history.add('/tmp/a', true);
    const id = history.items[0].id;
    history.toggleHidden(id);
    history.togglePin(id);
    history.add('/tmp/a');
    history.add('/tmp/a', true);
    eq(history.items.length, 2);
    eq(history.previews(false).map(i => i.text), [undefined, '/tmp/a']);
    eq(history.previews(true).some(i => 'text' in i), false);
    eq(history.items[0].pinned, true);
    history.toggleHidden(id);
    eq(history.previews(false)[0].text, '/tmp/a');
});

test('Docker image runs use the selected local ID and only pass commands after the image', () => {
    const id = 'sha256:' + 'a'.repeat(64);
    eq(runImageArgs({id, ref: 'repo:latest'}, false), ['run', '--pull=never', '--detach', id]);
    eq(runImageArgs({id}, true, ['echo', 'two words', '--privileged']),
        ['run', '--pull=never', '-it', id, 'echo', 'two words', '--privileged']);
    eq(runImageArgs({id: '--help'}, false), null);
});

test('clipboard accepts UTF-8 and checks all offered types for sensitive hints', () => {
    eq(textFormat(['text/plain', 'text/plain;charset=utf-8']), 'text/plain;charset=utf-8');
    eq(textFormat(['UTF8_STRING']), 'UTF8_STRING');
    for (const marker of ['x-kde-passwordManagerHint', 'text/uri-list', 'x-special/gnome-copied-files',
        'application/x-keepassxc', 'application/x-sensitive'])
        eq(textFormat(['text/plain', marker]), null);
    eq(textFormat(['image/png', 'text/html']), null);
    eq(textFormat([]), null);
});

test('clipboard preserves exact text and ignores invalid or oversized transfers', () => {
    const text = '  Привет 🙂\nline two  ';
    eq(decodeText(new TextEncoder().encode(text)), text);
    eq(decodeText(new Uint8Array([0xff, 0x41])), null);
    eq(decodeText(new Uint8Array([65, 0, 66])), null);
    eq(decodeText(new Uint8Array([10, 32, 9])), null);
    eq(decodeText(new Uint8Array(MAX_BYTES).fill(65)).length, MAX_BYTES);
    eq(decodeText(new Uint8Array(MAX_BYTES + 1).fill(65)), null);
});

test('clipboard deduplicates, preserves pins and evicts old recent entries', () => {
    const h = new ClipHistory(2);
    h.add('alpha');
    const id = h.items[0].id;
    h.togglePin(id);
    for (const value of ['beta', 'gamma', 'alpha', 'delta'])
        h.add(value);
    eq(h.items.map(i => i.text), ['delta', 'alpha', 'gamma']);
    eq(h.items[1].id, id);
    eq(h.items[1].pinned, true);
    h.trim(1);
    eq(h.items.map(i => i.text), ['delta', 'alpha']);
    h.togglePin(id);
    eq(h.items.map(i => i.text), ['alpha']);
    h.remove(id);
    eq(h.items, []);
});

test('clipboard pins stay bounded and clear removes pins too', () => {
    const h = new ClipHistory(1);
    for (let i = 0; i <= MAX_PINS; i++) {
        h.add(String(i));
        eq(h.togglePin(h.items[0].id), i < MAX_PINS);
    }
    eq(h.items.length, MAX_PINS + 1);
    h.clear();
    eq(h.items, []);
});

test('clipboard previews are single line, bounded and searchable', () => {
    eq(preview(' \nOne\t two\u202e '), 'One two');
    eq(preview('abc'.repeat(100)).length, 181);
    eq(matchesQuery('TWO', 'One\ntwo'), true);
});

test('splitHostPort handles v4, v6, wildcard and zones', () => {
    eq(splitHostPort('0.0.0.0:22'), {host: '0.0.0.0', port: 22});
    eq(splitHostPort('[::]:80'), {host: '::', port: 80});
    eq(splitHostPort('*:5353'), {host: '*', port: 5353});
    eq(splitHostPort('127.0.0.53%lo:53'), {host: '127.0.0.53', port: 53});
    eq(splitHostPort('[fe80::1%eth0]:546'), {host: 'fe80::1', port: 546});
    eq(splitHostPort('nonsense'), null);
    eq(splitHostPort('host:99999'), null);
});

test('parseUsers dedupes pids and keeps names with spaces', () => {
    eq(parseUsers('users:(("nginx",pid=1,fd=6),("nginx",pid=2,fd=6),("nginx",pid=1,fd=7))'),
        [{name: 'nginx', pid: 1}, {name: 'nginx', pid: 2}]);
    eq(parseUsers('users:(("avahi daemon",pid=9,fd=1))'), [{name: 'avahi daemon', pid: 9}]);
    eq(parseUsers(''), []);
});

test('isLoopback', () => {
    eq([isLoopback('127.0.0.1'), isLoopback('::1'), isLoopback('0.0.0.0'), isLoopback('::')],
        [true, true, false, false]);
});

test('format helpers', () => {
    const now = 1_000_000_000;
    eq(formatAgo(0, now), 'never');
    eq(formatAgo(now - 2000, now), 'just now');
    eq(formatAgo(now - 42_000, now), '42s ago');
    eq(formatAgo(now - 5 * 60_000, now), '5m ago');
    eq(formatAgo(now - 3 * 3_600_000, now), '3h ago');
    eq(formatDuration(45 * 60_000), '45m');
    eq(formatDuration(125 * 60_000), '2h 05m');
    eq(formatDuration(76 * 3_600_000), '3d 4h');
    eq([usageLevel(10), usageLevel(70), usageLevel(95)], ['ok', 'warn', 'critical']);
    eq(matchesQuery(' NGI ', 'nginx', 80), true);
    eq(matchesQuery('', null), true);
    eq(matchesQuery('zzz', 'nginx', null, 80), false);
});

test('Emitter connect/emit/disconnect', () => {
    const e = new Emitter();
    const seen = [];
    const id = e.connect('changed', v => seen.push(v));
    e.connect('other', () => seen.push('no'));
    e.emit('changed', 1);
    e.disconnect(id);
    e.emit('changed', 2);
    eq(seen, [1]);
});

// ── ports ─────────────────────────────────────────────────────────────────
test('parseListening merges duplicate sockets and v4/v6 binds', () => {
    const ports = parseListening(fixture('ss-listening.txt'));
    eq(ports.map(p => `${p.proto}/${p.port}`),
        ['tcp/22', 'udp/53', 'udp/1900', 'tcp/5173', 'udp/5353', 'tcp/8080', 'tcp/9000']);
    const ssh = ports.find(p => p.port === 22);
    eq(ssh.hosts, ['0.0.0.0', '::']);
    eq(ssh.processes, []);
    eq(ssh.localOnly, false);
    const vite = ports.find(p => p.port === 5173);
    eq(vite.hosts, ['127.0.0.1', '::1']);
    eq(vite.localOnly, true);
    eq(ports.find(p => p.port === 1900).processes, [{name: 'spotify', pid: 2032548}]);
    eq(ports.find(p => p.port === 8080).processes.map(p => p.pid), [310, 311]);
    eq(ports.find(p => p.port === 9000).hosts, ['fe80::1']);
    eq(ports.find(p => p.port === 5353).processes[0].name, 'avahi daemon');
});

test('port range + query filters', () => {
    const ports = parseListening(fixture('ss-listening.txt'));
    const range = {get_int: k => ({'port-range-min': 1024, 'port-range-max': 9999})[k], get_boolean: () => true};
    eq(visiblePorts(ports, range).map(p => p.port), [1900, 5173, 5353, 8080, 9000]);
    eq(ports.filter(p => matchesPort(p, 'nginx')).map(p => p.port), [8080]);
    eq(ports.filter(p => matchesPort(p, '4242')).map(p => p.port), [5173]);
    eq(ports.filter(p => matchesPort(p, 'udp')).length, 3);
});

const target = argv => parseSshArgs(argv).target;

// ── ssh ───────────────────────────────────────────────────────────────────

test('SSH destinations are separate arguments and safe for terminal launch', () => {
    eq(connectionArgs({host: 'bastion'}), ['--', 'bastion']);
    eq(connectionArgs({host: '::1', user: 'deploy', port: '2222'}), ['-l', 'deploy', '-p', '2222', '--', '::1']);
    for (const options of [{host: '-v'}, {host: 'host command'}, {host: 'x', user: 'x;ls'},
        {host: 'x', port: '65536'}, {host: 'x', key: {pair: true, name: '../x'}}]) {
        let rejected = false;
        try {
            connectionArgs(options);
        } catch {
            rejected = true;
        }
        eq(rejected, true);
    }
});
test('parseWho keeps only remote logins', () => {
    const s = parseWho(fixture('who.txt'));
    eq(s.map(x => `${x.user}@${x.from}/${x.tty}`),
        ['deploy@203.0.113.50/pts/3', 'bob@fe80::1/pts/4', 'carol@laptop.example.lan/pts/5']);
    eq(s[0].since, '2026-10-21 11:02');
});

test('parseWho accepts the traditional date format', () => {
    eq(parseWho('root     pts/0        Oct 21 09:15 (192.0.2.1)\n').map(s => s.from), ['192.0.2.1']);
});

test('parseEstablished finds ssh clients only, with or without State column', () => {
    const s = parseEstablished(fixture('ss-established.txt'));
    eq(s[0].local, {host: '10.0.6.82', port: 51544});
    eq(matchesSession(s[1], '2222'), true);
    eq(s.map(x => [x.pid, x.host, x.port]),
        [[5150, '203.0.113.7', 22], [5151, '2001:db8::42', 2222], [5152, '198.51.100.9', 22]]);
});

test('parseSshTarget extracts the destination from argv', () => {
    eq(target(['ssh', 'deploy@web-1']), 'deploy@web-1');
    eq(target(['ssh', '-p', '2222', '-i', '/k', 'web-1', 'uptime']), 'web-1');
    eq(target(['/usr/bin/ssh', '-l', 'root', '-A', 'db']), 'root@db');
    eq(target(['ssh', '-lroot', 'db']), 'root@db');
    eq(target(['ssh', '-NL', '8080:localhost:80', 'bastion']), 'bastion');
    eq(target(['ssh', '-o', 'StrictHostKeyChecking=no', '--', 'h']), 'h');
    eq(target(['ssh', 'ssh://me@h:2200']), 'ssh://me@h:2200');
    eq(target(['ssh', '-v']), null);
});

test('parseSshArgs: options after the destination, remote command stops parsing', () => {
    eq(target(['ssh', 'bastion', '-L', '8080:db:5432']), 'bastion');
    eq(parseSshArgs(['ssh', 'bastion', '-L', '8080:db:5432']).forwards,
        [{type: 'L', listen: '8080', to: 'db:5432'}]);
    eq(parseSshArgs(['ssh', 'host', 'ls', '-L', '1:a:2']).forwards, []);
});

test('parseSshArgs forwards: -L/-R/-D, combined flags, binds, IPv6, sockets, -o', () => {
    const {target, forwards} = parseSshArgs(['ssh', '-fNL', '5433:db.internal:5432', '-L127.0.0.1:8080:web:80',
        '-D', '1080', '-R', '9000:localhost:3000', '-L', '[::1]:6000:[fd00::5]:6379',
        '-L', '7000:/run/app.sock', '-R', '2222',
        '-o', 'LocalForward 4000 api:443', '-o', 'DynamicForward=127.0.0.1:1081', '-o', 'ServerAliveInterval=30',
        'deploy@jump']);
    eq(target, 'deploy@jump');
    eq(forwards, [
        {type: 'L', listen: '5433', to: 'db.internal:5432'},
        {type: 'L', listen: '127.0.0.1:8080', to: 'web:80'},
        {type: 'D', listen: '1080', to: null},
        {type: 'R', listen: '9000', to: 'localhost:3000'},
        {type: 'L', listen: '[::1]:6000', to: '[fd00::5]:6379'},
        {type: 'L', listen: '7000', to: '/run/app.sock'},
        {type: 'R', listen: '2222', to: null},
        {type: 'L', listen: '4000', to: 'api:443'},
        {type: 'D', listen: '127.0.0.1:1081', to: null},
    ]);
});

// ── docker ────────────────────────────────────────────────────────────────
test('parseContainers', () => {
    const c = parseContainers(fixture('docker-ps.jsonl'));
    eq(c.map(x => x.name), ['shop-cache-1', 'shop-db-1', 'api']);
    eq(c[0].project, 'shop');
    eq(c[0].ports, ['32918→6379/tcp']);
    eq(c[2].running, false);
    eq(c[2].state, 'exited');
    eq(c[2].ports, ['8080→80/tcp']);
    eq(c[2].project, null);
});

test('docker helpers', () => {
    eq(parseLabels('a=1,b=x=y'), {a: '1', b: 'x=y'});
    eq(publishedPorts('0.0.0.0:3000-3002->3000-3002/tcp'), ['3000-3002→3000-3002/tcp']);
    eq(classifyDockerError('permission denied while trying to connect to the Docker daemon socket').kind, 'permission');
    eq(classifyDockerError('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?').kind, 'daemon');
    eq(classifyDockerError('failed to connect to the docker API at unix:///x.sock; check if the path is correct and if the daemon is running: dial unix /x.sock: connect: no such file or directory').kind, 'daemon');
    eq(classifyDockerError('Error: something odd\nmore').message, 'Error: something odd');
});

test('parsePublished expands ranges and dedupes v4/v6', () => {
    eq(parsePublished('0.0.0.0:8080->80/tcp, :::8080->80/tcp, 5432/tcp, 127.0.0.1:5353->53/udp'),
        [{hostPort: 8080, proto: 'tcp', containerPort: '80'}, {hostPort: 5353, proto: 'udp', containerPort: '53'}]);
    eq(parsePublished('0.0.0.0:3000-3002->4000-4002/tcp').map(p => `${p.hostPort}:${p.containerPort}`),
        ['3000:4000', '3001:4001', '3002:4002']);
    eq(parsePublished('0.0.0.0:1-65535->1-65535/tcp').length, 1025);
});

test('hostPortIndex prefers running containers', () => {
    const c = parseContainers(fixture('docker-ps.jsonl'));
    const idx = hostPortIndex(c);
    eq(idx.get('tcp/32918'), {name: 'shop-cache-1', containerPort: '6379', running: true});
    eq(idx.get('tcp/8080').name, 'api');
    eq(idx.has('udp/8080'), false);
    const both = hostPortIndex([
        {name: 'new', running: true, published: [{hostPort: 80, proto: 'tcp', containerPort: '80'}]},
        {name: 'old', running: false, published: [{hostPort: 80, proto: 'tcp', containerPort: '80'}]},
    ]);
    eq(both.get('tcp/80').name, 'new');
    eq(hostPortIndex(null).size, 0);
});

test('parseStats', () => {
    const s = parseStats(fixture('docker-stats.jsonl'));
    eq(s.size, 2);
    eq(s.get('20e034387a26'), {cpu: '0.16%', mem: '6.379MiB', memPct: 0.02});
    eq(s.get('a5f9bcbca836').cpu, '7.75%');
});

// ── system (procfs) ───────────────────────────────────────────────────────
test('parseProcStat + cpuPercent', () => {
    const a = parseProcStat('cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 50 0 50 350 50 0 0 0 0 0\ncpu1 50 0 50 350 50 0 0 0 0 0\nintr 1 2\n');
    const b = parseProcStat('cpu  250 0 150 800 100 0 0 0 0 0\ncpu0 150 0 100 350 50 0 0 0 0 0\ncpu1 100 0 50 450 50 0 0 0 0 0\n');
    eq(a.total, [200, 800]);
    eq(a.cores.size, 2);
    eq(cpuPercent(a.total, b.total), 66.66666666666666);
    eq(cpuPercent(a.cores.get(0), b.cores.get(0)), 100);
    eq(cpuPercent(a.cores.get(1), b.cores.get(1)), 33.33333333333333);
    eq(cpuPercent(null, b.total), null);
    eq(cpuPercent(b.total, b.total), 0);
});

test('parseProcStat keys cores by id when CPUs are offline (nosmt / hotplug)', () => {
    const s = parseProcStat('cpu  1 0 1 8 0 0 0 0 0 0\ncpu0 1 0 1 8 0 0 0 0 0 0\ncpu2 1 0 1 8 0 0 0 0 0 0\ncpu6 1 0 1 8 0 0 0 0 0 0\n');
    eq([...s.cores.keys()], [0, 2, 6]);
    eq([...s.cores.values()].every(v => Array.isArray(v) && v.length === 2), true);
});

test('parseMeminfo uses MemAvailable', () => {
    const m = parseMeminfo('MemTotal:       32000000 kB\nMemFree:  1000000 kB\nMemAvailable:   24000000 kB\n' +
        'Buffers: 1 kB\nSwapTotal:      8000000 kB\nSwapFree:       6000000 kB\nHugePages_Total:       0\n');
    eq(m, {total: 32000000 * 1024, used: 8000000 * 1024, available: 24000000 * 1024,
        swapTotal: 8000000 * 1024, swapUsed: 2000000 * 1024});
});

test('loadavg, uptime', () => {
    eq(parseLoadavg('18.03 28.44 22.07 12/3307 3310823\n'), [18.03, 28.44, 22.07]);
    eq(parseUptime('195136.56 5422806.00\n'), 195136);
});

test('parseNetDev skips virtual interfaces; netRates', () => {
    const head = 'Inter-|   Receive |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes\n';
    const row = (n, rx, tx) => `${n}: ${rx} 0 0 0 0 0 0 0 ${tx} 0 0 0 0 0 0 0\n`;
    const a = parseNetDev(head + row('lo', 9, 9) + row('wlp18s0', 1000, 500) + row('docker0', 5, 5) +
        row('br-ba748a51c46e', 5, 5) + row('veth2bb3762', 5, 5) + row('wg0', 0, 0));
    eq([...a.keys()], ['wlp18s0', 'wg0']);
    const b = parseNetDev(head + row('wlp18s0', 3000, 600) + row('wg0', 100, 0) + row('tun0', 1, 1));
    eq(netRates(a, b, 2), [{name: 'wlp18s0', rx: 1000, tx: 50}, {name: 'wg0', rx: 50, tx: 0}]);
    eq(netRates(b, a, 1).find(r => r.name === 'wlp18s0'), {name: 'wlp18s0', rx: 0, tx: 0});
});

test('parseMounts keeps real filesystems once each', () => {
    const m = parseMounts([
        '/dev/nvme0n1p4 / ext4 rw,relatime 0 0',
        'proc /proc proc rw 0 0',
        '/dev/nvme0n1p1 /boot/efi vfat rw 0 0',
        '/dev/sda1 /media/me/My\\040Disk exfat rw 0 0',
        '/dev/sdb1 /data btrfs rw,subvol=/@data 0 0',
        '/dev/sdb1 /home btrfs rw,subvol=/@home 0 0',
        '/dev/loop3 /snap/core22/1 squashfs ro 0 0',
        'overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0',
        'tmpfs /run tmpfs rw 0 0',
    ].join('\n'));
    eq(m.map(x => x.mount), ['/', '/boot/efi', '/media/me/My Disk', '/data']);
});

test('live USB shows the read-only image, physical size and no duplicate boot partition', () => {
    const mounts = parseMounts('/dev/nvme0n1p1 / ext4 rw 0 0\n/dev/sda1 /media/me/Live iso9660 ro,nosuid 0 0');
    const drive = {type: 'disk', path: '/dev/sda', tran: 'usb', size: 8009023488,
        children: [{path: '/dev/sda1', label: 'Live', fstype: 'iso9660', mountpoint: '/media/me/Live'},
            {path: '/dev/sda2', label: 'EFI', fstype: 'vfat'}]};
    const disks = diskInventory(mounts, [drive]);
    eq(disks.map(d => d.device), ['/dev/sda1', '/dev/nvme0n1p1']);
    eq([disks[0].kind, disks[0].name, disks[0].readOnly, disks[0].capacity], ['USB', 'Live', true, drive.size]);
    eq(diskInventory(mounts, []), mounts);
});

test('unmounted media is visible without inventing usage or listing empty readers and internal disks', () => {
    const drive = {type: 'disk', path: '/dev/sdb', tran: 'usb', size: 4096, model: 'Backup'};
    const disks = diskInventory([], [drive, {...drive, path: '/dev/sdc', size: 0},
        {...drive, tran: 'nvme'}, {...drive, type: 'loop', rm: true}]);
    eq(disks.length, 1);
    eq([disks[0].name, disks[0].mount, disks[0].capacity, 'pct' in disks[0]], ['Backup', null, 4096, false]);
    eq(diskInventory([], []), []);
});

test('media mount paths support other block filesystems and device aliases', () => {
    const mounts = parseMounts('/dev/mapper/key /run/media/me/data bcachefs rw 0 0\n/dev/sdc /media/me/Disc udf ro 0 0');
    const devices = diskInventory(mounts, [{path: '/dev/sdb', type: 'disk', rm: true, size: 2048,
        children: [{path: '/dev/dm-3', mountpoint: '/run/media/me/data', label: 'Unlocked'}]}]);
    eq(devices.map(d => [d.mount, d.readOnly]), [['/run/media/me/data', false], ['/media/me/Disc', true]]);
    eq(devices[0].name, 'Unlocked');
});

test('parseTop reads the second iteration', () => {
    const block = (cpu1, cpu2) => `top - 15:00:00 up 2 days\nTasks: 3 total\n\n` +
        `    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND\n` +
        `3586289 nasif     20   0   11.2g 754844  19344 S ${cpu1}   2.4 220:10.58 python train.py\n` +
        `   1234 root      20   0 1108424   1.8g  26620 R ${cpu2}   3.0   1:04.60 Xwayland\n`;
    const p = parseTop(block('5.0', '1.0') + '\n' + block('959.3', '98.1'));
    eq(p.map(x => [x.pid, x.user, x.cpu, x.command]),
        [[3586289, 'nasif', 959.3, 'python train.py'], [1234, 'root', 98.1, 'Xwayland']]);
    eq(p[0].rss, 754844 * 1024);
    eq(parseTopMem('1.8g'), Math.round(1.8 * 1024 ** 3));
    eq(parseTopMem('512m'), 512 * 1024 ** 2);
    eq(parseTopMem('?'), 0);
});

test('parseNvidiaSmi handles commas in names and N/A', () => {
    eq(parseNvidiaSmi('NVIDIA GeForce RTX 5070 Laptop GPU, 0, 110, 8151, 57, 8.07\nWeird, Name GPU, 50, 1, 2, [N/A], [N/A]\n'), [
        {name: 'NVIDIA GeForce RTX 5070 Laptop GPU', util: 0, memUsed: 110 * 1024 * 1024,
            memTotal: 8151 * 1024 * 1024, temp: 57, power: 8.07},
        {name: 'Weird, Name GPU', util: 50, memUsed: 1024 * 1024, memTotal: 2 * 1024 * 1024, temp: null, power: null},
    ]);
});

test('pickCpuTemp prefers the package sensor', () => {
    eq(pickCpuTemp([{source: 'INT3400 Thermal', label: '', celsius: 20}, {source: 'SEN2', label: '', celsius: 86},
        {source: 'TCPU', label: '', celsius: 85}, {source: 'x86_pkg_temp', label: '', celsius: 86}]), 86);
    eq(pickCpuTemp([{source: 'k10temp', label: 'Tctl', celsius: 61.5}, {source: 'nvme', label: 'Composite', celsius: 40}]), 61.5);
    eq(pickCpuTemp([{source: 'TCPU', label: '', celsius: 70}, {source: 'acpitz', label: '', celsius: 30}]), 70);
    eq(pickCpuTemp([{source: 'nvme', label: 'Composite', celsius: 40}]), null);
    eq(pickCpuTemp([]), null);
});

test('session-critical processes are never offered for kill', () => {
    eq(['gnome-shell', 'gnome-session-b', 'Xwayland', 'pipewire-pulse', 'gsd-power', 'systemd'].map(isSessionCritical),
        [true, true, true, true, true, true]);
    eq(['python', 'node', 'nginx', 'gjs', 'code'].map(isSessionCritical), [false, false, false, false, false]);
});

test('describeCmdline names what an interpreter runs', () => {
    eq(describeCmdline(['/usr/bin/python3', '-u', '/srv/app/worker.py', '--n', '4']), 'python3 worker.py');
    eq(describeCmdline(['python', '-m', 'uvicorn', 'main:app']), 'python uvicorn');
    eq(describeCmdline(['/home/me/.local/bin/node', '/x/node_modules/.bin/vite']), 'node vite');
    eq(describeCmdline(['java', '-Xmx2g', '-jar', '/opt/app.jar']), 'java app.jar');
    eq(describeCmdline(['bash', '-c', 'sleep 1']), 'bash -c');
    eq(describeCmdline(['/usr/lib/firefox/firefox', '-contentproc']), 'firefox');
    eq(describeCmdline([]), null);
});

test('signalBlocker: every reason a process must not be signalled', () => {
    const me = self();
    const ok = {pid: 4242, uid: me.uid, comm: 'python', argv: ['python'], state: 'S'};
    eq(signalBlocker(ok), null);
    eq(signalBlocker(ok, {expectComm: 'python'}), null);
    eq(signalBlocker(null), 'The process has already exited');
    eq(signalBlocker({...ok, state: 'Z'}), 'The process has already exited');
    eq(signalBlocker({...ok, pid: 1}), 'PID 1 is protected');
    eq(signalBlocker({...ok, pid: me.pid}), `PID ${me.pid} is protected`);
    eq(signalBlocker({...ok, uid: me.uid + 1}), 'PID 4242 belongs to another user');
    eq(signalBlocker({...ok, comm: 'gnome-shell'}), 'gnome-shell is part of the desktop session');
    eq(signalBlocker({...ok, comm: 'bash'}, {expectComm: 'ssh'}), 'PID 4242 is now bash, not ssh');
    eq([isGone(null), isGone({...ok, state: 'Z'}), isGone(ok)], [true, true, false]);
});

test('formatBytes / formatRate', () => {
    eq([formatBytes(512), formatBytes(1536), formatBytes(8151 * 1024 * 1024), formatBytes(NaN)],
        ['512 B', '1.5 KiB', '8.0 GiB', '—']);
    eq([formatRate(0), formatRate(1250), formatRate(12.5e6)], ['0 bit/s', '10.0 kbit/s', '100 Mbit/s']);
});

// ── async: escalate() ladder (no real processes involved) ──────────────────
const loop = new GLib.MainLoop(null, false);
async function asyncTests() {
    const scope = new Scope();
    {
        const docker = new DockerSource(scope);
        const writes = [];
        docker._command = async args => {
            if (args[0] === 'context')
                return 'other';
            writes.push(args);
            return '';
        };
        docker.fetchDetails = async () => [{id: 'sha256:' + '2'.repeat(64), ref: 'demo:latest'}];
        const moved = await docker.remove('image', {id: 'sha256:' + '1'.repeat(64), ref: 'demo:latest'}, 'other');
        const running = await docker.remove('container', {id: '0123456789ab', state: 'running'}, 'other');
        const stale = await Promise.allSettled([docker.prune('original'),
            docker.remove('volume', {name: 'demo_data'}, 'original')]);
        test('Docker refuses moved tags, live containers and destructive actions after a context switch', () => {
            eq([moved.ok, running.ok], [false, false]);
            eq(stale.map(result => result.reason?.message.includes('context changed')), [true, true]);
            eq(writes, []);
        });
    }
    const sent = [];
    // Target dies after the second signal.
    let life = 2;
    let r = await escalate({signals: ['HUP', 'TERM', 'KILL'], scope, what: 'x',
        send: async sig => { sent.push(sig); life--; return {ok: true, status: 0, stderr: ''}; },
        alive: async () => life > 0});
    test('escalate stops as soon as the target is gone', () => {
        eq(sent, ['HUP', 'TERM']);
        eq(r, {ok: true, message: 'Stopped x'});
    });
    // Already gone: pkill-style status 1 counts as success.
    r = await escalate({signals: ['TERM'], scope, what: 'y',
        send: async () => ({ok: false, status: 1, stderr: ''}), alive: async () => false});
    test('escalate treats "nothing matched" as already gone', () => eq(r.ok, true));
    // A blocker mid-ladder (status 2) stops with its reason.
    r = await escalate({signals: ['TERM', 'KILL'], scope, what: 'z',
        send: async () => ({ok: false, status: 2, stderr: 'PID 9 is now bash, not ssh'}), alive: async () => true});
    test('escalate stops on a mid-ladder block and reports why', () =>
        eq(r, {ok: false, message: 'PID 9 is now bash, not ssh'}));

    // ── Hub: render discipline, coalescing, details gating ─────────────────
    const fakeSettings = (over = {}) => {
        const handlers = new Map();
        let next = 1;
        return {
            connect: (sig, fn) => { handlers.set(next, {sig, fn}); return next++; },
            disconnect: id => handlers.delete(id),
            get_boolean: k => over[k] ?? (k.startsWith('enable-') ? k === 'enable-ports' : true),
            get_int: () => 3600,
            get_string: () => '',
            fire: sig => [...handlers.values()].filter(h => h.sig === sig).forEach(h => h.fn()),
            set: (k, v) => { over[k] = v; },
        };
    };
    const deferred = () => { let resolve; const p = new Promise(r => { resolve = r; }); return {p, resolve}; };
    const makeSources = ports => Object.fromEntries(SOURCE_IDS.map(id => [id,
        id === 'ports' ? ports : {fetch: async () => null, count: () => 0}]));
    const tick = () => new Promise(r => {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            r();
            return GLib.SOURCE_REMOVE;
        });
    });

    {
        const cache = new RowDetails();
        const gate = deferred();
        let calls = 0;
        const seen = [];
        const load = () => { calls++; return gate.p; };
        cache.request('one', 1, load, () => seen.push('old widget'));
        cache.beginRender();
        cache.request('one', 1, load, result => seen.push(result.value));
        cache.endRender();
        gate.resolve('fresh');
        await tick();
        cache.request('one', 1, load, result => seen.push(result.value));
        test('redraws reuse the same row lookup and update only the current widget', () => {
            eq(calls, 1);
            eq(seen, ['fresh', 'fresh']);
        });
        let token;
        const slow = deferred();
        cache.request('one', 2, cancel => { token = cancel; return slow.p; }, r => seen.push(r.value));
        cache.beginRender();
        cache.endRender();
        slow.resolve('stale');
        await tick();
        test('hidden rows cancel work and discard late results', () => {
            eq(token.is_cancelled(), true);
            eq(seen.includes('stale'), false);
        });
    }

    {
        const cache = new RowDetails();
        const gate = deferred();
        const started = [];
        for (const id of ['a', 'b', 'c', 'd']) {
            cache.request(id, 1, () => {
                started.push(id);
                return gate.p;
            }, () => {});
        }
        test('restoring expanded cards limits simultaneous lookups', () => eq(started, ['a', 'b']));
        cache.drop('c');
        gate.resolve('done');
        await tick();
        test('queued lookups skip rows that were closed while waiting', () => eq(started, ['a', 'b', 'd']));
        cache.clear();
    }

    {
        const hubScope = new Scope();
        const calls = {fetch: 0, details: 0};
        let gate = deferred();
        const ports = {
            displayKeys: ['port-range-min'],
            detailsGapMs: 0,
            fetch: async () => { calls.fetch++; await gate.p; return ['p']; },
            fetchDetails: async () => { calls.details++; return {n: calls.details}; },
            count: d => d.length,
        };
        const settings = fakeSettings();
        const hub = new Hub(settings, hubScope, makeSources(ports));
        const events = [];
        hub.connect('changed', id => id === 'ports' && events.push('changed'));
        hub.connect('loading', id => id === 'ports' && events.push('loading'));
        hub.start();                       // enable → forced refresh starts (gated)
        hub.refresh('ports', {force: true}); // during flight: must coalesce, not spawn
        hub.refresh('ports');                // plain duplicate: ignored
        test('Hub never runs two fetches of a source at once', () => eq(calls.fetch, 1));
        events.length = 0;
        gate.resolve(); gate = deferred();
        await tick(); await tick();
        test('Hub emits exactly one changed per completed fetch (follow-up still in flight)', () => {
            eq(events.filter(e => e === 'changed').length, 1);
            eq(events.includes('loading'), true);
        });
        test('Hub runs the queued forced refresh once after the first finishes', () => eq(calls.fetch, 2));
        test('Hub does not fetch details for a source that is not visible', () => eq(calls.details, 0));
        hub.refreshVisibleDetails('ports');
        await tick();
        test('storage events skip hidden views', () => eq(calls.details, 0));
        hub.setVisible('ports');
        await tick();
        test('Hub fetches details as soon as a source becomes visible', () => {
            eq(calls.details, 1);
            eq(hub.state.ports.details, {n: 1});
        });
        events.length = 0;
        settings.fire('changed::port-range-min');
        test('Hub re-renders on a source\'s displayKeys without fetching', () => {
            eq(events, ['changed']);
            eq(calls.fetch, 2);
        });
        // Disable while a fetch is in flight: its late result must be dropped.
        settings.set('enable-ports', false);
        settings.fire('changed::enable-ports');
        gate.resolve();
        await tick(); await tick();
        test('Hub drops in-flight results and details when a source is disabled', () => {
            eq(hub.state.ports.data, null);
            eq(hub.state.ports.details, null);
            eq(hub.display('ports'), null);
        });
        hub.destroy();
        hubScope.dispose();
    }

    {
        const sc = new Scope();
        const gate = deferred();
        const sources = makeSources({fetch: async () => []});
        const requested = [];
        sources.docker = {fetch: async () => [], count: () => 0, detailsRequireSelection: true,
            fetchDetails: async kind => {
                requested.push(kind);
                return kind === 'images' ? gate.p : [kind];
            }};
        const hub = new Hub(fakeSettings({'enable-docker': true}), sc, sources);
        hub.start();
        await tick();
        hub.setVisible('docker');
        test('opening Docker does not request bulk container stats', () => eq(requested, []));
        hub.selectDetails('docker', 'images');
        hub.selectDetails('docker', 'volumes');
        await tick();
        gate.resolve(['old image']);
        await tick();
        test('slow Docker image results cannot overwrite volumes or alter running count', () => {
            eq(hub.state.docker.details, ['volumes']);
            eq(hub.display('docker').value, 0);
        });
        hub.destroy();
        sc.dispose();
    }

    {
        const sc = new Scope();
        const settings = fakeSettings({'enable-apt': true, 'enable-ports': false, 'apt-auto-refresh': false});
        const sources = makeSources({fetch: async () => []});
        let fetches = 0;
        sources.apt = new AptSource(sc, settings);
        sources.apt.fetch = async () => [++fetches];
        const hub = new Hub(settings, sc, sources);
        hub.start();
        test('manual APT starts without a timer or background query', () => eq([sc._sources.size, fetches], [0, 0]));
        hub.setVisible('apt');
        await tick();
        hub.setVisible(null);
        hub.setVisible('apt');
        await tick();
        test('manual APT reuses the loaded package list', () => eq(fetches, 1));
        await hub.refresh('apt', {force: true});
        test('manual refresh reloads packages with polling off', () => eq(hub.state.apt.data, [2]));
        settings.set('apt-auto-refresh', true);
        settings.fire('changed::apt-auto-refresh');
        settings.fire('changed::refresh-interval-apt');
        test('enabling or rescheduling APT uses exactly one timer', () => eq(sc._sources.size, 1));
        hub.setVisible(null);
        await hub.refresh('apt');
        test('hidden APT skips polling', () => eq(fetches, 2));
        hub.setVisible('apt');
        await tick();
        settings.set('apt-auto-refresh', false);
        settings.fire('changed::apt-auto-refresh');
        settings.fire('changed::refresh-interval-apt');
        test('turning APT polling off clears its timer and keeps data', () =>
            eq([sc._sources.size, hub.state.apt.data], [0, [3]]));
        hub.destroy();
        sc.dispose();
    }

    {
        const sc = new Scope();
        const settings = fakeSettings({'enable-docker': true});
        const sources = makeSources({fetch: async () => []});
        let installed = false;
        let polls = 0;
        sources.docker = {fetch: async () => [++polls], count: data => data.length};
        const hub = new Hub(settings, sc, sources, id => id === 'docker' && !installed);
        hub.start();
        test('missing tools disable polling without changing preferences', () => {
            eq([hub.state.docker.enabled, polls, settings.get_boolean('enable-docker')], [false, 0, true]);
        });
        installed = true;
        hub.syncAvailability();
        hub.syncAvailability();
        await tick();
        test('newly installed tools activate once and expose the panel count', () => {
            eq([hub.state.docker.enabled, polls, hub.display('docker').text], [true, 1, '1']);
        });
        installed = false;
        hub.syncAvailability();
        test('removing a tool clears its state and panel count', () => {
            eq([hub.state.docker.enabled, hub.state.docker.data, hub.display('docker')], [false, null, null]);
        });
        settings.set('enable-docker', false);
        installed = true;
        hub.syncAvailability();
        test('reinstalling a tool honors a disabled module', () => eq([hub.state.docker.enabled, polls], [false, 1]));
        hub.destroy();
        sc.dispose();
    }

    // ── hub.display(): one model for counts and gauges ─────────────────────
    {
        const sc = new Scope();
        const str = v => ({get_string: () => v});
        const sys = new SystemSource(sc);
        const data = {cpu: {total: 72.4}, memPct: 41.6, cpuTemp: 91};
        test('System gauge: cpu / memory / temp with matching unit and level', () => {
            eq(sys.gauge(data, str('cpu')), {value: 72, unit: '%', level: 'warn'});
            eq(sys.gauge(data, str('memory')), {value: 42, unit: '%', level: 'ok'});
            eq(sys.gauge(data, str('temp')), {value: 91, unit: '°', level: 'critical'});
            eq(sys.gauge({...data, cpuTemp: null}, str('temp')), {value: 72, unit: '%', level: 'warn'});
        });
        const settings = fakeSettings({'enable-ports': true, 'enable-system': true});
        const sources = makeSources({fetch: async () => [1, 2, 3], count: d => d.length});
        sources.system = {fetch: async () => data, gauge: (d, st) => sys.gauge(d, st)};
        const hub = new Hub({...settings, get_string: () => 'temp'}, sc, sources);
        hub.start();
        await tick(); await tick();
        test('hub.display: counts and gauges share one shape', () => {
            eq(hub.display('ports'), {value: 3, text: '3', level: null, quiet: false});
            eq(hub.display('system'), {value: 91, text: '91°', level: 'critical', quiet: false});
            eq(hub.display('docker'), null); // disabled
        });
        hub.destroy();
        sc.dispose();
    }
    scope.dispose();
}
asyncTests().catch(e => failures.push(`✗ async tests crashed: ${e.stack}`)).finally(() => loop.quit());
loop.run();

// ── report ────────────────────────────────────────────────────────────────
for (const f of failures)
    print(f);
print(`\n${passed} passed, ${failures.length} failed`);
System.exit(failures.length ? 1 : 0);
