// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {CancelledError} from '../lib/scope.js';
import {ConfirmTracker} from './confirm.js';
import {button, hbox, label, vbox} from './widgets.js';
import {AppearanceView} from './views/appearance.js';
import {AptView} from './views/apt.js';
import {AutostartView} from './views/autostart.js';
import {ClipboardView} from './views/clipboard.js';
import {CpuView} from './views/cpu.js';
import {DockerView} from './views/docker.js';
import {FlatpakView} from './views/flatpak.js';
import {KubernetesView} from './views/kubernetes.js';
import {LogsView} from './views/logs.js';
import {NetworkView} from './views/network.js';
import {NotesView} from './views/notes.js';
import {PanelView} from './views/panel.js';
import {PortsView} from './views/ports.js';
import {SshView} from './views/ssh.js';
import {SystemView} from './views/system.js';

const MODULES = {
    system: ['System', 'This Machine', SystemView],
    cpu: ['CPU', 'CPU · Processes', CpuView],
    logs: ['Logs', 'System Logs', LogsView],
    autostart: ['Autostart', 'Startup Applications', AutostartView],
    network: ['Network', 'Network', NetworkView],
    ports: ['Ports', 'Listening Ports', PortsView],
    ssh: ['SSH', 'SSH', SshView],
    docker: ['Docker', 'Docker', DockerView],
    kubernetes: ['Kubernetes', 'Kubernetes', KubernetesView],
    apt: ['APT', 'APT Packages', AptView],
    flatpak: ['Flatpak', 'Flatpak Apps', FlatpakView],
    clipboard: ['Clipboard', 'Clipboard', ClipboardView],
    notes: ['Notes', 'Notes', NotesView],
    appearance: ['Appearance', 'Desktop Appearance', AppearanceView],
    panel: ['Panel', 'Panel', PanelView],
};

const MODULE_IDS = Object.keys(MODULES);

export class Deck {
    constructor({hub, settings, scope, send, window}) {
        this._hub = hub;
        this._settings = settings;
        this._scope = scope;
        this._busy = new Set();
        this._confirm = new ConfirmTracker(scope, settings, () => this._renderSoon());
        const openPreferences = () => send({type: 'settings'});
        const ctx = {
            hub, settings, scope, window, send, openPreferences,
            openPackage: name => { this.select('apt'); this._views.apt._select(false); this._views.apt._entry.text = name; },
            toast: title => this._overlay.add_toast(new Adw.Toast({title: title.replaceAll('&', '&amp;').replaceAll('<', '&lt;')})),
            confirm: this._confirm,
            scrollTop: () => { this._scroll.vadjustment.value = 0; },
            isBusy: key => this._busy.has(key),
            runAction: (id, key, fn, opts) => this._runAction(id, key, fn, opts),
        };

        const header = new Gtk.HeaderBar({decoration_layout: ':minimize,maximize,close'});
        window.set_titlebar(header);
        this._heading = new Adw.WindowTitle({title: 'OpsDeck'});
        header.title_widget = this._heading;
        this._refresh = button({iconName: 'opsdeck-refresh', accessibleName: 'Refresh now',
            onClick: () => this._views[this._active].refresh ? this._views[this._active].refresh() : hub.refresh(this._active)});
        header.pack_start(this._refresh);
        header.pack_end(button({iconName: 'opsdeck-settings', accessibleName: 'OpsDeck settings',
            onClick: openPreferences}));

        this._overlay = new Adw.ToastOverlay();
        window.child = this._overlay;
        const body = hbox({spacing: 0});
        this._overlay.child = body;
        const rail = vbox({css_classes: ['rail'], hexpand: false, spacing: 4, width_request: 176});
        body.append(new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.NEVER, child: rail,
            width_request: 176, hexpand: false}));
        body.append(new Gtk.Separator({orientation: Gtk.Orientation.VERTICAL}));
        this._scroll = new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.NEVER, hexpand: true, vexpand: true});
        this._stack = new Gtk.Stack({hhomogeneous: false, vhomogeneous: false});
        this._scroll.child = this._stack;
        body.append(this._scroll);
        this._views = {};
        this._navButtons = {};
        for (const id of MODULE_IDS) {
            const [title, heading, View] = MODULES[id];
            this._views[id] = new View(ctx);
            this._stack.add_named(this._views[id].actor, id);
            const line = hbox({hexpand: true});
            line.append(new Gtk.Image({icon_name: `opsdeck-${id}`, pixel_size: 20}));
            line.append(label(title, 'heading', {hexpand: true, ellipsize: 0}));
            const badge = label('', 'badge', {visible: false});
            line.append(badge);
            const actor = new Gtk.Button({child: line, css_classes: ['flat', 'module'], tooltip_text: heading});
            actor.connect('clicked', () => this.select(id));
            rail.append(actor);
            this._navButtons[id] = {actor, badge};
        }
        // Defer widget creation until GTK has finished updating its layout.
        const scroll = this._scroll.vadjustment;
        const maybeLoad = () => {
            if (this._loadId || !this._views[this._active]?.loadMore)
                return;
            this._loadId = scope.timeout(0, () => {
                this._loadId = 0;
                if (scroll.page_size > 0 && scroll.upper - scroll.value - scroll.page_size < 300)
                    this._views[this._active]?.loadMore?.();
            });
        };
        scroll.connect('value-changed', maybeLoad);
        scroll.connect('changed', maybeLoad);
        const saved = settings.get_string('last-tab');
        this._wanted = MODULE_IDS.includes(saved) ? saved : 'system';
        this._syncNav();
    }

    select(id) {
        this._wanted = id;
        this._settings.set_string('last-tab', id);
        this._syncNav();
    }

    _leaveView() {
        this._navButtons[this._active]?.actor.remove_css_class('selected');
        this._views[this._active]?.cancelDetails();
        if (this._active === 'clipboard') {
            this._views.clipboard.hideHistory();
            this._hub.state.clipboard.data = null;
        }
    }

    suspend() {
        this._suspended = true;
        this._leaveView();
        this._active = null;
        this._hub.setVisible(null);
    }

    resume() {
        this._suspended = false;
        this._syncNav();
    }

    _syncNav(changed = null) {
        if (this._suspended)
            return;
        for (const id of changed ? [changed] : MODULE_IDS) {
            const {actor, badge} = this._navButtons[id];
            const {enabled, badge: count} = this._hub.state[id];
            actor.visible = enabled;
            badge.visible = Boolean(count && !count.quiet);
            badge.label = count?.text ?? '';
        }
        const enabled = id => this._hub.state[id].enabled;
        const id = enabled(this._wanted) ? this._wanted : MODULE_IDS.find(enabled) ?? this._wanted;
        if (id === this._active)
            return;
        this._leaveView();
        this._active = id;
        this._navButtons[id].actor.add_css_class('selected');
        this._refresh.visible = !['clipboard', 'apt', 'panel', 'notes'].includes(id);
        this._heading.title = MODULES[id][1];
        this._stack.visible_child_name = id;
        this._scroll.vadjustment.value = 0;
        this._hub.setVisible(id);
        this._renderActive();
    }

    update(id) {
        const previous = this._active;
        this._syncNav(id);
        if (previous === this._active && (id === this._active || (id === 'docker' && this._active === 'ports')))
            this._renderActive();
    }

    focusSearch() {
        this._views[this._active].focusSearch();
    }

    openClipboard() {
        this.select('clipboard');
        this._views.clipboard.focus();
    }

    _renderSoon() {
        if (!this._renderId) {
            this._renderId = this._scope.timeout(0, () => {
                this._renderId = 0;
                this._renderActive();
            });
        }
    }

    _renderActive() {
        if (this._suspended)
            return;
        this._views[this._active].render();
        const s = this._hub.state[this._active];
        let subtitle = '';
        if (!s.enabled)
            subtitle = 'Disabled';
        else if (this._active === 'clipboard')
            subtitle = s.data?.paused ? 'Capture paused' : 'In memory · Click to copy';
        else if (s.shared && !s.updatedAt)
            subtitle = s.error ? 'Unavailable' : 'Loading…';
        this._heading.subtitle = subtitle;
    }

    async _runAction(id, key, fn, {refresh = true} = {}) {
        if (this._busy.has(key))
            return;
        this._busy.add(key);
        this._renderSoon();
        try {
            const result = await fn();
            if (!this._scope.disposed && (!result.ok || id === 'flatpak' ||
                key.startsWith('docker:image:') || key === 'docker:prune'))
                this._overlay.add_toast(new Adw.Toast({title: result.message}));
        } catch (e) {
            if (!(e instanceof CancelledError) && !this._scope.disposed)
                this._overlay.add_toast(new Adw.Toast({title: String(e.message ?? e)}));
        } finally {
            if (!this._scope.disposed) {
                this._busy.delete(key);
                if (refresh)
                    this._hub.refresh(id);
                this._renderSoon();
            }
        }
    }
}
