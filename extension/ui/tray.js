// SPDX-License-Identifier: MIT
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {Scope} from '../lib/scope.js';
import {StatusWatcher} from '../lib/statusNotifier.js';

// Only use files for explicitly supplied local icon paths. A missing file
// should fall back to the pixmap or theme without blocking the compositor.
function regularFile(file, cancel) {
    return new Promise(resolve => {
        file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancel,
            (source, result) => {
                try {
                    resolve(source.query_info_finish(result).get_file_type() === Gio.FileType.REGULAR);
                } catch {
                    resolve(false);
                }
            });
    });
}

async function iconFor(props, cancel) {
    const attention = props.Status === 'NeedsAttention';
    const name = (attention && props.AttentionIconName) || props.IconName;
    const paths = [];
    if (name && GLib.path_is_absolute(name)) {
        paths.push(name);
    } else if (name && !name.includes('/') && props.IconThemePath && GLib.path_is_absolute(props.IconThemePath)) {
        // Electron supplies a private icon directory outside the desktop theme.
        for (const suffix of ['.png', '.svg', ''])
            paths.push(GLib.build_filenamev([props.IconThemePath, name + suffix]));
    }
    if (paths.length) {
        const files = paths.map(path => Gio.File.new_for_path(path));
        const available = await Promise.all(files.map(file => regularFile(file, cancel)));
        if (available.includes(true))
            return new Gio.FileIcon({file: files[available.indexOf(true)]});
    }
    const size = 18 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const pixels = (attention && props.AttentionIconPixmap?.length ? props.AttentionIconPixmap : props.IconPixmap) ?? [];
    const images = pixels.filter(([w, h, data]) => w > 0 && h > 0 && w <= 512 && h <= 512 &&
        data.length === w * h * 4).sort((a, b) => Math.abs(a[0] - size) - Math.abs(b[0] - size));
    if (images.length) {
        const [width, height, argb] = images[0];
        const rgba = new Uint8Array(argb.length);
        for (let i = 0; i < rgba.length; i += 4) {
            rgba[i] = argb[i + 1];
            rgba[i + 1] = argb[i + 2];
            rgba[i + 2] = argb[i + 3];
            rgba[i + 3] = argb[i];
        }
        return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(rgba), GdkPixbuf.Colorspace.RGB,
            true, 8, width, height, width * 4);
    }
    return new Gio.ThemedIcon({name: name || 'application-x-executable-symbolic'});
}

class TrayButton {
    constructor(item, tray) {
        this._item = item;
        this._tray = tray;
        this._scope = new Scope();
        this._icon = new St.Icon({icon_size: 18, fallback_icon_name: 'application-x-executable-symbolic'});
        this.button = new St.Button({child: this._icon, can_focus: true, style_class: 'panel-button',
            visible: false, button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE});
        tray.actor.add_child(this.button);
        this.button.connect('clicked', (_actor, button) => this.activate(button));
        this.button.connect('scroll-event', (_actor, event) => {
            const direction = event.get_scroll_direction();
            const directions = [Clutter.ScrollDirection.UP, Clutter.ScrollDirection.DOWN,
                Clutter.ScrollDirection.LEFT, Clutter.ScrollDirection.RIGHT];
            const index = directions.indexOf(direction);
            if (index < 0)
                return Clutter.EVENT_PROPAGATE;
            const args = new GLib.Variant('(is)', [index % 2 ? -120 : 120, index < 2 ? 'vertical' : 'horizontal']);
            item.action('Scroll', args).catch(() => {});
            return Clutter.EVENT_STOP;
        });
    }

    update(menuOnly) {
        if (menuOnly) {
            if (this._popup?.isOpen && !this._pending) {
                this._pending = this._scope.timeout(120, () => {
                    this._pending = 0;
                    if (this._popup?.isOpen)
                        this._load(this._popup, 0, false);
                });
            }
            return;
        }
        const props = this._item.props;
        this.button.visible = props.Status !== 'Passive';
        if (!this.button.visible) {
            this._popup?.close();
            return;
        }
        this.button.accessible_name = props.Title || props.ToolTip?.[2] || props.Id || 'Status icon';
        iconFor(props, this._scope.cancellable).then(icon => {
            if (!this._scope.disposed && props === this._item.props)
                this._icon.gicon = icon;
        }).catch(() => {
            if (!this._scope.disposed && props === this._item.props)
                this._icon.icon_name = 'application-x-executable-symbolic';
        });
    }

    activate(button) {
        const item = this._item;
        const coords = new GLib.Variant('(ii)', this.button.get_transformed_position().map(Math.round));
        if (button === 2) {
            item.action('SecondaryActivate', coords).catch(() => {});
        } else if (item.menuPath && (button === 3 || item.props.ItemIsMenu || !button)) {
            this._show();
        } else {
            const method = button === 3 ? 'ContextMenu' : 'Activate';
            item.action(method, coords).catch(() => {
                if (!this._scope.disposed && item.menuPath)
                    this._show();
            });
        }
    }

    _show() {
        if (this._popup?.isOpen) {
            this._popup.close();
            return;
        }
        this._popup?.destroy();
        const side = this._tray.bottom() ? St.Side.BOTTOM : St.Side.TOP;
        const popup = new PopupMenu.PopupMenu(this.button, 0.5, side);
        this._popup = popup;
        Main.uiGroup.add_child(popup.actor);
        popup.actor.hide();
        this._tray.manager.addMenu(popup);
        popup.addMenuItem(new PopupMenu.PopupMenuItem('Loading…', {reactive: false}));
        popup.open();
        this._load(popup, 0);
    }

    async _load(menu, parent, opening = true) {
        const token = {};
        menu._opsRequest = token;
        const popup = this._popup;
        const valid = () => !this._scope.disposed && popup === this._popup &&
            popup.isOpen && menu.isOpen && menu._opsRequest === token;
        try {
            const entries = await this._item.layout(parent, opening);
            if (!valid())
                return;
            menu.removeAll();
            for (const [id, props] of entries.slice(0, 256)) {
                if (props.visible === false)
                    continue;
                if (props.type === 'separator') {
                    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                    continue;
                }
                const text = (props.label || '').replace(/_(_?)/gu, '$1');
                if (!text)
                    continue;
                let row;
                if (props['children-display'] === 'submenu') {
                    row = new PopupMenu.PopupSubMenuMenuItem(text);
                    row.menu.addMenuItem(new PopupMenu.PopupMenuItem('Loading…', {reactive: false}));
                    row.menu.connect('open-state-changed', (sub, open) => {
                        if (open)
                            this._load(sub, id);
                    });
                } else {
                    row = new PopupMenu.PopupMenuItem(text);
                    if (props['toggle-type']) {
                        const mark = props['toggle-type'] === 'radio' ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.CHECK;
                        row.setOrnament(props['toggle-state'] === 1 ? mark : PopupMenu.Ornament.NONE);
                    }
                    row.connect('activate', () =>
                        this._item.click(id, global.get_current_time()).catch(() => {}));
                }
                menu.addMenuItem(row);
                row.setSensitive(props.enabled !== false);
            }
            if (!menu.numMenuItems)
                menu.addMenuItem(new PopupMenu.PopupMenuItem('No actions', {reactive: false}));
        } catch {
            if (valid()) {
                menu.removeAll();
                menu.addMenuItem(new PopupMenu.PopupMenuItem('Menu unavailable', {reactive: false}));
            }
        }
    }

    destroy() {
        this._scope.dispose();
        this._popup?.destroy();
        this.button.destroy();
    }
}

export class Tray {
    constructor(bottom) {
        this.bottom = bottom;
        this.manager = new PopupMenu.PopupMenuManager(Main.panel);
        this.actor = new St.BoxLayout();
        Main.panel._rightBox.insert_child_at_index(this.actor, 0);
        this.watcher = new StatusWatcher(item => new TrayButton(item, this));
    }

    destroy() {
        this.watcher.destroy();
        this.actor.destroy();
    }
}
