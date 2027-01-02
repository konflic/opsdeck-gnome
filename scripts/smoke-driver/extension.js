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
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';

import {checkDrag, checkSnap, checkTray} from './tray.js';

const TARGET = GLib.getenv('OPSDECK_UUID');
const SHOTS = GLib.getenv('OPSDECK_SHOTS');

const sleep = ms => new Promise(r => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        r();
        return GLib.SOURCE_REMOVE;
    });
});

async function waitForDashboard(launcher) {
    for (let i = 0; i < 80; i++) {
        const window = launcher.window;
        if (window?.get_compositor_private()?.mapped && global.display.focus_window === window)
            break;
        await sleep(100);
    }
    await sleep(150);
}

function dashboardTask(bar, running) {
    const matches = bar.tasks._buttons.filter(b => b.app.get_id() === 'io.github.konflic.OpsDeck.desktop');
    if (matches.length !== 1 || !matches[0].btn.mapped || matches[0].btn._marker.visible !== running)
        throw new Error(`Expected one visible OpsDeck task on display ${bar.monitor.index} (running=${running})`);
    return matches[0];
}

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

async function checkOverview(ext) {
    const seat = global.backend?.get_default_seat?.() ?? Clutter.get_default_backend().get_default_seat();
    const keys = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pressA = async modifier => {
        for (const key of [modifier, Clutter.KEY_a])
            keys.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        for (const key of [Clutter.KEY_a, modifier])
            keys.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
        await sleep(600);
    };
    const dash = Main.overview.dash;
    await pressA(Clutter.KEY_Control_L);
    if (Main.overview.visible)
        throw new Error('Ctrl+A unexpectedly opened the overview');
    await pressA(Clutter.KEY_Super_L);
    await screenshot('apps');
    if (!Main.overview.visible || !dash.showAppsButton.checked)
        throw new Error('Super+A did not open the app grid');
    const gridDash = dash.mapped;
    const search = Main.overview.searchEntry;
    search.set_text('opsdeck');
    search.grab_key_focus();
    await pressA(Clutter.KEY_Control_L);
    const selected = search.clutter_text.get_selection();
    const searchDash = dash.mapped;
    await screenshot('search');
    search.set_text('');
    Main.overview.hide();
    await sleep(600);
    Main.overview.show();
    await sleep(650);
    await screenshot('activities');
    const activitiesDash = dash.mapped;
    const panels = ext._native._bars.every(bar => bar.indicator.mapped && bar.tasks.actor.mapped);
    Main.overview.hide();
    await sleep(600);
    const styled = Main.panel.get_style()?.includes('background-color');
    if (gridDash || searchDash || activitiesDash || !panels || !styled || selected !== 'opsdeck')
        throw new Error(`Overview failed: dash in grid=${gridDash}, search=${searchDash}, activities=${activitiesDash}, panels=${panels}, styled=${styled}, Ctrl+A=${selected}`);
    console.log('SMOKE Single panel in app grid, search and Activities, Ctrl+A selection and panel styling passed');
}

async function checkLanguages(ext, profile, apply) {
    if (!GLib.get_user_config_dir().startsWith('/tmp/opsdeck-smoke.'))
        throw new Error('Expected an isolated keyboard configuration');
    const inputs = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const set = layouts => inputs.set_value('sources', new GLib.Variant('a(ss)', layouts.map(l => ['xkb', l])));
    const manager = Keyboard.getInputSourceManager();
    const keyboard = Main.panel.statusArea.keyboard;
    const secondary = () => ext._native._bars[1].language;
    set(['us', 'ru']);
    await sleep(450);
    if (!keyboard.mapped || !secondary()?.mapped || secondary().label !== manager.currentSource.shortName)
        throw new Error('Two input languages were not shown on both monitors');
    const before = manager.currentSource;
    secondary().emit('clicked', 1);
    await sleep(250);
    const menu = Main.uiGroup.get_children().find(actor => actor._delegate?.sourceActor === secondary())?._delegate;
    if (!menu?.isOpen || menu.numMenuItems !== 2)
        throw new Error('Secondary language menu missing');
    const next = Object.values(manager.inputSources).find(source => source !== before);
    menu._getMenuItems()[next.index].activate(null);
    await sleep(400);
    if (manager.currentSource !== next || secondary().label !== next.shortName || !keyboard.mapped)
        throw new Error('Input change did not reach both displays');
    apply({...profile, languagePosition: [3, 0]});
    await sleep(250);
    if (keyboard.container.visible || secondary() || manager.currentSource !== next)
        throw new Error('Hiding keyboard language changed the active input or left an indicator');
    apply({...profile, groups: [['clock'], ['apps'], ['deck', 'system'], ['tray', ...profile.groups[3]]],
        languagePosition: [0, 0]});
    await sleep(300);
    if (!Main.panel._leftBox.contains(keyboard.container) || !keyboard.mapped || !secondary().mapped)
        throw new Error('Moving language separately from hidden status icons failed');
    keyboard.menu.open();
    await sleep(300);
    if (!keyboard.menu.isOpen)
        throw new Error('GNOME keyboard menu failed after move');
    keyboard.menu.close();
    set(['us']);
    await sleep(400);
    if (keyboard.visible || secondary().visible)
        throw new Error('Language indicator did not follow single-source visibility');
    set(['us', 'ru']);
    apply(profile);
    await sleep(350);
    console.log('SMOKE English/Russian switching, separate keyboard block and single-layout visibility passed');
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
        if (GLib.getenv('PANEL_BOOT')) {
            const owner = Main.extensionManager.lookup(TARGET).stateObj;
            if (!owner._native || owner._native._bars.length !== 2)
                throw new Error('Saved panel not restored at login');
            for (const bar of owner._native._bars) {
                const {monitor} = bar;
                const [, y] = bar.actor.get_transformed_position();
                if (Math.abs(y - (monitor.y + monitor.height - 32)) > 1 || !bar.indicator.mapped)
                    throw new Error('Wrong launch position or missing indicator after sign-in');
            }
            // With Ubuntu Dock disabled, Shell may start in the overview.
            Main.overview.hide();
            await sleep(600);
            await checkTray(owner, sleep);
            await checkOverview(owner);
            dashboardTask(owner._native._bars[0], false).btn.emit('clicked', 1);
            await waitForDashboard(owner._launcher);
            const task = dashboardTask(owner._native._bars[0], true);
            const win = owner._launcher.window;
            if (!win)
                throw new Error('Dashboard window missing after sign-in');
            // Another startup window can take focus in a new session. The
            // first click must focus the app before a click can minimize it.
            if (global.display.focus_window !== win) {
                task.btn.emit('clicked', 1);
                await sleep(350);
                if (global.display.focus_window !== win)
                    throw new Error('Taskbar focus failed');
            }
            task.btn.emit('clicked', 1);
            await sleep(350);
            if (!win.minimized)
                throw new Error('Taskbar minimize failed');
            task.btn.emit('clicked', 1);
            await sleep(350);
            if (win.minimized)
                throw new Error('Taskbar restore failed');
            await checkSnap(win, sleep);
            await checkDrag(win, sleep);
            Main.panel.statusArea.quickSettings.menu.open();
            await sleep(400);
            if (!Main.panel.statusArea.quickSettings.menu.isOpen)
                throw new Error('Quick settings failed');
            Main.panel.statusArea.quickSettings.menu.close();
            await screenshot('boot');
            console.log('SMOKE saved native profile loaded during sign-in, quick settings and task switching passed');
            return;
        }
        const checkCalendar = day => {
            const panels = [Main.panel, ...(global.dashToPanel?.panels ?? []).map(entry => entry.panel)];
            for (const panel of panels) {
                const calendar = panel.statusArea.dateMenu?._calendar;
                if (!calendar && panel !== Main.panel)
                    continue;
                if (calendar?._weekStart !== day || calendar._buttons[0]._date.getDay() !== day)
                    throw new Error(`Calendar should start on weekday ${day}`);
            }
        };
        if (!settings.get_boolean('week-starts-on-monday'))
            throw new Error('Monday should be on by default');
        checkCalendar(1);
        settings.set_boolean('week-starts-on-monday', false);
        const defaultDay = Main.panel.statusArea.dateMenu._calendar._getWeekStartDay?.() ?? Shell.util_get_week_start();
        checkCalendar(defaultDay);
        settings.set_boolean('week-starts-on-monday', true);
        checkCalendar(1);
        console.log(`SMOKE calendar Monday, native day ${defaultDay}, Monday passed`);
        const padding = () => (indicator().width - indicator().get_first_child().width) / 2;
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
        const ext = Main.extensionManager.lookup(TARGET).stateObj;
        if (GLib.getenv('PANEL_ONLY')) {
            const profile = {enabled: true, height: 32, edge: 'Bottom', size: 22, padding: 3, idle: 0, active: 80,
                background: '#151219', icons: 'Full color', deck: 'Compact', marker: 'Dash', secondary: true, previews: true,
                groups: [['clock'], ['apps'], ['deck', 'tray', 'system'], ['grid', 'overview', 'desktop']]};
            const dash = Main.overview.dash;
            const checkDash = height => {
                // Preferred height also includes theme margins.
                if (dash.visible || !dash.natural_height_set || dash.natural_height !== height)
                    throw new Error(`Expected the hidden dash to reserve ${height}px`);
            };
            const parent = Main.panel.statusArea.dateMenu.container.get_parent();
            const check = () => {
                if (!ext._native || ext._native._bars.length !== 2)
                    throw new Error('Native panel failed to create both bars');
                for (const bar of ext._native._bars) {
                    const {monitor, tasks} = bar;
                    const rect = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
                    const [, y] = bar.actor.get_transformed_position();
                    if (Math.abs(y - (monitor.y + monitor.height - 32)) > 1 || rect.height !== monitor.height - 32)
                        throw new Error(`Panel position or strut incorrect ${y} ${rect.y} ${rect.height} on ${monitor.index}`);
                    const [buttonX] = bar.indicator.get_transformed_position();
                    const [clockX] = bar.boxes[0].get_transformed_position();
                    if (buttonX < monitor.x + monitor.width * 0.65 || clockX > monitor.x + monitor.width * 0.3)
                        throw new Error(`Panel groups overlap on ${monitor.index} (${clockX}, ${buttonX})`);
                    if (!bar.indicator.mapped || !tasks.actor.mapped)
                        throw new Error('Launcher or taskbar missing');
                }
                checkDash(32);
                if (!Main.panel._leftBox.contains(Main.panel.statusArea.dateMenu.container))
                    throw new Error('Missing clock');
            };
            const apply = p => settings.set_string('panel-profile', JSON.stringify(p));
            settings.set_boolean('show-panel-counters', false);
            apply(profile);
            await sleep(900);
            if (GLib.getenv('DASH_UUID')) {
                if (ext._native)
                    throw new Error('Competing panel was not blocked');
                return;
            }
            check();
            for (const bar of ext._native._bars)
                dashboardTask(bar, false);
            if (Main.panel.statusArea.activities?.container.visible || ext._native.profile.groups[3].length)
                throw new Error('Retired shortcuts left on the panel or in hidden blocks');
            Main.overview.hide();
            await sleep(600);
            await checkOverview(ext);
            if (ext._native.profile.groups.flat().includes('language'))
                await checkLanguages(ext, profile, apply);
            settings.set_string('last-tab', 'system');
            dashboardTask(ext._native._bars[1], false).btn.emit('clicked', 1);
            await waitForDashboard(launcher);
            const tasks = ext._native._bars[0].tasks;
            if (launcher.window?.get_monitor() !== ext._native._bars[1].monitor.index)
                throw new Error('Taskbar did not launch OpsDeck on the selected monitor');
            await screenshot('native');
            const app = dashboardTask(ext._native._bars[0], true);
            app.btn.emit('clicked', 3);
            await sleep(250);
            if (!tasks._popup?.isOpen)
                throw new Error('Taskbar app menu did not open');
            tasks._popup.close();
            await sleep(250);
            Main.panel.statusArea.dateMenu.menu.open();
            await sleep(450);
            if (!Main.panel.statusArea.dateMenu.menu.isOpen)
                throw new Error('Native calendar menu failed');
            await screenshot('calendar');
            Main.panel.statusArea.dateMenu.menu.close();
            apply({...profile, enabled: false});
            await sleep(400);
            if (ext._native || Main.layoutManager.panelBox.y !== Main.layoutManager.primaryMonitor.y ||
                Main.panel.statusArea.dateMenu.container.get_parent() !== parent)
                throw new Error('Panel restoration failed');
            Main.overview.show();
            await sleep(650);
            await screenshot('restored');
            if (!dash.mapped || dash.min_height_set || dash.natural_height_set)
                throw new Error('Switching off the panel did not restore the GNOME dash');
            Main.overview.hide();
            await sleep(600);
            apply({...profile, icons: 'Symbolic', edge: 'Top', height: 26, size: 18});
            await sleep(450);
            if (!ext._native || Main.layoutManager.panelBox.y !== Main.layoutManager.primaryMonitor.y)
                throw new Error('Top position failed');
            checkDash(0);
            const native = ext._native;
            const taskbar = native._bars[0].tasks;
            apply(profile);
            await sleep(500);
            check();
            if (native.updateAppearance && (native !== ext._native || taskbar !== ext._native._bars[0].tasks))
                throw new Error('An appearance change recreated the panel or taskbar');
            launcher.window.delete(global.get_current_time());
            for (let i = 0; i < 80 && launcher._process; i++)
                await sleep(100);
            if (launcher._process)
                throw new Error('Dashboard did not exit before reopening');
            settings.set_boolean('custom-status-spacing', true);
            settings.set_int('status-padding', 3);
            settings.set_string('last-tab', 'panel');
            const closed = ext._native._bars[0];
            dashboardTask(closed, false).btn.emit('clicked', 3);
            await sleep(250);
            const menu = closed.tasks._popup;
            if (!menu?.isOpen || menu.numMenuItems !== 1)
                throw new Error('Expected only the dashboard launch action when OpsDeck is closed');
            menu._getMenuItems()[0].activate(null);
            const edited = GLib.build_filenamev([GLib.get_home_dir(), 'live-panel']);
            for (let i = 0; i < 80 && !GLib.file_test(edited, GLib.FileTest.EXISTS); i++)
                await sleep(150);
            if (!GLib.file_test(edited, GLib.FileTest.EXISTS))
                throw new Error('GTK live panel changes timed out');
            await sleep(400);
            const live = ext._native?.profile;
            if (live?.groups.flat().includes('language') && !Main.panel._leftBox.contains(Main.panel.statusArea.keyboard.container))
                throw new Error('Keyboard position did not reach GNOME');
            if (live?.height !== 37 || live.padding !== 6 || live.deck !== 'Grid' || live.size !== 25 ||
                !Main.panel._rightBox.contains(Main.panel.statusArea.dateMenu.container))
                throw new Error('Editor changes did not reach Shell');
            for (const bar of ext._native._bars) {
                const [, y] = bar.actor.get_transformed_position();
                if (y !== bar.monitor.y + bar.monitor.height - 37 || bar.actor.height !== 37 ||
                    bar.indicator._mode !== 'Grid' || bar.tasks._profile.size !== 25)
                    throw new Error('Appearance changes did not reach both displays');
                const {btn} = dashboardTask(bar, true);
                const next = btn.get_next_sibling();
                if (btn.width !== 35 || (next && next.x - btn.x - btn.width !== 7))
                    throw new Error(`Unexpected taskbar width or gap: ${btn.width}, ${next?.x - btn.x - btn.width}`);
                if (btn._marker.width !== 25 || !btn._marker.get_style().includes('#2080ff'))
                    throw new Error(`Focused indicator was not applied: ${btn._marker.get_style()} (${btn._marker.width})`);
                if (bar.tasks.actor.has_style_class_name('opsdeck-hover') || bar.tasks.capacityFor(118, 1) !== 2 ||
                    bar.tasks.capacityFor(238, 2) !== 3)
                    throw new Error('Incorrect taskbar highlight or capacity');
            }
            const editedTasks = ext._native._bars[0].tasks;
            const first = editedTasks._buttons[0].btn;
            first.hover = true;
            await sleep(250);
            if (editedTasks._tip?.get_n_children() !== 1)
                throw new Error('Expected only the app name on hover');
            first.hover = false;
            if (editedTasks._tip)
                throw new Error('Taskbar tooltip did not close');
            apply({...live, focusedMarker: 'None', focusHighlight: false, hoverMode: 'Off'});
            await sleep(250);
            first.hover = true;
            if (editedTasks._hover || editedTasks._tip || first._marker.visible || first.has_style_class_name('focused'))
                throw new Error('Disabled focus or hover effects still active');
            first.hover = false;
            apply({...live, hoverMode: 'Window preview', hoverDelay: 0});
            await sleep(250);
            first.hover = true;
            await sleep(150);
            if (!(editedTasks._tip?.get_first_child() instanceof Clutter.Clone))
                throw new Error('Missing live taskbar preview');
            first.hover = false;
            apply(live);
            await sleep(250);
            launcher.window.delete(global.get_current_time());
            await sleep(700);
            checkDash(37);
            if (ext._native?.profile.height !== 37 || launcher.window)
                throw new Error('Closing the dashboard lost the live edit');
            await Main.extensionManager.disableExtension(TARGET);
            await sleep(800);
            if (Main.layoutManager.panelBox.y !== Main.layoutManager.primaryMonitor.y ||
                !dash.visible || dash.min_height_set || dash.natural_height_set)
                throw new Error('Native layout survived disable');
            await Main.extensionManager.enableExtension(TARGET);
            await sleep(800);
            checkDash(37);
            if (Main.extensionManager.lookup(TARGET).stateObj._native?.profile.height !== 37)
                throw new Error('Saved live layout missing after re-enable');
            console.log('SMOKE Native layout, live edits on two displays, taskbar, switch, restore and reload passed');
            return;
        }
        if (hub.state.cpu.data !== null || hub.state.flatpak.data !== null)
            throw new Error('Hidden modules were queried');
        settings.set_boolean('enable-clipboard', true);
        const clipboard = St.Clipboard.get_default();
        const files = 'x-special/gnome-copied-files';
        const offer = 'copy\nfile:///tmp/one%20file\nfile:///tmp/two';
        clipboard.set_content(St.ClipboardType.CLIPBOARD, files, new GLib.Bytes(new TextEncoder().encode(offer)));
        await sleep(350);
        const fileItem = hub.state.clipboard.data?.items[0];
        if (!fileItem?.files || fileItem.text !== '/tmp/one file\n/tmp/two')
            throw new Error('File capture failed');
        clipboard.set_text(St.ClipboardType.CLIPBOARD, 'temporary');
        await sleep(200);
        hub.sources.clipboard.copy(fileItem.id);
        await sleep(350);
        if (hub.state.clipboard.data.items[0].id !== fileItem.id || !clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD).includes(files))
            throw new Error('File restoration failed');
        hub.sources.clipboard.clear();
        console.log('SMOKE clipboard restored a local file group');
        clipboard.set_text(St.ClipboardType.CLIPBOARD, 'isolated smoke text');
        await sleep(350);
        if (!hub.state.clipboard.data?.items.length)
            throw new Error('Clipboard capture failed');
        const pid = Number(new TextDecoder().decode(GLib.file_get_contents('/proc/sys/kernel/pid_max')[1]));
        hub.sources.ssh.fetch = async () => ({incoming: [], outgoing: [{
            direction: 'out', pid, host: '203.0.113.7', port: 22, target: 'deploy@bastion', own: true,
            forwards: [{type: 'L', listen: '4567', to: 'example.test:80'}],
        }]});
        hub.sources.ports.fetch = async () => [{proto: 'tcp', port: 3456, hosts: ['::1'], localOnly: true, processes: []}];
        hub.sources.docker.fetch = async () => [{id: 'aaaaaaaaaaaa', name: 'demo', image: 'example',
            state: 'running', status: 'Up', ports: [], published: [], running: true},
        {id: 'bbbbbbbbbbbb', name: 'stopped', image: 'example',
            state: 'exited', status: 'Exited', ports: [], published: [], running: false}];
        hub.sources.docker.fetchDetails = async kind => {
            if (kind === 'volumes')
                await sleep(900);
            if (kind === 'images')
                return [{name: 'sample:latest', id: 'sha256:' + '1'.repeat(64), shortId: '111111111111', digest: '', ref: 'sample:latest', size: '20MB'}];
            if (kind === 'volumes')
                return [{name: 'demo_data', driver: 'local', scope: 'local', project: 'demo'}];
            throw new Error('Unrequested full Docker stats');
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
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        if (app?.get_id() !== 'io.github.konflic.OpsDeck.desktop')
            throw new Error(`Wrong window icon association: ${app?.get_id()}`);
        console.log('SMOKE regular GTK window opened from panel with OpsDeck desktop icon');
        await screenshot('window');
        win.minimize();
        await sleep(500);
        await clickPanel();
        await sleep(650);
        if (launcher.window !== win || win.minimized)
            throw new Error('Second panel click did not restore the same window');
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
        // Exercise both focus directions with the analyzer open. A new
        // Wayland window does not always receive focus without a user event.
        const sample = () => global.get_window_actors().map(actor => actor.meta_window)
            .find(w => w?.get_title()?.includes('Disk Space Analyzer'));
        for (let i = 0; i < 80 && !sample(); i++)
            await sleep(100);
        const analyzer = sample();
        if (!analyzer)
            throw new Error('No analyzer window found');
        await sleep(350);
        if (global.display.focus_window !== analyzer)
            Main.activateWindow(analyzer);
        await sleep(300);
        if (global.display.focus_window !== analyzer)
            throw new Error('Could not focus analyzer');
        await clickPanel();
        if (global.display.focus_window !== launcher.window)
            throw new Error('Panel did not focus dashboard with analyzer open');
        const sidebar = GLib.build_filenamev([GLib.get_home_dir(), 'cpu-button']);
        const [x, y] = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(sidebar)[1]));
        const frame = launcher.window.get_frame_rect();
        seat.warp_pointer(Math.round(frame.x + x), Math.round(frame.y + y));
        await sleep(200);
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
            pointer.notify_button(GLib.get_monotonic_time(), 1, state);
            await sleep(120);
        }
        const complete = GLib.build_filenamev([GLib.get_home_dir(), 'gtk-passed']);
        for (let i = 0; i < 480 && !GLib.file_test(complete, GLib.FileTest.EXISTS); i++)
            await sleep(250);
        if (!GLib.file_test(complete, GLib.FileTest.EXISTS))
            throw new Error('GTK controls failed or timed out');
        // Reopening a cached process list used to deadlock Shell during
        // the Wayland handshake, before the window could drain the pipe.
        launcher.window.delete(global.get_current_time());
        await sleep(850);
        settings.set_string('last-tab', 'cpu');
        await clickPanel();
        await sleep(1500);
        if (!launcher.window || hub._visible !== 'cpu')
            throw new Error('Failed to reopen the cached process list');
        console.log('SMOKE cached process list reopened');
        await Main.extensionManager.disableExtension(TARGET);
        await sleep(900);
        checkCalendar(defaultDay);
        if (indicator() || launcher.window)
            throw new Error('Indicator or child survived disable');
        await Main.extensionManager.enableExtension(TARGET);
        await sleep(1500);
        if (!indicator())
            throw new Error('Indicator missing after re-enable');
        checkCalendar(1);
        console.log('SMOKE disable/enable and calendar restoration ok');
    }

    disable() {}
}
