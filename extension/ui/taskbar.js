// SPDX-License-Identifier: MIT
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {taskState} from '../lib/panelLayout.js';

const APP_ID = 'io.github.konflic.OpsDeck';

// A ZIP-only install lacks the desktop entry and icon theme installed by install.sh.
function bundledDashboard() {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path('icons/opsdeck-compact.svg');
    return {
        get_id: () => APP_ID + '.desktop',
        get_name: () => 'OpsDeck',
        get_app_info: () => null,
        create_icon_texture: size => new St.Icon({gicon: new Gio.FileIcon({file}), icon_size: size}),
        get_windows: () => global.get_window_actors().map(actor => actor.meta_window)
            .filter(win => win?.get_gtk_application_id() === APP_ID),
    };
}

function windows(app) {
    return app.get_windows().filter(w => !w.skip_taskbar).sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
}

export class Taskbar {
    constructor(profile, scope, monitor, launcher) {
        this.actor = new St.BoxLayout({style_class: 'opsdeck-taskbar'});
        this._profile = profile;
        this._scope = scope;
        this._monitor = monitor;
        this._launcher = launcher;
        this._favorites = AppFavorites.getAppFavorites();
        this._apps = Shell.AppSystem.get_default();
        this._dashboard = this._apps.lookup_app(APP_ID + '.desktop') ?? bundledDashboard();
        this._theme = new St.IconTheme();
        this._manager = new PopupMenu.PopupMenuManager(Main.panel);
        this._tracked = new WeakSet();
        this._queueSync = () => {
            if (!this._redraw)
                this._redraw = scope.timeout(40, () => {
                    this._redraw = 0;
                    this.sync();
                });
        };
        for (const [object, signal] of [[this._favorites, 'changed'], [this._apps, 'app-state-changed'],
            [Shell.WindowTracker.get_default(), 'tracked-windows-changed'], [global.display, 'notify::focus-window'],
            [global.workspace_manager, 'active-workspace-changed']])
            object.connectObject(signal, this._queueSync, this.actor);
        this.updateAppearance(profile);
    }

    _activate(app) {
        const list = windows(app);
        if (app === this._dashboard && !list.includes(this._launcher.window)) {
            this._launcher.open(null, this._monitor.index);
            return;
        }
        if (!list.length)
            app.activate();
        else {
            const i = list.indexOf(global.display.focus_window);
            if (i === list.length - 1)
                list.forEach(w => w.minimize());
            else
                Main.activateWindow(list[i + 1]);
        }
    }

    _menu(anchor, apps) {
        this._clearTooltip();
        this._popup?.destroy();
        const side = this._profile.edge === 'Bottom' ? St.Side.BOTTOM : St.Side.TOP;
        const menu = new PopupMenu.PopupMenu(anchor, 0.5, side);
        this._popup = menu;
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._manager.addMenu(menu);
        for (const app of apps) {
            if (apps.length > 1) {
                menu.addAction(app.get_name(), () => this._activate(app));
                continue;
            }
            for (const win of windows(app))
                menu.addAction(win.get_title() || app.get_name(), () => Main.activateWindow(win));
            if (app === this._dashboard) {
                if (!this._launcher.window)
                    menu.addAction('Open OpsDeck', () => this._activate(app));
                continue;
            }
            if (app.can_open_new_window())
                menu.addAction('New window', () => app.open_new_window(-1));
            const id = app.get_id();
            if (!app.is_window_backed()) {
                const pinned = this._favorites.isFavorite(id);
                menu.addAction(pinned ? 'Unpin' : 'Pin to taskbar', () => {
                    if (pinned)
                        this._favorites.removeFavorite(id);
                    else
                        this._favorites.addFavorite(id);
                });
            }
        }
        menu.open();
    }

    _clearTooltip() {
        this._hover = this._scope.clear(this._hover);
        this._tip?.destroy();
        this._tip = null;
    }

    _preview(button, app) {
        this._clearTooltip();
        if (this._profile.hoverMode === 'Off')
            return;
        this._hover = this._scope.timeout(this._profile.hoverDelay, () => {
            this._hover = 0;
            if (!button.hover || this._popup?.isOpen || Main.overview.visible)
                return;
            const tip = new St.BoxLayout({style_class: 'opsdeck-preview'});
            this._tip = tip;
            if (this._profile.hoverMode === 'Window preview') {
                const win = windows(app).sort((a, b) => b.get_user_time() - a.get_user_time())[0];
                const actor = win?.get_compositor_private();
                if (actor?.mapped && actor.width && actor.height) {
                    const scale = Math.min(184 / actor.width, 112 / actor.height);
                    tip.add_child(new Clutter.Clone({source: actor, width: actor.width * scale, height: actor.height * scale}));
                }
            }
            tip.add_child(new St.Label({text: app.get_name(), y_align: Clutter.ActorAlign.CENTER}));
            Main.layoutManager.addChrome(tip, {trackFullscreen: true});
            const [x, y] = button.get_transformed_position();
            const m = this._monitor;
            tip.set_position(Math.max(m.x, Math.min(x + (button.width - tip.width) / 2, m.x + m.width - tip.width)),
                this._profile.edge === 'Bottom' ? y - tip.height - 5 : y + button.height + 5);
        });
    }

    _button(app) {
        const {size, icons, overrides} = this._profile;
        const custom = overrides[app.get_id()];
        const name = custom || app.get_app_info()?.get_icon()?.get_names?.()[0];
        let icon;
        if (icons === 'Symbolic' && name && this._theme.has_icon(name + '-symbolic'))
            icon = new St.Icon({icon_name: name + '-symbolic', icon_size: size});
        else {
            icon = custom && this._theme.has_icon(custom)
                ? new St.Icon({icon_name: custom, icon_size: size}) : app.create_icon_texture(size);
            if (icons === 'Symbolic')
                icon.add_effect(new Clutter.DesaturateEffect({factor: 1}));
        }
        const content = new St.Widget({layout_manager: new Clutter.BinLayout()});
        icon.set_x_expand(true);
        icon.set_x_align(Clutter.ActorAlign.CENTER);
        icon.set_y_expand(true);
        icon.set_y_align(Clutter.ActorAlign.CENTER);
        content.add_child(icon);
        const button = new St.Button({child: content, can_focus: true, track_hover: true, accessible_name: app.get_name(),
            style_class: 'opsdeck-task', button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE});
        button._marker = new St.Widget({x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER});
        content.add_child(button._marker);
        button.connect('clicked', (_b, n) => {
            this._clearTooltip();
            if (n === 3)
                this._menu(button, [app]);
            else if (n === 2 && app !== this._dashboard && app.can_open_new_window())
                app.open_new_window(-1);
            else
                this._activate(app);
        });
        button.connect('notify::hover', () => button.hover ? this._preview(button, app) : this._clearTooltip());
        return button;
    }

    updateAppearance(profile) {
        const old = this._profile;
        this._profile = profile;
        this._clearTooltip();
        this.actor.set_style(`spacing: ${profile.iconGap}px;`);
        this.actor.style_class = profile.hoverHighlight ? 'opsdeck-taskbar opsdeck-hover' : 'opsdeck-taskbar';
        if (old.size !== profile.size || old.icons !== profile.icons ||
            JSON.stringify(old.overrides) !== JSON.stringify(profile.overrides))
            this._signature = null;
        this.sync();
    }

    get buttonWidth() {
        return this._profile.size + 2 * this._profile.iconPadding;
    }

    capacityFor(width, scale) {
        const gap = this._profile.iconGap;
        return Math.max(2, Math.floor((width / scale + gap) / (this.buttonWidth + gap)));
    }

    sync() {
        const running = this._apps.get_running().filter(app =>
            windows(app).some(win => win.get_gtk_application_id() !== APP_ID));
        const apps = [...new Set([this._dashboard, ...this._favorites.getFavorites(), ...running])];
        // Reserve room for both the dashboard and the overflow menu.
        const max = this.capacity ?? 24;
        const signature = JSON.stringify([Math.min(max, apps.length), apps.map(a => a.get_id())]);
        if (this._signature !== signature) {
            this._signature = signature;
            this._clearTooltip();
            this._popup?.destroy();
            this._popup = null;
            this.actor.destroy_all_children();
            const visible = apps.length > max ? max - 1 : apps.length;
            this._buttons = apps.slice(0, visible).map(app => {
                const btn = this._button(app);
                this.actor.add_child(btn);
                return {btn, app};
            });
            if (visible < apps.length) {
                const more = new St.Button({child: new St.Icon({icon_name: 'view-more-symbolic', icon_size: this._profile.size}),
                    accessible_name: 'More applications',
                    can_focus: true, style_class: 'opsdeck-task'});
                more.connect('clicked', () => this._menu(more, apps.slice(visible)));
                this.actor.add_child(more);
            }
            this._appliedWidth = null;
        }
        if (this._appliedWidth !== this.buttonWidth) {
            this._appliedWidth = this.buttonWidth;
            for (const child of this.actor.get_children())
                child.set_style(`width: ${this.buttonWidth}px;`);
        }
        const p = this._profile;
        const workspace = global.workspace_manager.get_active_workspace();
        for (const {btn, app} of this._buttons) {
            const list = windows(app);
            for (const win of list) {
                if (!this._tracked.has(win)) {
                    win.connectObject('notify::minimized', this._queueSync, 'workspace-changed', this._queueSync, this.actor);
                    this._tracked.add(win);
                }
            }
            const state = taskState(list, global.display.focus_window, workspace);
            const marker = state ? p[`${state}Marker`] : 'None';
            btn.style_class = 'opsdeck-task' + (p.focusHighlight && state === 'focused' ? ' focused' : '');
            btn._marker.visible = marker !== 'None';
            if (btn._marker.visible) {
                const width = marker === 'Dot' ? 3 : marker === 'Dash' ? 12 : p.size;
                btn._marker.y_align = p.edge === 'Bottom' ? Clutter.ActorAlign.END : Clutter.ActorAlign.START;
                btn._marker.set_style(`width: ${width}px; height: 3px; border-radius: 2px; background-color: ${p[`${state}Color`]};`);
            }
        }
    }

    destroy() {
        this._scope.clear(this._redraw);
        this._clearTooltip();
        this._popup?.destroy();
        this.actor.destroy();
    }
}
