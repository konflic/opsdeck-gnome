// SPDX-License-Identifier: MIT
//
// Test-only: replaces every OpsDeck source's fetch with made-up but realistic
// data, so screenshots show the real UI without anything from this machine.
// Used by scripts/screenshots.sh inside a sandboxed headless shell.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const TARGET = GLib.getenv('OPSDECK_UUID');
const OUT = GLib.getenv('OPSDECK_SHOTS');
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

/** Smooth-ish made-up history so sparklines look like a real minute. */
const wave = (n, base, amp, period, noise = 0) => Array.from({length: n}, (_, i) =>
    Math.max(0, base + amp * Math.sin(i / period) + noise * Math.sin(i * 2.7) * Math.cos(i * 0.9)));

const FAKE = {
    clipboard: () => ({paused: false, masked: false, items: [
        {id: 1, pinned: true, text: 'docker compose up -d', time: Date.now() - 1800000},
        {id: 2, pinned: false, text: 'http://localhost:5173', time: Date.now() - 12000},
        {id: 3, pinned: false, files: true, text: '/home/alex/project.zip\n/home/alex/notes.md', time: Date.now() - 60000},
        {id: 4, pinned: false, hidden: true, time: Date.now() - 180000},
        {id: 6, pinned: false, text: 'ssh deploy@bastion', time: Date.now() - 230000},
        {id: 5, pinned: false, text: "SELECT count(*) FROM orders WHERE status = 'paid';", time: Date.now() - 300000},
    ].map(item => ({hidden: false, ...item}))}),
    system: () => ({
        hostname: 'devbox',
        kernel: '6.12.8-generic',
        uptime: 3 * 86400 + 5 * 3600,
        load: [2.14, 1.87, 1.62],
        cpu: {total: 23, cores: [38, 12, 64, 8, 21, 45, 6, 17, 29, 11, 73, 9, 15, 33, 4, 19]},
        cpuTemp: 58,
        mem: {total: 32 * GiB, used: 13.6 * GiB, available: 18.4 * GiB, swapTotal: 8 * GiB, swapUsed: 0.4 * GiB},
        memPct: 42.5,
        net: [{name: 'wlan0', rx: 2.4e6, tx: 310e3}, {name: 'eth0', rx: 0, tx: 0}],
        history: {
            cpu: wave(60, 24, 9, 6, 5),
            mem: wave(60, 42, 1, 20),
            rx: wave(60, 1.6e6, 1.1e6, 4, 4e5),
            tx: wave(60, 3e5, 1.5e5, 5, 6e4),
        },
    }),
    systemDetails: () => ({
        disks: [
            {device: '/dev/sdb1', mount: '/media/alex/Live', fstype: 'iso9660', readOnly: true,
                kind: 'USB', name: 'Rescue', size: 2.1 * GiB, capacity: 7.5 * GiB},
            {device: '/dev/nvme0n1p2', mount: '/', fstype: 'ext4', used: 212 * GiB, free: 251 * GiB, size: 476 * GiB, pct: 45.8},
            {device: '/dev/sda1', mount: '/data', fstype: 'ext4', used: 712 * GiB, free: 220 * GiB, size: 932 * GiB, pct: 76.4},
        ],
        gpus: [{vendor: 'nvidia', name: 'NVIDIA GeForce RTX 4070', util: 18, memUsed: 2.1 * GiB, memTotal: 8 * GiB, temp: 52, power: 21.4}],
    }),

    cpu: () => [
        {pid: 48211, user: 'alex', cpu: 96, rss: 1.2 * GiB, command: 'node', own: true},
        {pid: 51877, user: 'alex', cpu: 71, rss: 840 * MiB, command: 'cargo', own: true},
        {pid: 30442, user: 'alex', cpu: 34, rss: 2.3 * GiB, command: 'python3', own: true},
        {pid: 2210, user: 'alex', cpu: 12, rss: 610 * MiB, command: 'code', own: true},
        {pid: 48212, user: 'alex', cpu: 8, rss: 163 * MiB, command: 'esbuild', own: true, parent: 48211},
        {pid: 1874, user: 'postgres', cpu: 6, rss: 180 * MiB, command: 'postgres', own: false},
    ].map(p => ({...p, key: String(p.pid), state: 'R', threads: 8, parent: p.parent ?? (p.pid > 30000 ? 2210 : 1), uid: 1000,
        seconds: 900, time: '00:02:46', started: 'Mon Dec 21 09:00:00 2026'})),

    ports: () => [
        {proto: 'tcp', port: 22, hosts: ['0.0.0.0', '::'], localOnly: false, processes: []},
        {proto: 'tcp', port: 3000, hosts: ['127.0.0.1'], localOnly: true, processes: [{name: 'node', pid: 48390, own: true}]},
        {proto: 'tcp', port: 5173, hosts: ['127.0.0.1', '::1'], localOnly: true, processes: [{name: 'node', pid: 48211, own: true}]},
        {proto: 'tcp', port: 5432, hosts: ['127.0.0.1'], localOnly: true, processes: []},
        {proto: 'tcp', port: 6379, hosts: ['127.0.0.1'], localOnly: true, processes: []},
        {proto: 'tcp', port: 8080, hosts: ['0.0.0.0'], localOnly: false, processes: []},
        {proto: 'tcp', port: 8888, hosts: ['127.0.0.1'], localOnly: true, processes: [{name: 'python3', pid: 30455, own: true}]},
        {proto: 'tcp', port: 15432, hosts: ['127.0.0.1'], localOnly: true, processes: [{name: 'ssh', pid: 61207, own: true}]},
    ],

    ssh: () => ({
        incoming: [{direction: 'in', user: 'alex', tty: 'pts/3', from: '192.0.2.24', since: '2026-10-22 09:12', own: true}],
        outgoing: [
            {direction: 'out', pid: 61207, host: '198.51.100.10', port: 22, target: 'deploy@bastion', own: true,
                forwards: [{type: 'L', listen: '15432', to: 'db.internal:5432'}, {type: 'D', listen: '1080', to: null}]},
            {direction: 'out', pid: 61530, host: '198.51.100.31', port: 22, target: 'alex@build-01', own: true, forwards: []},
        ],
    }),

    docker: () => {
        const c = (id, name, image, state, status, ports, published, project = 'shop') =>
            ({id, name, image, state, status, running: state === 'running', project, ports, published});
        return [
            c('3f9a1c0d2b7e', 'shop-api-1', 'shop/api:dev', 'running', 'Up 3 hours', ['3001→3000/tcp'],
                [{hostPort: 3001, proto: 'tcp', containerPort: '3000'}]),
            c('8c41e2f05a93', 'shop-cache-1', 'redis:7', 'running', 'Up 3 hours', ['6379→6379/tcp'],
                [{hostPort: 6379, proto: 'tcp', containerPort: '6379'}]),
            c('a07d93b1c6f4', 'shop-db-1', 'postgres:17', 'running', 'Up 3 hours (healthy)', ['5432→5432/tcp'],
                [{hostPort: 5432, proto: 'tcp', containerPort: '5432'}]),
            c('d2e58f7a0c11', 'shop-web-1', 'nginx:1.27', 'running', 'Up 3 hours', ['8080→80/tcp'],
                [{hostPort: 8080, proto: 'tcp', containerPort: '80'}]),
            c('5b6c7d8e9f01', 'mailpit', 'axllent/mailpit', 'exited', 'Exited (0) 2 days ago', [], [], null),
        ];
    },
    apt: () => [
        {key: 'curl', version: '8.5.0', section: 'web', size: 504100, dependencies: ['libcurl4', 'libc6']},
        {key: 'git', version: '2.43.0', section: 'vcs', size: 23045000, dependencies: ['libcurl4', 'libc6']},
        {key: 'libc6', version: '2.39', section: 'libs', size: 13500000, dependencies: [], auto: true},
        {key: 'libcurl4', version: '8.5.0', section: 'libs', size: 821310, dependencies: ['libc6'], auto: true},
    ].map(p => ({...p, arch: 'amd64', parent: p.auto ? 'curl' : null})),
    flatpak: () => [
        {key: 'demo', name: 'Drawing Studio', id: 'org.example.Drawing', installation: 'user', arch: 'x86_64',
            branch: 'stable', version: '4.2', size: '61.2 MB', origin: 'flathub', runtime: 'org.gnome.Platform/x86_64/48'},
        {key: 'editor', name: 'Editor', id: 'org.example.Editor', installation: 'system', size: '32.8 MB'},
    ],
    dockerDetails: kind => {
        if (kind === 'images')
            return ['shop/api:dev', 'redis:7', 'postgres:17', 'nginx:1.27'].map((ref, i) => ({
                name: ref, ref, id: 'sha256:' + (i + '4ac987ee8cc167a').repeat(4), shortId: i + '4ac987ee8cc',
                created: '2026-12-20 15:06:04 +0000 UTC', size: ['183 MB', '40 MB', '411 MB', '86 MB'][i],
            }));
        if (kind === 'volumes')
            return ['shop_db', 'shop_cache', 'worker_logs'].map(name => ({
                name, project: name.split('_')[0], scope: 'local', driver: 'local',
            }));
        return null;
    },
};

function screenshot(name) {
    const stream = Gio.File.new_for_path(`${OUT}/${name}.png`)
        .replace(null, false, Gio.FileCreateFlags.NONE, null);
    return new Promise((resolve, reject) => {
        new Shell.Screenshot().screenshot(false, stream, (shooter, res) => {
            try {
                shooter.screenshot_finish(res);
                stream.close(null);
                resolve();
            } catch (e) {
                reject(e);
            }
        });
    });
}

export default class ScreenshotDriver extends Extension {
    enable() {
        this._run().then(
            () => console.log('SHOTS DONE'),
            e => console.log(`SHOTS FAIL ${e?.stack ?? e}`));
    }

    async _run() {
        await sleep(3000);
        const indicator = Main.panel.statusArea[TARGET];
        const hub = indicator._hub;
        indicator._settings.set_value('popup-size', new GLib.Variant('(ii)', [896, 782]));
        indicator._settings.set_boolean('enable-clipboard', true);
        indicator._settings.set_boolean('show-clipboard-counter', true);
        for (const id of ['system', 'cpu', 'ports', 'ssh', 'docker', 'apt', 'flatpak', 'clipboard']) {
            hub.sources[id].fetch = async () => FAKE[id]();
            if (FAKE[`${id}Details`])
                hub.sources[id].fetchDetails = async kind => FAKE[`${id}Details`](kind);
        }
        hub.refreshAll({force: true});
        await sleep(1500);

        indicator.launcher.open();
        const marker = GLib.build_filenamev([GLib.get_home_dir(), 'ready']);
        while (true) {
            while (!GLib.file_test(marker, GLib.FileTest.EXISTS))
                await sleep(100);
            const id = new TextDecoder().decode(GLib.file_get_contents(marker)[1]);
            const stream = id === 'stream';
            const rect = (stream ? global.display.focus_window : indicator.launcher.window).get_frame_rect();
            const file = stream ? 'stream-frame' : 'frame';
            GLib.file_set_contents(`${OUT}/${file}`, [rect.x, rect.y, rect.width, rect.height].join(','));
            await screenshot(id);
            GLib.unlink(marker);
            if (id === 'clipboard')
                break;
        }
        const [x, y] = indicator.get_transformed_position();
        const [width, height] = indicator.get_transformed_size();
        GLib.file_set_contents(`${OUT}/indicator`, [x, y, width, height].map(Math.round).join(','));
        await screenshot('panel');
    }

    disable() {}
}
