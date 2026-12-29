// SPDX-License-Identifier: MIT

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {dragExtent, fitSize} from '../lib/size.js';

export class PopupResize {
    constructor(indicator, content, settings, icon) {
        this._indicator = indicator;
        this._settings = settings;
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout()});
        content.x_expand = content.y_expand = true;
        this.actor.add_child(content);
        const grip = this.grip = new St.Icon({
            gicon: icon, style_class: 'opsdeck-grip', reactive: true, track_hover: true,
            x_expand: true, y_expand: true, can_focus: true,
            accessible_name: 'Resize OpsDeck. Drag or use arrow keys. Home resets the size.',
        });
        grip.set_pivot_point(0.5, 0.5);
        this.actor.add_child(grip);
        grip.connect('notify::hover', () => this._cursor());
        grip.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1 || this._drag)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            const [width, height] = this._size;
            this._drag = {x, y, width, height, grab: global.stage.grab(grip)};
            this._cursor();
            return Clutter.EVENT_STOP;
        });
        grip.connect('motion-event', (_actor, event) => {
            if (!this._drag)
                return Clutter.EVENT_PROPAGATE;
            this._move(...event.get_coords());
            return Clutter.EVENT_STOP;
        });
        grip.connect('button-release-event', (_actor, event) => {
            if (!this._drag || event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._move(...event.get_coords());
            this._finish();
            return Clutter.EVENT_STOP;
        });
        grip.connect('key-press-event', (_actor, event) => this._key(event.get_key_symbol()));
        this._workId = global.display.connect('workareas-changed', () => this._refit());
        this._scaleId = this._theme.connect('notify::scale-factor', () => this._refit());
    }

    _refit() {
        if (this._indicator.menu.isOpen)
            this.open();
    }

    open() {
        this._finish();
        const layout = Main.layoutManager;
        const area = this._area = layout.getWorkAreaForMonitor(layout.findIndexForActor(this._indicator));
        const [x, y] = this._indicator.get_transformed_position();
        const cx = x + this._indicator.width / 2 - area.x;
        const cy = y + this._indicator.height / 2 - area.y;
        const left = cx >= area.width / 2;
        const top = cy >= area.height / 2;
        this._dx = left ? -1 : 1;
        this._dy = top ? -1 : 1;
        this._edgeX = Math.max(0, Math.min(cx, area.width - cx));
        this._edgeY = Math.max(0, Math.min(cy, area.height - cy));
        const {START, END} = Clutter.ActorAlign;
        this.grip.x_align = left ? START : END;
        this.grip.y_align = top ? START : END;
        this.grip.rotation_angle_z = left ? (top ? 90 : 0) : (top ? 180 : 270);
        this._pointer = left ? (top ? Meta.Cursor.NW_RESIZE : Meta.Cursor.SW_RESIZE)
            : (top ? Meta.Cursor.NE_RESIZE : Meta.Cursor.SE_RESIZE);
        this.actor.style_class = top ? 'opsdeck-grip-top' : 'opsdeck-grip-bottom';
        this._scale = this._theme.scale_factor;
        this._apply(this._settings.get_value('popup-size').deepUnpack());
    }

    _apply(size) {
        this._size = fitSize(size, this._area, this._scale);
        this.actor.set_size(...this._size.map(v => v * this._scale));
    }

    _move(x, y) {
        const {width, height, x: startX, y: startY} = this._drag;
        const scale = this._scale;
        this._apply([
            dragExtent(width, (x - startX) * this._dx / scale, this._edgeX / scale),
            dragExtent(height, (y - startY) * this._dy / scale, this._edgeY / scale),
        ]);
    }

    _key(key) {
        if (this._drag)
            return Clutter.EVENT_PROPAGATE;
        const [w, h] = this._size;
        if (key === Clutter.KEY_Home) {
            this._settings.reset('popup-size');
            this.open();
        } else {
            const dx = Number(key === Clutter.KEY_Right) - Number(key === Clutter.KEY_Left);
            const dy = Number(key === Clutter.KEY_Down) - Number(key === Clutter.KEY_Up);
            if (!dx && !dy)
                return Clutter.EVENT_PROPAGATE;
            this._apply([w + dx * this._dx * 16, h + dy * this._dy * 16]);
            this._save();
        }
        return Clutter.EVENT_STOP;
    }

    _save() {
        this._settings.set_value('popup-size', new GLib.Variant('(ii)', this._size));
    }

    _finish() {
        if (!this._drag)
            return;
        const {grab, width, height} = this._drag;
        this._drag = null;
        grab.dismiss();
        if (this._size[0] !== width || this._size[1] !== height)
            this._save();
        this._cursor();
    }

    _cursor() {
        if ((this._drag || this.grip.hover) && this._indicator.menu.isOpen) {
            global.display.set_cursor(this._pointer);
            this._cursorSet = true;
        } else if (this._cursorSet) {
            global.display.set_cursor(Meta.Cursor.DEFAULT);
            this._cursorSet = false;
        }
    }

    close() {
        this._finish();
        if (this._cursorSet)
            global.display.set_cursor(Meta.Cursor.DEFAULT);
        this._cursorSet = false;
    }

    destroy() {
        this.close();
        global.display.disconnect(this._workId);
        this._theme.disconnect(this._scaleId);
    }
}
