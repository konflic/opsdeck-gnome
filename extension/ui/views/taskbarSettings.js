// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {HOVER_MODES, ICON_STYLES, MARKERS, TASKBAR_RANGES} from '../../lib/panelLayout.js';
import {button, colorButton} from '../widgets.js';

export class TaskbarSettings {
    constructor(parent, change, undo) {
        this.window = new Gtk.Window({title: 'Taskbar settings', transient_for: parent, modal: true,
            destroy_with_parent: true, default_width: 540, default_height: 875});
        const header = new Gtk.HeaderBar();
        this._undo = button({label: 'Undo', accessibleName: 'Undo last panel change', onClick: undo});
        header.pack_start(this._undo);
        this.window.set_titlebar(header);
        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_controller, key) => {
            if (key !== Gdk.KEY_Escape)
                return false;
            this.window.close();
            return true;
        });
        this.window.add_controller(keys);

        const page = new Adw.PreferencesPage();
        this.window.child = page;
        this._sync = [];
        const bind = (row, key, prop, choices = null) => {
            this._sync.push(p => {
                if (key === 'size')
                    row.adjustment.upper = p.height - 6;
                row[prop] = choices ? choices.indexOf(p[key]) : p[key];
            });
            row.connect(`notify::${prop}`, () => {
                if (this._updating)
                    return;
                const value = prop === 'value' ? Math.round(row.value) : row[prop];
                change({[key]: choices ? choices[value] : value});
            });
            return row;
        };
        const spin = (key, title, subtitle, step = 1) => {
            const [min, max] = TASKBAR_RANGES[key];
            const row = Adw.SpinRow.new_with_range(min, max, step);
            row.title = title;
            row.subtitle = subtitle;
            row.numeric = true;
            return bind(row, key, 'value');
        };
        const toggle = (key, title) => bind(new Adw.SwitchRow({title}), key, 'active');
        const combo = (key, title, choices) => bind(new Adw.ComboRow({title, model: Gtk.StringList.new(choices)}),
            key, 'selected', choices);

        const indicators = new Adw.PreferencesGroup({title: 'App indicators'});
        page.add(indicators);
        const shapes = new Gtk.SizeGroup({mode: Gtk.SizeGroupMode.HORIZONTAL});
        for (const [state, title, subtitle] of [
            ['running', 'Running', 'Minimized or on another workspace'],
            ['active', 'Active', 'Open on this workspace without focus'],
            ['focused', 'Focused', 'Has keyboard focus'],
        ]) {
            const row = new Adw.ActionRow({title, subtitle});
            const shape = bind(new Gtk.DropDown({model: Gtk.StringList.new(MARKERS), valign: Gtk.Align.CENTER,
                tooltip_text: `${title} indicator`}), state + 'Marker', 'selected', MARKERS);
            shapes.add_widget(shape);
            const key = state + 'Color';
            const color = colorButton(value => change({[key]: value}));
            color.tooltip_text = `${title} indicator color`;
            this._sync.push(p => {
                const rgba = new Gdk.RGBA();
                rgba.parse(p[key]);
                color.rgba = rgba;
                color.sensitive = p[state + 'Marker'] !== 'None';
            });
            row.add_suffix(shape);
            row.add_suffix(color);
            indicators.add(row);
        }
        indicators.add(toggle('focusHighlight', 'Highlight the focused app'));

        const icons = new Adw.PreferencesGroup({title: 'Icons and spacing'});
        page.add(icons);
        icons.add(combo('icons', 'App icons', ICON_STYLES));
        icons.add(spin('size', 'Icon size', 'Pixels, limited by panel height'));
        icons.add(spin('iconGap', 'Gap between buttons', 'Pixels between clickable areas'));
        icons.add(spin('iconPadding', 'Icon padding', 'Pixels on each side inside the button'));

        const hover = new Adw.PreferencesGroup({title: 'Hover'});
        page.add(hover);
        hover.add(combo('hoverMode', 'Show on hover', HOVER_MODES));
        const delay = spin('hoverDelay', 'Delay', 'Milliseconds before showing the pop-up', 50);
        this._sync.push(p => { delay.sensitive = p.hoverMode !== 'Off'; });
        hover.add(delay);
        hover.add(toggle('hoverHighlight', 'Highlight under the pointer'));
    }

    sync(profile, canUndo) {
        this._undo.sensitive = canUndo;
        this._updating = true;
        try {
            for (const update of this._sync)
                update(profile);
        } finally {
            this._updating = false;
        }
    }
}
