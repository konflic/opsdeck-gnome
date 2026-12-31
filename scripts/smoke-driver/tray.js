// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';

const WATCHER = 'org.kde.StatusNotifierWatcher';
const SERVICE = 'org.kde.StatusNotifierItem';
const ITEM = `<node><interface name="${SERVICE}">
    <property name="Id" type="s" access="read"/>
    <property name="Menu" type="o" access="read"/>
    <property name="Status" type="s" access="read"/>
    <property name="IconPixmap" type="a(iiay)" access="read"/>
    <property name="IconName" type="s" access="read"/>
    <property name="IconThemePath" type="s" access="read"/>
    <signal name="NewIcon"/>
    <method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
</interface></node>`;
const MENU = `<node><interface name="com.canonical.dbusmenu">
    <method name="GetLayout">
        <arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
        <arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/>
    </method>
    <method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
    <method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/>
        <arg type="v" direction="in"/><arg type="u" direction="in"/></method>
</interface></node>`;

export async function checkTray(owner, sleep) {
    if (!GLib.get_user_config_dir().startsWith('/tmp/opsdeck-smoke.'))
        throw new Error('Expected an isolated tray test session');
    const bus = Gio.DBusConnection.new_for_address_sync(Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null),
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
    let activated = false;
    let clicked = 0;
    const mock = {
        Id: 'OpsDeck test', Menu: '/MockMenu', Status: 'Active',
        IconPixmap: [[1, 1, [255, 0, 100, 150]]], IconName: '', IconThemePath: '',
        Activate() {
            activated = true;
        },
        AboutToShow() {
            return false;
        },
        GetLayout(id) {
            const props = {label: new GLib.Variant('s', id ? '_Action' : 'Submenu')};
            if (!id)
                props['children-display'] = new GLib.Variant('s', 'submenu');
            const row = new GLib.Variant('(ia{sv}av)', [id + 1, props, []]);
            return [1, [id, {}, [row]]];
        },
        Event(index, action) {
            if (action === 'clicked')
                clicked = index;
        },
    };
    const item = Gio.DBusExportedObject.wrapJSObject(ITEM, mock);
    const menu = Gio.DBusExportedObject.wrapJSObject(MENU, mock);
    item.export(bus, '/MockItem');
    menu.export(bus, '/MockMenu');
    const watcher = owner._tray.watcher;
    const key = bus.get_unique_name() + '/MockItem';
    const register = (address = '/MockItem') => new Promise((resolve, reject) => {
        bus.call(WATCHER, '/StatusNotifierWatcher', WATCHER, 'RegisterStatusNotifierItem',
            new GLib.Variant('(s)', [address]), null, 0, 2000, null, (conn, res) => {
                try {
                    resolve(conn.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
    try {
        await register();
        await register();
        await sleep(350);
        const view = watcher._items.get(key)?.view;
        if (!view?.button.mapped || !view._icon.gicon || !view._icon.gicon.width)
            throw new Error('Tray pixel icon missing');
        // A changed theme value alone doesn't guarantee Shell resized the buttons.
        const settings = owner._settings;
        const buttons = [view.button, owner._indicator];
        const original = buttons.map(button => button.width);
        settings.set_int('status-padding', 0);
        settings.set_boolean('custom-status-spacing', true);
        await sleep(350);
        const narrow = buttons.map(button => button.width);
        settings.set_int('status-padding', 12);
        await sleep(350);
        for (const [i, button] of buttons.entries()) {
            if (button.width !== narrow[i] + 24)
                throw new Error(`Expected 12px per side on ${button}: ${narrow[i]} -> ${button.width}`);
        }
        settings.set_boolean('custom-status-spacing', false);
        await sleep(350);
        if (buttons.some((button, i) => button.width !== original[i]))
            throw new Error('Status padding did not revert to panel profile');
        console.log('SMOKE Tray and OpsDeck button widths followed live padding and reverted');
        view.button.emit('clicked', 1);
        await sleep(120);
        if (!activated)
            throw new Error('Tray did not activate application');
        view.button.emit('clicked', 3);
        await sleep(350);
        const sub = view._popup._getMenuItems()[0];
        if (!sub?.menu)
            throw new Error('Missing DBusMenu submenu');
        sub.setSubmenuShown(true);
        await sleep(350);
        const command = sub.menu._getMenuItems()[0];
        if (command?.label?.text !== 'Action')
            throw new Error('Missing nested menu action');
        command.activate(null);
        await sleep(250);
        if (clicked !== 2)
            throw new Error('Menu action did not reach the application');
        mock.Status = 'Passive';
        item.emit_signal('NewIcon', null);
        await sleep(200);
        if (view.button.visible)
            throw new Error('Passive icon still visible');
        mock.Status = 'Active';
        mock.IconPixmap = [];
        mock.IconName = 'folder';
        item.emit_signal('NewIcon', null);
        await sleep(200);
        if (!view.button.mapped || !(view._icon.gicon instanceof Gio.ThemedIcon))
            throw new Error('Themed icon missing');
        mock.IconThemePath = GLib.get_home_dir();
        mock.IconName = 'status_icon_0';
        const image = GLib.build_filenamev([mock.IconThemePath, 'status_icon_0.svg']);
        GLib.file_set_contents(image, '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>');
        item.emit_signal('NewIcon', null);
        await sleep(350);
        if (view._icon.gicon.get_file()?.get_path() !== image)
            throw new Error('Private icon lookup failed');
        const other = Gio.DBusExportedObject.wrapJSObject(ITEM, mock);
        other.export(bus, '/StatusNotifierItem');
        await register(bus.get_unique_name());
        await sleep(250);
        if (!watcher._items.get(bus.get_unique_name() + '/StatusNotifierItem')?.view.button.mapped)
            throw new Error('Bus-name registration failed');
        other.unexport();
    } finally {
        menu.unexport();
        item.unexport();
        bus.close_sync(null);
    }
    await sleep(300);
    if (watcher._items.has(key))
        throw new Error('Orphaned tray icon');
    console.log('SMOKE Tray icon, status, activation, nested menu, action and disconnect passed');
}

export async function checkSnap(win, sleep) {
    const seat = global.backend?.get_default_seat?.() ?? Clutter.get_default_backend().get_default_seat();
    const keys = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const press = async key => {
        keys.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        keys.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        keys.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
        keys.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        await sleep(480);
        return win.get_frame_rect();
    };
    const area = win.get_work_area_current_monitor();
    const left = await press(Clutter.KEY_Left);
    const right = await press(Clutter.KEY_Right);
    const full = await press(Clutter.KEY_Up);
    const restored = await press(Clutter.KEY_Down);
    const half = area.width / 2;
    if (left.x !== area.x || left.width !== half || right.x !== area.x + half || right.width !== half ||
        left.height !== area.height || right.height !== area.height || full.width !== area.width ||
        full.height !== area.height || restored.width === full.width)
        throw new Error(`Unexpected native snap sizes: ${[area, left, right, full, restored].map(r =>
            [r.x, r.y, r.width, r.height].join(',')).join(' / ')}`);
    console.log('SMOKE Native Super+Left, Right, Up and Down matched the work area');
}

// Exercise Mutter's drag-to-edge path on the outer edge of the virtual desktop.
export async function checkDrag(win, sleep) {
    const seat = global.backend?.get_default_seat?.() ?? Clutter.get_default_backend().get_default_seat();
    const keys = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const area = win.get_work_area_current_monitor();
    const frame = win.get_frame_rect();
    const edge = area.x === 0 ? 0 : area.x + area.width - 1;
    const start = frame.x + Math.floor(frame.width / 2);
    const y = frame.y + Math.floor(frame.height / 2);
    const move = x => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    move(start);
    await sleep(100);
    keys.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await sleep(100);
    pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.PRESSED);
    try {
        for (let i = 1; i <= 8; i++) {
            await sleep(50);
            move(Math.round(start + (edge - start) * i / 8));
        }
        await sleep(500);
    } finally {
        pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.RELEASED);
        keys.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    }
    await sleep(500);
    const snapped = win.get_frame_rect();
    if (snapped.width !== area.width / 2 || snapped.height !== area.height ||
        snapped.x !== (area.x === 0 ? 0 : area.x + area.width / 2))
        throw new Error(`Drag to edge failed, x=${snapped.x}, size=${snapped.width}x${snapped.height}`);
    console.log(`SMOKE Native edge drag snapped to ${snapped.width}x${snapped.height}`);
}
