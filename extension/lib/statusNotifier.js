// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Scope} from './scope.js';

const WATCHER = 'org.kde.StatusNotifierWatcher';
const ITEM = 'org.kde.StatusNotifierItem';
const MENU = 'com.canonical.dbusmenu';
const PROPS = 'org.freedesktop.DBus.Properties';
const XML = `<node><interface name="${WATCHER}">
    <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
    <method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
    <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
    <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
    <property name="ProtocolVersion" type="i" access="read"/>
    <signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
    <signal name="StatusNotifierItemUnregistered"><arg type="s"/></signal>
    <signal name="StatusNotifierHostRegistered"/>
</interface></node>`;

function call(bus, name, path, iface, method, args, cancel) {
    return new Promise((resolve, reject) => {
        bus.call(name, path, iface, method, args, null, Gio.DBusCallFlags.NO_AUTO_START, 2500, cancel,
            (connection, result) => {
                try {
                    resolve(connection.call_finish(result).recursiveUnpack());
                } catch (e) {
                    reject(e);
                }
            });
    });
}

export class StatusItem {
    constructor(bus, name, path, changed) {
        this._bus = bus;
        this._name = name;
        this._path = path;
        this._scope = new Scope();
        this._changed = changed;
        this._signals = [];
        this._revision = 0;
        this.props = {};
        const watch = (iface, objectPath, handle) => this._signals.push(bus.signal_subscribe(
            name, iface, null, objectPath, null, Gio.DBusSignalFlags.NONE, handle));
        const schedule = () => {
            if (!this._pending)
                this._pending = this._scope.timeout(65, () => this.refresh());
        };
        watch(ITEM, path, schedule);
        watch(PROPS, path, schedule);
        watch(MENU, null, (_bus, _name, menu, _iface, signal) => {
            if (menu === this.menuPath && ['LayoutUpdated', 'ItemsPropertiesUpdated'].includes(signal))
                this._changed(true);
        });
    }

    async refresh() {
        this._pending = 0;
        const rev = ++this._revision;
        try {
            const [props] = await call(this._bus, this._name, this._path, PROPS, 'GetAll',
                new GLib.Variant('(s)', [ITEM]), this._scope.cancellable);
            if (rev !== this._revision || this._scope.disposed)
                return;
            this.props = props;
            this._changed(false);
        } catch {
            // Some programs register just before exporting their properties.
            if (!this._scope.disposed && !this.props.Id && !this._retried) {
                this._retried = true;
                this._scope.timeout(700, () => this.refresh());
            }
        }
    }

    get menuPath() {
        const path = this.props.Menu;
        return path && path !== '/' && path !== '/NO_DBUSMENU' && GLib.Variant.is_object_path(path) ? path : null;
    }

    action(method, args) {
        return call(this._bus, this._name, this._path, ITEM, method, args, this._scope.cancellable);
    }

    async layout(id = 0, opening = true) {
        const invoke = (method, args) => call(this._bus, this._name, this.menuPath, MENU,
            method, args, this._scope.cancellable);
        if (opening)
            await invoke('AboutToShow', new GLib.Variant('(i)', [id])).catch(() => {});
        const [, node] = await invoke('GetLayout', new GLib.Variant('(iias)', [id, 1, [
            'label', 'visible', 'enabled', 'type', 'toggle-type', 'toggle-state', 'children-display',
        ]]));
        return node[2];
    }

    click(id, timestamp) {
        const args = new GLib.Variant('(isvu)', [id, 'clicked', new GLib.Variant('i', 0), timestamp]);
        return call(this._bus, this._name, this.menuPath, MENU, 'Event', args, this._scope.cancellable);
    }

    destroy() {
        this._scope.dispose();
        this._signals.forEach(id => this._bus.signal_unsubscribe(id));
    }
}

// One private session-bus connection isolates the export from other Shell
// extensions. Queue behind any existing watcher without taking its name.
export class StatusWatcher {
    constructor(createView) {
        this._createView = createView;
        this._items = new Map();
        this._scope = new Scope();
        const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
        Gio.DBusConnection.new_for_address(Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null),
            flags, null, this._scope.cancellable, (_src, result) => {
                try {
                    const bus = Gio.DBusConnection.new_for_address_finish(result);
                    if (this._scope.disposed) {
                        bus.close(null, null);
                        return;
                    }
                    this._bus = bus;
                    this._export = Gio.DBusExportedObject.wrapJSObject(XML, this);
                    this._export.export(bus, '/StatusNotifierWatcher');
                    this._owner = Gio.bus_own_name_on_connection(bus, WATCHER, Gio.BusNameOwnerFlags.NONE,
                        () => this._export.emit_signal('StatusNotifierHostRegistered', null),
                        () => this._clear());
                } catch (e) {
                    if (!this._scope.disposed)
                        console.error('[OpsDeck] Could not start status icons', e);
                }
            });
    }

    get RegisteredStatusNotifierItems() {
        return [...this._items.keys()];
    }

    get IsStatusNotifierHostRegistered() {
        return true;
    }

    get ProtocolVersion() {
        return 0;
    }

    RegisterStatusNotifierHost() {
        this._export.emit_signal('StatusNotifierHostRegistered', null);
    }

    async RegisterStatusNotifierItemAsync([service], invocation) {
        const sender = invocation.get_sender();
        const byPath = service.startsWith('/');
        const name = byPath ? sender : service;
        const path = byPath ? service : '/StatusNotifierItem';
        try {
            if (!Gio.dbus_is_name(name) || !GLib.Variant.is_object_path(path))
                throw new Error('Invalid item address');
            // Never route clicks to an unrelated service supplied by a caller.
            if (name !== sender) {
                const [owner] = await call(this._bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
                    'org.freedesktop.DBus', 'GetNameOwner', new GLib.Variant('(s)', [name]), this._scope.cancellable);
                if (owner !== sender)
                    throw new Error('Item belongs to another connection');
            }
            if (this._scope.disposed)
                throw new Error('Watcher stopped');
            const key = name + path;
            if (!this._items.has(key)) {
                if (this._items.size >= 128)
                    throw new Error('Too many status icons');
                const item = new StatusItem(this._bus, sender, path, menu => this._items.get(key)?.view.update(menu));
                const view = this._createView(item);
                const watch = Gio.bus_watch_name_on_connection(this._bus, name, Gio.BusNameWatcherFlags.NONE,
                    (_bus, _name, owner) => {
                        if (owner !== sender)
                            this._remove(key);
                    }, () => this._remove(key));
                this._items.set(key, {item, view, watch});
                this._notify(key, 'Registered');
            }
            invocation.return_value(null);
            this._items.get(key).item.refresh();
        } catch (e) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', e.message);
        }
    }

    _notify(key, event) {
        this._export.emit_property_changed('RegisteredStatusNotifierItems',
            new GLib.Variant('as', this.RegisteredStatusNotifierItems));
        this._export.emit_signal('StatusNotifierItem' + event, new GLib.Variant('(s)', [key]));
    }

    _remove(key) {
        const entry = this._items.get(key);
        if (!entry)
            return;
        this._items.delete(key);
        Gio.bus_unwatch_name(entry.watch);
        entry.item.destroy();
        entry.view.destroy();
        this._notify(key, 'Unregistered');
    }

    _clear() {
        for (const key of this._items.keys())
            this._remove(key);
    }

    destroy() {
        this._scope.dispose();
        this._clear();
        if (this._owner)
            Gio.bus_unown_name(this._owner);
        this._export?.unexport();
        this._bus?.close(null, null);
    }
}
