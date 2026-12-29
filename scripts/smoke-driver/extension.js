// SPDX-License-Identifier: MIT
//
// Test-only driver used by scripts/smoke-test.sh inside a sandboxed headless
// shell: opens OpsDeck, visits every tab, screenshots, and cycles
// disable/enable. Progress is logged with a "SMOKE" prefix.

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
        await screenshot('panel');

        indicator().menu.open();
        await sleep(2500);
        const hub = indicator()._hub;
        await this._testClipboard(indicator());

        // Use a made-up outgoing session holding three tunnels. Its
        // PID is pid_max, which the kernel never assigns, so clicking End
        // exercises the whole confirm → signal path without touching anything.
        const pidMax = Number(new TextDecoder().decode(GLib.file_get_contents('/proc/sys/kernel/pid_max')[1]));
        const fakeSsh = {error: null, updatedAt: Date.now(), data: {incoming: [], outgoing: [{
            direction: 'out', pid: pidMax, host: '203.0.113.7', port: 22, target: 'deploy@bastion', own: true,
            forwards: [
                {type: 'L', listen: '5433', to: 'db.internal:5432'},
                {type: 'L', listen: '8080', to: 'grafana:3000'},
                {type: 'D', listen: '1080', to: null},
            ]}]}};

        for (const tab of ['system', 'ports', 'ssh', 'docker']) {
            if (tab === 'ssh') {
                // re-apply right before the shot so a real poll can't replace it
                Object.assign(hub.state.ssh, fakeSsh);
                hub.emit('changed', 'ssh');
            }
            indicator()._deck.select(tab);
            // docker stats sample for a few seconds before they appear
            await sleep({docker: 9000, system: 7000}[tab] ?? 1500);
            await screenshot(tab);
            if (tab === 'ssh')
                await this._clickEndTwice(indicator, hub, fakeSsh);
            if (tab === 'system') {
                // Scroll down; the next poll's re-render must keep the position.
                const adj = indicator()._deck._scroll.vadjustment;
                adj.value = adj.upper;
                await sleep(4000);
                await screenshot('system-lower');
                if (adj.value < 50)
                    throw new Error(`scroll position lost on re-render (${adj.value})`);
                adj.value = 0;
            }
            console.log(`SMOKE tab ${tab} ok`);
        }
        indicator().menu.close();

        for (let i = 0; i < 3; i++) {
            await Main.extensionManager.disableExtension(TARGET);
            await sleep(500);
            if (indicator())
                throw new Error('indicator survived disable');
            await Main.extensionManager.enableExtension(TARGET);
            await sleep(1500);
            if (!indicator())
                throw new Error('indicator missing after re-enable');
            // The last tab the user clicked (docker) must survive re-enable.
            if (indicator()._deck._active !== 'docker')
                throw new Error(`last tab lost on re-enable: ${indicator()._deck._active}`);
            indicator().menu.open();
            await sleep(800);
            indicator().menu.close();
        }
        console.log('SMOKE enable/disable cycles ok');
        await Main.extensionManager.disableExtension(TARGET);
        await sleep(1500); // let any stray timers fire into a disabled extension
    }

    async _testClipboard(indicator) {
        const {clipboard: state} = indicator._hub.state;
        const settings = indicator._settings;
        const clipboard = St.Clipboard.get_default();
        const type = St.ClipboardType.CLIPBOARD;
        const copy = async text => {
            clipboard.set_text(type, text);
            await sleep(220);
        };
        const view = indicator._deck._views.clipboard;
        const check = (ok, message) => {
            if (!ok)
                throw new Error(message);
        };
        const click = async name => {
            const stack = [view.actor];
            while (stack.length) {
                const child = stack.shift();
                if (child instanceof St.Button && child.accessible_name === name) {
                    child.emit('clicked', 1);
                    await sleep(160);
                    return;
                }
                stack.push(...child.get_children());
            }
            throw new Error(`Missing button ${name}`);
        };
        check(!state.enabled, 'History must start disabled');
        await copy('before opt-in');
        settings.set_boolean('clipboard-shortcut-enabled', true);
        settings.set_boolean('enable-clipboard', true);
        await sleep(200);
        indicator.openClipboard();
        check(!state.data.items.length, 'Imported previous clipboard');
        await copy('a'.repeat(65537));
        check(!state.data.items.length, 'Oversized clipboard stored');
        await copy('text one');
        check(state.data.items[0]?.text === 'text one', 'Did not capture clipboard');
        await click('Pin item');
        check(state.data.items[0]?.pinned, 'Pin failed');
        await copy('second line');
        await click('Pause capture');
        await copy('private text');
        check(state.data.paused && state.data.items.length === 2, 'Paused copy captured');
        await click('Resume capture');
        check(!state.data.paused && state.data.items.length === 2, 'Imported paused text');
        view._entry.set_text('ONE');
        await click('Copy text');
        await sleep(240);
        const restored = await new Promise(resolve => clipboard.get_text(type, (_, text) => resolve(text)));
        check(restored === 'text one' && state.data.items.length === 2, 'Search or restore failed');
        indicator.openClipboard();
        await sleep(300);
        check(!view.query, 'Search retained after close');
        await click('Unpin item');
        await click('Remove from history');
        check(state.data.items.length === 1, 'Remove failed');
        await click('Clear all items including pins');
        check(state.data.items.length === 1, 'Clear skipped confirmation');
        await click('Clear all items including pins');
        check(!state.data.items.length, 'Clear failed');
        await copy('exact  \n  text  ');
        check(state.data.items[0]?.text === 'exact  \n  text  ', 'Whitespace changed');
        clipboard.set_text(type, 'pending');
        indicator._hub.sources.clipboard.clear();
        await sleep(250);
        check(!state.data.items.length, 'Late transfer repopulated cleared history');
        await copy('temporary');
        settings.set_boolean('enable-clipboard', false);
        await copy('ignored');
        settings.set_boolean('enable-clipboard', true);
        await sleep(200);
        check(!state.data.items.length, 'History survived module disable');
        console.log('SMOKE clipboard capture, pause, search, restore, pins, remove, clear and disable ok');
    }

    /** Two-click confirm on a real button; the deferred re-render must not throw. */
    async _clickEndTwice(indicator, hub, fakeSsh) {
        const findEnd = () => {
            const stack = [indicator()._deck._views.ssh.actor];
            while (stack.length) {
                const a = stack.pop();
                if (a instanceof St.Button && /^End\??$/.test(a.label ?? ''))
                    return a;
                stack.push(...a.get_children());
            }
            return null;
        };
        Object.assign(hub.state.ssh, fakeSsh);
        hub.emit('changed', 'ssh');
        await sleep(300);
        findEnd().emit('clicked', 1);
        await sleep(300);
        if (findEnd()?.label !== 'End?')
            throw new Error(`first click did not arm confirm (label: ${findEnd()?.label})`);
        console.log('SMOKE confirm armed');
        findEnd().emit('clicked', 1);
        await sleep(1500);
        if (indicator()._deck._busy.size !== 0)
            throw new Error('action left a busy state behind');
        console.log('SMOKE confirmed action ran and was refused safely');
    }

    disable() {}
}
