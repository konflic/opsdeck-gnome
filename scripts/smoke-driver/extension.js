// SPDX-License-Identifier: MIT
//
// Test-only driver used by scripts/smoke-test.sh inside a sandboxed headless
// shell: opens OpsDeck, visits every tab, screenshots, and cycles
// disable/enable. Progress is logged with a "SMOKE" prefix.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const TARGET = GLib.getenv('OPSDECK_UUID');
const SHOTS = GLib.getenv('OPSDECK_SHOTS');

const sleep = ms => new Promise(r => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        r();
        return GLib.SOURCE_REMOVE;
    });
});

function screenshot(name) {
    if (!SHOTS)
        return Promise.resolve();
    GLib.mkdir_with_parents(SHOTS, 0o755);
    const stream = Gio.File.new_for_path(`${SHOTS}/${name}.png`)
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

// Disabling OpsDeck makes the shell re-enable extensions loaded after it,
// including this one; run the scenario only once per shell.
let started = false;

export default class SmokeDriver extends Extension {
    enable() {
        if (started)
            return;
        started = true;
        this._run().then(
            () => console.log('SMOKE DONE'),
            e => console.log(`SMOKE FAIL ${e.message} ${e?.stack ?? e}`));
    }

    async _run() {
        await sleep(4000);
        const indicator = () => Main.panel.statusArea[TARGET];
        if (!indicator())
            throw new Error('OpsDeck indicator not in panel');
        console.log('SMOKE indicator present');
        const settings = indicator()._settings;
        const padding = () => indicator().get_theme_node().get_length('-natural-hpadding');
        const original = padding();
        settings.set_int('status-padding', 3);
        settings.set_boolean('custom-status-spacing', true);
        await sleep(250);
        const other = Main.panel.statusArea.quickSettings.get_theme_node().get_length('-natural-hpadding');
        // Dash to Panel moves Quick Settings outside the status area.
        if (Main.panel._rightBox.contains(Main.panel.statusArea.quickSettings) && other !== 3)
            throw new Error(`Other status button padding unchanged (${other})`);
        if (padding() !== 3)
            throw new Error(`Expected 3px status padding, got ${padding()} (original ${original})`);
        settings.set_int('status-padding', 9);
        await sleep(250);
        if (padding() !== 9)
            throw new Error('Status padding did not update');
        settings.set_boolean('custom-status-spacing', false);
        await sleep(250);
        if (padding() !== original)
            throw new Error('Status padding did not revert');
        console.log('SMOKE status area padding 3px, 9px and theme default ok');
        await screenshot('panel');

        const {launcher, _hub: hub} = indicator();
        if (hub.state.cpu.data !== null || hub.state.flatpak.data !== null)
            throw new Error('Hidden modules were queried');
        settings.set_boolean('enable-clipboard', true);
        const clipboard = St.Clipboard.get_default();
        clipboard.set_text(St.ClipboardType.CLIPBOARD, 'isolated smoke text');
        await sleep(350);
        if (!hub.state.clipboard.data?.items.length)
            throw new Error('Clipboard capture failed');
        const pid = Number(new TextDecoder().decode(GLib.file_get_contents('/proc/sys/kernel/pid_max')[1]));
        hub.sources.ssh.fetch = async () => ({incoming: [], outgoing: [{
            direction: 'out', pid, host: '203.0.113.7', port: 22, target: 'deploy@bastion', own: true, forwards: [],
        }]});
        hub.sources.ports.fetch = async () => [{proto: 'tcp', port: 3456, hosts: ['::1'], localOnly: true, processes: []}];
        hub.sources.docker.fetch = async () => [{id: 'aaaaaaaaaaaa', name: 'demo', image: 'example',
            state: 'running', status: 'Up', ports: [], published: [], running: true}];
        hub.sources.docker.fetchDetails = async kind => {
            if (kind === 'images')
                return [{name: 'sample:latest', id: 'sha256:1234', shortId: '1234', ref: 'sample:latest', size: '20MB'}];
            if (kind === 'volumes')
                return [{name: 'demo_data', driver: 'local', scope: 'local', project: 'demo'}];
            return new Map();
        };
        hub.refreshAll({force: true});

        const seat = global.backend?.get_default_seat?.() ?? Clutter.get_default_backend().get_default_seat();
        const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const clickPanel = async (target = indicator()) => {
            const [x, y] = target.get_transformed_position();
            // Cross in the middle, clear of the panel's corner barriers.
            const monitor = Main.layoutManager.findMonitorForActor(target);
            seat.warp_pointer(Math.floor(monitor.x + monitor.width / 2), Math.floor(monitor.y + monitor.height / 2));
            await sleep(180);
            seat.warp_pointer(Math.floor(x + target.width / 2), Math.floor(y + target.height / 2));
            await sleep(200);
            const [px, py] = global.get_pointer();
            const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
            if (!target.contains(hit))
                throw new Error(`Pointer at ${px},${py} did not reach indicator at ${x},${y}`);
            for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
                pointer.notify_button(GLib.get_monotonic_time(), 1, state);
                await sleep(160);
            }
        };
        await clickPanel();
        await sleep(1800);
        const win = launcher.window;
        if (!win || win.skip_taskbar || !win.allows_move() || !win.allows_resize())
            throw new Error('Panel click did not create an ordinary application window');
        console.log('SMOKE regular GTK window opened from panel');
        await screenshot('window');
        win.minimize();
        await sleep(500);
        await clickPanel();
        await sleep(650);
        if (launcher.window !== win || win.minimized)
            throw new Error('Second panel click did not restore the same window');
        const ext = Main.extensionManager.lookup(TARGET).stateObj;
        const second = [...ext._extras.values()][0];
        if (!second)
            throw new Error('Second display has no launcher');
        if (GLib.getenv('DASH_UUID')) {
            if (!global.dashToPanel?.panels.some(panel => panel.panel.statusArea[TARGET] === second))
                throw new Error('Second Dash to Panel status area missing OpsDeck');
            console.log('SMOKE Dash to Panel secondary status area ok');
        }
        const primary = win.get_monitor();
        await clickPanel(second);
        await sleep(600);
        if (launcher.window !== win || win.get_monitor() === primary)
            throw new Error(`Window did not move to screen ${launcher._monitor} from ${primary} now ${win.get_monitor()}`);
        await clickPanel();
        await sleep(600);
        if (launcher.window !== win || win.get_monitor() !== primary)
            throw new Error('Window did not return to the original screen');
        console.log('SMOKE one window moved across both monitors');
        win.move_resize_frame(true, 180, 160, 900, 650);
        await sleep(650);
        const size = win.get_frame_rect();
        console.log(`SMOKE restored, moved and resized to ${size.width}x${size.height}`);
        win.delete(global.get_current_time());
        await sleep(850);
        if (launcher.window || launcher._process || hub._visible)
            throw new Error('Window did not close or release its active module');
        indicator().openClipboard();
        await sleep(1400);
        const reopened = launcher.window?.get_frame_rect();
        if (!reopened || reopened.width !== size.width || reopened.height !== size.height || hub._visible !== 'clipboard')
            throw new Error(`Reopen failed ${reopened?.width}x${reopened?.height} ${hub._visible}`);
        console.log('SMOKE restored saved size and clipboard shortcut');
        const complete = GLib.build_filenamev([GLib.get_home_dir(), 'gtk-passed']);
        for (let i = 0; i < 160 && !GLib.file_test(complete, GLib.FileTest.EXISTS); i++)
            await sleep(250);
        if (!GLib.file_test(complete, GLib.FileTest.EXISTS))
            throw new Error('GTK controls failed or timed out');
        await Main.extensionManager.disableExtension(TARGET);
        await sleep(900);
        if (indicator() || launcher.window)
            throw new Error('Indicator or child survived disable');
        await Main.extensionManager.enableExtension(TARGET);
        await sleep(1500);
        if (!indicator())
            throw new Error('Indicator missing after re-enable');
        console.log('SMOKE disable/enable ok');
    }

    disable() {}
}
