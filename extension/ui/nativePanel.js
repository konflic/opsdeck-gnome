// SPDX-License-Identifier: MIT
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';

import {Scope} from '../lib/scope.js';
import {Taskbar} from './taskbar.js';

function position(actor, box, index) {
    const parent = actor.get_parent();
    if (parent === box)
        box.set_child_at_index(actor, index);
    else {
        parent?.remove_child(actor);
        box.insert_child_at_index(actor, index);
    }
}

function showDesktop() {
    const list = global.display.get_tab_list(Meta.TabList.NORMAL, global.workspace_manager.get_active_workspace());
    for (const w of list) {
        if (w.can_minimize())
            w.minimize();
    }
}

function shortcut(icon, title, action) {
    const button = new St.Button({child: new St.Icon({icon_name: icon, style_class: 'system-status-icon'}),
        accessible_name: title, style_class: 'panel-button', can_focus: true});
    button.connect('clicked', action);
    return button;
}

// Reuse the primary GNOME panel and its menus. Keep the original boxes alive
// and record only the children moved by this controller.
export class NativePanel {
    constructor(profile) {
        this.profile = profile;
        this._scope = new Scope();
        this._bars = [];
        this._saved = new Map();
        this._owned = [];
        this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _remember(actor) {
        if (!actor || this._saved.has(actor))
            return;
        const parent = actor.get_parent();
        if (!parent)
            return;
        const signal = actor.connect('destroy', () => this._saved.delete(actor));
        this._saved.set(actor, {parent, index: parent.get_children().indexOf(actor), visible: actor.visible, signal});
    }

    _own(actor) {
        this._owned.push(actor);
        return actor;
    }

    _languageButton(keyboard) {
        const manager = Keyboard.getInputSourceManager();
        const button = this._own(new St.Button({style_class: 'panel-button', can_focus: true, label: ''}));
        const menus = new PopupMenu.PopupMenuManager(Main.panel);
        let popup;
        const close = () => {
            popup?.destroy();
            popup = null;
        };
        const sync = () => {
            const source = manager.currentSource;
            button.visible = Boolean(keyboard.visible && source);
            button.label = source?.shortName ?? '';
            button.accessible_name = source?.displayName ?? 'Keyboard language';
        };
        // Use the existing input manager so switching layouts or focusing a
        // window with its own layout updates every monitor together.
        manager.connectObject('current-source-changed', sync, 'sources-changed', () => {
            close();
            sync();
        }, button);
        keyboard.connectObject('notify::visible', sync, button);
        button.connect('destroy', close);
        button.connect('clicked', () => {
            close();
            const side = this.profile.edge === 'Bottom' ? St.Side.BOTTOM : St.Side.TOP;
            popup = new PopupMenu.PopupMenu(button, 0.5, side);
            Main.uiGroup.add_child(popup.actor);
            popup.actor.hide();
            menus.addMenu(popup);
            for (const source of Object.values(manager.inputSources)) {
                const item = popup.addAction(source.displayName, () => source.activate(true));
                if (source === manager.currentSource)
                    item.setOrnament(PopupMenu.Ornament.DOT);
            }
            popup.open();
        });
        sync();
        return button;
    }

    add(monitor, indicator, primary) {
        const p = this.profile;
        const area = Main.panel.statusArea;
        const blocks = {deck: [indicator.container], tray: [], language: [], overview: [], grid: [], desktop: [], apps: []};
        const bar = {monitor, primary, indicator};
        this._bars.push(bar);
        if (primary) {
            const panel = Main.panel;
            bar.actor = panel;
            bar.style = panel.get_style();
            // GNOME clears the panel's inline style as the overview closes.
            bar.styleId = panel.connect('notify::style', () => {
                if (bar.appliedStyle && !panel.get_style())
                    panel.set_style(bar.appliedStyle);
            });
            // Hide the dash without breaking its Show Apps button or Shell shortcuts.
            const dash = !Main.overview.isDummy && Main.overview.dash;
            if (dash?.visible) {
                bar.dash = dash;
                bar.dashMin = dash.min_height_set ? dash.min_height : null;
                bar.dashNatural = dash.natural_height_set ? dash.natural_height : null;
                dash.hide();
            }
            bar.boxes = [panel._leftBox, panel._centerBox, panel._rightBox];
            blocks.clock = [area.dateMenu.container];
            blocks.system = [area.quickSettings.container];
            if (area.keyboard)
                blocks.language.push(area.keyboard.container);
            if (area.activities)
                blocks.overview.push(area.activities.container);
            const known = Object.values(blocks).flat();
            blocks.tray = bar.boxes.flatMap(box => box.get_children()).filter(a => !known.includes(a));
            for (const actor of Object.values(blocks).flat())
                this._remember(actor);
        } else {
            bar.actor = new St.Widget({name: 'panel', layout_manager: new Clutter.BinLayout(),
                reactive: true});
            bar.boxes = [Clutter.ActorAlign.START, Clutter.ActorAlign.CENTER, Clutter.ActorAlign.END].map(xAlign => {
                const box = new St.BoxLayout({x_expand: true, x_align: xAlign});
                bar.actor.add_child(box);
                return box;
            });
            Main.layoutManager.addChrome(bar.actor, {affectsStruts: true, trackFullscreen: true});
            bar.clock = new St.Button({style_class: 'panel-button', can_focus: true, label: ''});
            bar.clock.connect('clicked', () => area.dateMenu.menu.toggle());
            blocks.clock = [this._own(bar.clock)];
            if (area.keyboard && !p.groups[3].includes('language')) {
                bar.language = this._languageButton(area.keyboard);
                blocks.language.push(bar.language);
            }
            blocks.system = [this._own(shortcut('emblem-system-symbolic', 'Quick Settings', () => area.quickSettings.menu.toggle()))];
            blocks.overview.push(this._own(shortcut('view-grid-symbolic', 'Activities', () => Main.overview.toggle())));
        }
        if (!p.groups[3].includes('apps')) {
            bar.tasks = new Taskbar(p, this._scope, monitor);
            blocks.apps.push(bar.tasks.actor);
        }
        if (!p.groups[3].includes('grid'))
            blocks.grid.push(this._own(shortcut('view-app-grid-symbolic', 'Show applications', () => Main.overview.showApps())));
        if (!p.groups[3].includes('desktop'))
            blocks.desktop.push(this._own(shortcut('user-desktop-symbolic', 'Show desktop', showDesktop)));
        for (const [zone, group] of p.groups.entries()) {
            let index = 0;
            for (const key of group) {
                for (const actor of blocks[key]) {
                    if (zone === 3) {
                        actor.hide();
                    } else {
                        position(actor, bar.boxes[zone], index++);
                    }
                }
            }
        }
        // Shell can destroy the stage before extension shutdown callbacks run.
        // Cancel pending refreshes as soon as the first bar goes away.
        bar.destroyId = bar.actor.connect('destroy', () => this._scope.dispose());
        bar.actor.add_style_class_name('opsdeck-native');
        this._style(bar);
    }

    // Keep menus, indicators and taskbars alive while editing appearance.
    // Moving blocks or adding a display needs a new actor layout.
    updateAppearance(profile) {
        if (profile.secondary !== this.profile.secondary ||
            JSON.stringify(profile.groups) !== JSON.stringify(this.profile.groups))
            return false;
        this.profile = profile;
        for (const bar of this._bars) {
            bar.tasks?.updateAppearance(profile);
            this._style(bar);
        }
        return true;
    }

    _style(bar) {
        const {monitor, primary, indicator, actor, boxes} = bar;
        const p = this.profile;
        const height = p.height * this._scale;
        bar.y = monitor.y + (p.edge === 'Bottom' ? monitor.height - height : 0);
        // The overview still measures the hidden dash. Reserve only the bottom bar.
        bar.dash?.set_height(p.edge === 'Bottom' ? height : 0);
        const container = primary ? Main.layoutManager.panelBox : actor;
        container.set_position(monitor.x, bar.y);
        container.set_size(monitor.width, height);
        const padding = `opsdeck-padding-${p.padding}`;
        if (bar.padding !== padding) {
            for (const box of boxes) {
                if (bar.padding)
                    box.remove_style_class_name(bar.padding);
                box.add_style_class_name(padding);
            }
            bar.padding = padding;
        }
        indicator.setPanelMode(p.deck);
        bar.near = null;
        this._update(bar);
    }

    start() {
        this._scope.interval(1, () => this._bars.forEach(bar => this._update(bar)));
        this._scope.timeout(100, () => this._bars.forEach(bar => this._update(bar)));
    }

    _update(bar) {
        const p = this.profile;
        const {monitor, y, tasks, boxes} = bar;
        const near = p.active !== p.idle && global.display.get_tab_list(Meta.TabList.NORMAL,
            global.workspace_manager.get_active_workspace()).some(win => {
            if (win.minimized || !win.showing_on_its_workspace())
                return false;
            const r = win.get_frame_rect();
            return r.x < monitor.x + monitor.width && r.x + r.width > monitor.x &&
                r.y <= y + (p.height + 20) * this._scale && r.y + r.height >= y - 20 * this._scale;
        });
        if (bar.near !== near) {
            bar.near = near;
            const rgb = p.background.slice(1).match(/../gu).map(c => parseInt(c, 16));
            bar.appliedStyle = `${bar.style ? bar.style + ';' : ''}height: ${p.height}px; background-color: rgba(${rgb.join(',')}, ${(near ? p.active : p.idle) / 100}); transition-duration: 300ms;`;
            bar.actor.set_style(bar.appliedStyle);
        }
        if (bar.clock) {
            const time = GLib.DateTime.new_now_local().format('%a %e %b  %H:%M');
            if (time !== bar.clock.label)
                bar.clock.label = time;
        }
        if (tasks) {
            const [left, center, right] = boxes.map(box => box.get_preferred_width(-1)[1]);
            const zone = p.groups.findIndex(group => group.includes('apps'));
            const room = zone === 1 ? monitor.width - 2 * Math.max(left, right) - center :
                (monitor.width - center) / 2 - (zone === 0 ? left : right);
            const capacity = Math.max(1, Math.floor((room + tasks.actor.get_preferred_width(-1)[1] - 8) /
                ((p.size + 5) * this._scale)));
            if (tasks.capacity !== capacity) {
                tasks.capacity = capacity;
                tasks.sync();
            }
        }
    }

    destroy() {
        this._scope.dispose();
        for (const bar of this._bars) {
            if (bar.destroyId)
                bar.actor.disconnect(bar.destroyId);
            bar.tasks?.destroy();
            bar.indicator.setPanelMode(null);
            bar.actor.remove_style_class_name('opsdeck-native');
            for (const box of bar.boxes ?? [])
                box.remove_style_class_name(bar.padding);
            if (bar.primary) {
                const m = Main.layoutManager.primaryMonitor;
                if (bar.dash) {
                    bar.dash.set_height(-1);
                    if (bar.dashMin !== null)
                        bar.dash.min_height = bar.dashMin;
                    if (bar.dashNatural !== null)
                        bar.dash.natural_height = bar.dashNatural;
                    bar.dash.show();
                }
                bar.actor.disconnect(bar.styleId);
                bar.actor.set_style(bar.style);
                if (m) {
                    Main.layoutManager.panelBox.set_position(m.x, m.y);
                    Main.layoutManager.panelBox.set_size(m.width, -1);
                }
            } else {
                const container = bar.indicator.container;
                container.get_parent()?.remove_child(container);
                Main.layoutManager.removeChrome(bar.actor);
            }
        }
        for (const actor of this._owned)
            actor.destroy();
        for (const bar of this._bars) {
            if (!bar.primary)
                bar.actor.destroy();
        }
        const actors = [...this._saved].sort((a, b) => a[1].index - b[1].index);
        for (const [actor, {visible, signal}] of actors) {
            actor.disconnect(signal);
            actor.get_parent()?.remove_child(actor);
            actor.visible = visible;
        }
        for (const [actor, {parent, index}] of actors)
            parent.insert_child_at_index(actor, Math.min(index, parent.get_n_children()));
        this._saved.clear();
    }
}
