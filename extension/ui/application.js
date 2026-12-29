// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {Channel} from '../lib/channel.js';
import {SOURCE_IDS} from '../lib/hub.js';
import {Scope} from '../lib/scope.js';
import {CpuSource} from '../sources/cpu.js';
import {DockerSource} from '../sources/docker.js';
import {FlatpakSource} from '../sources/flatpak.js';
import {PortsSource} from '../sources/ports.js';
import {SshSource} from '../sources/ssh.js';
import {Deck} from './deck.js';

const dir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();

function model(settings, scope, send) {
    // All polling remains in Shell. The GTK process runs explicit user actions
    // locally. Only IDs are sent back for operations on Shell's clipboard.
    const clipboard = Object.fromEntries(['copy', 'remove', 'clear', 'togglePin'].map(action =>
        [action, id => send({type: 'clipboard', action, id})]));
    return {
        state: Object.fromEntries(SOURCE_IDS.map(id => [id, {enabled: settings.get_boolean(`enable-${id}`),
            data: null, details: null, detailKind: null}])),
        sources: {clipboard, cpu: new CpuSource(scope), ports: new PortsSource(scope),
            docker: new DockerSource(scope), ssh: new SshSource(scope), flatpak: new FlatpakSource(scope)},
        setVisible: id => send({type: 'select', id}),
        refresh: id => send({type: 'refresh', id}),
        selectDetails: (_id, kind) => send({type: 'docker', kind}),
    };
}

export function runWindow(onReady = null) {
    GLib.set_prgname('io.github.konflic.OpsDeck');
    GLib.set_application_name('OpsDeck');
    Adw.init();
    const app = new Gtk.Application({application_id: 'io.github.konflic.OpsDeck',
        flags: Gio.ApplicationFlags.NON_UNIQUE});
    app.connect('activate', () => {
        const schemas = Gio.SettingsSchemaSource.new_from_directory(dir.get_child('schemas').get_path(),
            Gio.SettingsSchemaSource.get_default(), false);
        const settings = new Gio.Settings({settings_schema: schemas.lookup('org.gnome.shell.extensions.opsdeck', false)});
        const css = new Gtk.CssProvider();
        css.load_from_file(dir.resolve_relative_path('ui/window.css'));
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        const icon = name => new Gio.FileIcon({file: dir.resolve_relative_path(`icons/${name}-symbolic.svg`)});
        const window = new Gtk.ApplicationWindow({application: app, title: 'OpsDeck', resizable: true,
            width_request: 650, height_request: 420});
        const [width, height] = settings.get_value('popup-size').deepUnpack();
        window.set_default_size(width, height);
        if (settings.get_boolean('window-maximized'))
            window.maximize();
        const scope = new Scope();
        const pipe = new Channel(new GioUnix.InputStream({fd: 0, close_fd: false}),
            new GioUnix.OutputStream({fd: 1, close_fd: false}), receive, () => window.close());
        const send = msg => pipe.send(msg);
        const hub = model(settings, scope, send);
        const deck = new Deck({window, hub, settings, icon, scope, send});
        function receive(msg) {
            if (msg.type === 'state') {
                const {id, enabled, badge, state} = msg;
                if (id === 'clipboard' && deck._active !== 'clipboard' && state)
                    state.data = null;
                if (id === 'docker' && state?.details && !state.detailKind)
                    state.details = new Map(state.details);
                Object.assign(hub.state[id], {enabled, badge}, state);
                if (!enabled)
                    hub.state[id].data = hub.state[id].details = null;
                deck.update(id);
            } else if (msg.type === 'present') {
                window.present();
                if (msg.tab === 'clipboard')
                    deck.openClipboard();
            }
        }
        window.connect('close-request', () => {
            settings.set_value('popup-size', new GLib.Variant('(ii)', window.get_default_size()));
            settings.set_boolean('window-maximized', window.maximized);
            scope.dispose();
            return false;
        });
        onReady?.({window, scope, hub, settings, deck, app});
    });
    app.run([]);
    Gio.Settings.sync();
}
