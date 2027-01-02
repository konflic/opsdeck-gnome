// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {missingTool} from '../lib/availability.js';
import {Channel} from '../lib/channel.js';
import {SOURCE_IDS} from '../lib/hub.js';
import {Scope} from '../lib/scope.js';
import {AppearanceSource} from '../sources/appearance.js';
import {AptSource} from '../sources/apt.js';
import {AutostartSource} from '../sources/autostart.js';
import {CpuSource} from '../sources/cpu.js';
import {DockerSource} from '../sources/docker.js';
import {FlatpakSource} from '../sources/flatpak.js';
import {KubernetesSource} from '../sources/kubernetes.js';
import {LogsSource} from '../sources/logs.js';
import {PortsSource} from '../sources/ports.js';
import {SshSource} from '../sources/ssh.js';
import {Deck} from './deck.js';

const APP_ID = 'io.github.konflic.OpsDeck';
const dir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();

const LOCAL = ['logs', 'autostart', 'panel', 'appearance', 'kubernetes', 'network', 'notes'];

function model(settings, scope, send) {
    // Shell polls summaries. The GTK process loads open rows and runs actions
    // locally. Only IDs are sent back for operations on Shell's clipboard.
    const clipboard = Object.fromEntries(['copy', 'remove', 'clear', 'togglePin', 'toggleHidden'].map(action =>
        [action, id => send({type: 'clipboard', action, id})]));
    return {
        state: Object.fromEntries([...SOURCE_IDS, ...LOCAL].map(id => [id, {shared: SOURCE_IDS.includes(id),
            enabled: settings.get_boolean(`enable-${id}`) && !missingTool(id),
            data: null, details: null, detailKind: null}])),
        sources: {clipboard, kubernetes: new KubernetesSource(settings),
            appearance: new AppearanceSource(), autostart: new AutostartSource(), logs: new LogsSource(), apt: new AptSource(scope, settings), cpu: new CpuSource(scope), ports: new PortsSource(scope),
            docker: new DockerSource(scope), ssh: new SshSource(scope), flatpak: new FlatpakSource(scope)},
        setVisible: id => send({type: 'select', id: LOCAL.includes(id) ? null : id}),
        refresh: id => send({type: 'refresh', id}),
        selectDetails: (_id, kind) => send({type: 'docker', kind}),
    };
}

export function runWindow(onReady = null) {
    GLib.set_prgname(APP_ID);
    GLib.set_application_name('OpsDeck');
    Adw.init();
    const app = new Gtk.Application({application_id: APP_ID});
    app.connect('activate', () => {
        if (app.active_window) {
            app.active_window.present();
            return;
        }
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(dir.get_child('icons').get_path());
        const schemas = Gio.SettingsSchemaSource.new_from_directory(dir.get_child('schemas').get_path(),
            Gio.SettingsSchemaSource.get_default(), false);
        const settings = new Gio.Settings({settings_schema: schemas.lookup('org.gnome.shell.extensions.opsdeck', false)});
        const css = new Gtk.CssProvider();
        css.load_from_file(dir.resolve_relative_path('ui/window.css'));
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        const window = new Gtk.ApplicationWindow({application: app, title: 'OpsDeck', icon_name: APP_ID,
            resizable: true,
            width_request: 650, height_request: 420});
        const [width, height] = settings.get_value('popup-size').deepUnpack();
        window.set_default_size(width, height);
        if (settings.get_boolean('window-maximized'))
            window.maximize();
        const scope = new Scope();
        const pipe = new Channel(new GioUnix.InputStream({fd: 0, close_fd: false}),
            new GioUnix.OutputStream({fd: 1, close_fd: false}), receive, shutdown);
        const send = msg => pipe.send(msg);
        const hub = model(settings, scope, send);
        const deck = new Deck({window, hub, settings, scope, send});
        const find = new Gio.SimpleAction({name: 'find'});
        find.connect('activate', () => deck.focusSearch());
        window.add_action(find);
        app.set_accels_for_action('win.find', ['<Primary>f']);
        // These views run entirely in GTK. No journal or startup commands cross the pipe.
        const syncLocal = id => {
            const enabled = settings.get_boolean(`enable-${id}`) && !missingTool(id);
            if (hub.state[id].enabled === enabled)
                return;
            hub.state[id].enabled = enabled;
            if (!enabled)
                deck._views[id].closeAll?.();
            deck.update(id);
        };
        for (const id of LOCAL)
            settings.connect(`changed::enable-${id}`, () => syncLocal(id));
        window.connect('notify::is-active', () => {
            if (window.is_active) {
                LOCAL.forEach(syncLocal);
                send({type: 'availability'});
            }
        });
        function shutdown() {
            deck._views.system.closeAll();
            deck._views.logs.closeAll();
            window.close();
        }
        function receive(msg) {
            if (msg.type === 'state') {
                const {id, enabled, badge, state} = msg;
                if (id === 'clipboard' && deck._active !== 'clipboard' && state)
                    state.data = null;
                Object.assign(hub.state[id], {enabled, badge}, state);
                if (!enabled) {
                    hub.state[id].data = hub.state[id].details = null;
                    if (id === 'system')
                        deck._views.system.closeAll();
                }
                deck.update(id);
            } else if (msg.type === 'panel') {
                deck._views.panel.status(msg);
            } else if (msg.type === 'present') {
                deck.resume();
                window.present();
                if (msg.tab === 'clipboard')
                    deck.openClipboard();
            }
        }
        window.connect('close-request', () => {
            settings.set_value('popup-size', new GLib.Variant('(ii)', window.get_default_size()));
            settings.set_boolean('window-maximized', window.maximized);
            deck.suspend();
            // The dashboard can be reopened from the panel without interrupting
            // independent log and disk windows. Release it when the last window exits.
            if (deck._views.logs.windows.size || deck._views.system.windows.size) {
                window.hide();
                return true;
            }
            scope.dispose();
            return false;
        });
        onReady?.({window, scope, hub, settings, deck, app});
    });
    app.run([]);
    Gio.Settings.sync();
}
