// SPDX-License-Identifier: MIT
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {BLOCKS, defaults, moveBlock, readProfile, REQUIRED, serializeProfile, validateProfile, ZONES} from '../../lib/panelLayout.js';
import {button, clear, colorButton, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';
import {TaskbarSettings} from './taskbarSettings.js';

const ICONS = {clock: 'logs', apps: 'modules', deck: 'compact', tray: 'ports', language: 'language', system: 'settings'};

function selector(options, index, changed) {
    const menu = new Gtk.DropDown({model: Gtk.StringList.new(options), selected: index});
    menu.connect('notify::selected', () => changed(menu.selected));
    return menu;
}

export class PanelView extends SourceView {
    constructor(ctx) {
        super(ctx, 'panel');
        this._tab = 0;
        this._history = [];
        // Commit each edit and its shared indicator preferences together.
        // Keep delay mode private so it cannot defer other dashboard settings.
        this._settings = new Gio.Settings({settings_schema: ctx.settings.settings_schema});
        this._settings.delay();
        for (const key of ['panel-profile', 'status-padding', 'custom-status-spacing', 'show-panel-counters']) {
            this._settings.connect(`changed::${key}`, () => {
                if (this._writing)
                    return;
                this._history = [];
                if (this._profile) {
                    this._load();
                    this.render();
                }
            });
        }
        const head = hbox();
        this._enabled = new Gtk.Switch({valign: Gtk.Align.CENTER});
        this._enabled.connect('notify::active', () => {
            if (this._profile && this._profile.enabled !== this._enabled.active)
                this._change({enabled: this._enabled.active});
        });
        this._undo = button({label: 'Undo', accessibleName: 'Undo last panel change', sensitive: false,
            onClick: () => this._undoChange()});
        const description = vbox({spacing: 2, hexpand: true});
        description.append(label('Use OpsDeck panel', 'heading'));
        this._message = label('', 'opsdeck-meta', {wrap: true, ellipsize: 0});
        description.append(this._message);
        head.append(this._enabled);
        head.append(description);
        head.append(this._undo);
        const tabs = this._tabsBox = hbox({homogeneous: true});
        this._tabs = ['Layout', 'Appearance', 'Apps & icons'].map((name, i) => {
            const b = button({label: name, onClick: () => { this._tab = i; this.render(); }});
            tabs.append(b);
            return b;
        });
        this._editor = vbox({spacing: 10});
        this._editor.append(head);
        this._editor.append(tabs);
        this.actor.insert_child_after(this._editor, this._toolbar);
    }

    _load() {
        try {
            this._profile = readProfile(this._settings);
        } catch {
            this._profile = defaults();
        }
        this._enabled.active = this._profile.enabled;
    }

    _undoChange() {
        if (this._history.length && this._write(this._history.at(-1))) {
            this._history.pop();
            this.render();
        }
    }

    _change(patch) {
        if (!this._status || this._status.blocked || !this._profile)
            return;
        const p = validateProfile({...this._profile, ...patch});
        const previous = {
            raw: this._settings.get_string('panel-profile'),
            padding: this._settings.get_int('status-padding'),
            counters: this._settings.get_boolean('show-panel-counters'),
        };
        const next = {raw: serializeProfile(p, !this._status.layoutVersion), counters: p.deck === 'Counters',
            padding: this._settings.get_boolean('custom-status-spacing') ? p.padding : previous.padding};
        if (next.raw === previous.raw && next.padding === previous.padding && next.counters === previous.counters)
            return;
        if (this._write(next)) {
            this._history.push(previous);
            if (this._history.length > 50)
                this._history.shift();
            this._syncControls();
        }
    }

    _write({raw, padding, counters}) {
        const s = this._settings;
        this._writing = true;
        try {
            if ((s.get_string('panel-profile') !== raw && !s.set_string('panel-profile', raw)) ||
                (s.get_int('status-padding') !== padding && !s.set_int('status-padding', padding)) ||
                (s.get_boolean('show-panel-counters') !== counters && !s.set_boolean('show-panel-counters', counters))) {
                s.revert();
                this.ctx.toast('Panel settings are locked. Your changes could not be saved.');
                this._load();
                this.render();
                return false;
            }
            s.apply();
            this._load();
            return true;
        } finally {
            this._writing = false;
        }
    }

    status(status) {
        this._status = status;
        this._syncControls();
    }

    _syncControls() {
        const ready = this._status && !this._status.blocked;
        this._enabled.sensitive = Boolean(ready);
        this._undo.sensitive = Boolean(ready && this._history.length);
        this._tabsBox.sensitive = this._list.sensitive = Boolean(ready && this._profile?.enabled);
        if (this._list.sensitive)
            this._taskbar?.sync(this._profile, this._undo.sensitive);
        else
            this._taskbar?.window.close();
        if (!this._status)
            this._message.label = 'Waiting for GNOME Shell…';
        else if (this._status.blocked)
            this._message.label = 'Disable Dash to Panel to edit the panel.';
        else if (this._status.error)
            this._message.label = this._status.error;
        else if (!this._profile?.enabled)
            this._message.label = 'GNOME manages the panel. Turn this on to customize it.';
        else if (!this._status.language || this._status.layoutVersion < 3)
            this._message.label = 'Sign out and back in once to apply all panel settings.';
        else
            this._message.label = 'Changes apply immediately and save automatically.';
    }

    cancelDetails() {
        this._taskbar?.window.close();
        this._profile = null;
        this._status = null;
    }

    render() {
        if (!this.ctx.hub.state.panel.enabled) {
            for (const child of this.actor)
                child.visible = child === this._list;
            super.render();
            return;
        }
        if (!this._profile) {
            this._load();
            for (const child of this.actor)
                child.visible = child !== this._toolbar;
            this.ctx.send({type: 'panel', action: 'status'});
        }
        this._syncControls();
        this._tabs.forEach((b, i) => b[i === this._tab ? 'add_css_class' : 'remove_css_class']('suggested-action'));
        clear(this._list);
        if (!this._tab) {
            this._layout();
        } else if (this._tab === 1) {
            this._setting('edge', 'Screen edge', ['Bottom', 'Top']);
            this._setting('height', 'Panel height', [26, 48]);
            this._setting('padding', 'Status padding', [0, 12]);
            this._setting('background', 'Background');
            this._setting('idle', 'Desktop opacity (%)', [0, 100]);
            this._setting('active', 'Near-window opacity (%)', [0, 100]);
            this._setting('secondary', 'Taskbar on other displays');
        } else {
            this._list.append(button({label: 'Taskbar settings…', onClick: () => this._openTaskbar()}));
            this._setting('deck', 'OpsDeck indicator', ['Compact', 'Grid', 'Counters']);
            this._favorites();
        }
    }

    _openTaskbar() {
        if (!this._taskbar) {
            this._taskbar = new TaskbarSettings(this.ctx.window, patch => this._change(patch), () => this._undoChange());
            this._taskbar.window.connect('close-request', window => {
                // GJS can finalize the closed dialog after its parent has gone away.
                window.transient_for = null;
                this._taskbar = null;
                return false;
            });
            this._taskbar.sync(this._profile, this._undo.sensitive);
        }
        this._taskbar.window.present();
    }

    _favorites() {
        const ids = new Gio.Settings({schema_id: 'org.gnome.shell'}).get_strv('favorite-apps');
        const theme = Gtk.IconTheme.get_for_display(this.actor.get_display());
        const options = ['folder', 'utilities-terminal', 'web-browser', 'accessories-text-editor', 'system-file-manager',
            'org.gnome.Software', 'org.gnome.Calendar', 'org.gnome.Calculator', 'org.gnome.Settings', 'opsdeck-compact']
            .filter(name => theme.has_icon(name));
        if (ids.length)
            this.heading(this._list, 'Favorite icons');
        for (const id of ids) {
            const app = GioUnix.DesktopAppInfo.new(id);
            if (!app || !/^[a-zA-Z0-9._+-]{1,240}\.desktop$/u.test(id))
                continue;
            const line = hbox({css_classes: ['opsdeck-row', 'panel-setting']});
            const image = new Gtk.Image({pixel_size: 22});
            const update = () => {
                const override = this._profile.overrides[id];
                if (override)
                    image.icon_name = override;
                else
                    image.gicon = app.get_icon();
            };
            update();
            line.append(image);
            line.append(label(app.get_display_name(), 'heading', {hexpand: true}));
            line.append(selector(['Default', ...options], options.indexOf(this._profile.overrides[id]) + 1, i => {
                const overrides = {...this._profile.overrides};
                if (i)
                    overrides[id] = options[i - 1];
                else
                    delete overrides[id];
                this._change({overrides});
                update();
            }));
            this._list.append(line);
        }
    }

    _setting(key, name, options) {
        const p = this._profile;
        const line = hbox({css_classes: ['opsdeck-row', 'panel-setting']});
        line.append(label(name, 'heading', {hexpand: true}));
        const change = value => this._change({[key]: value});
        let widget;
        if (key === 'background') {
            const color = new Gdk.RGBA();
            color.parse(p[key]);
            widget = colorButton(change);
            widget.rgba = color;
        } else if (!options) {
            widget = new Gtk.Switch({active: p[key], valign: Gtk.Align.CENTER});
            widget.connect('notify::active', () => change(widget.active));
        } else if (typeof options[0] === 'number') {
            widget = Gtk.SpinButton.new_with_range(...options, 1);
            widget.value = p[key];
            widget.connect('value-changed', () => change(widget.get_value_as_int()));
        } else {
            widget = selector(options, options.indexOf(p[key]), i => change(options[i]));
        }
        line.append(widget);
        this._list.append(line);
    }

    _move(key, zone, index) {
        this._change(moveBlock(this._profile, key, zone, index));
        this.render();
    }

    _layout() {
        const hidden = this._profile.groups[3];
        for (const [zone, group] of this._profile.groups.slice(0, 3).entries()) {
            for (const [i, key] of group.entries()) {
                const name = BLOCKS[key];
                const row = hbox({css_classes: ['opsdeck-row', 'panel-setting']});
                row.append(label('⠿', 'opsdeck-meta'));
                row.append(new Gtk.Image({icon_name: 'opsdeck-' + ICONS[key], pixel_size: 20}));
                row.append(label(name, 'heading', {hexpand: true}));
                if (key === 'apps')
                    row.append(button({iconName: 'opsdeck-settings', accessibleName: 'Taskbar settings',
                        onClick: () => this._openTaskbar()}));
                if (key === 'language') {
                    const settings = GioUnix.DesktopAppInfo.new('gnome-keyboard-panel.desktop');
                    if (settings) {
                        row.append(button({iconName: 'opsdeck-settings', accessibleName: 'Keyboard settings', onClick: () => {
                            try {
                                settings.launch([], this.actor.get_display().get_app_launch_context());
                            } catch (e) {
                                this.ctx.toast(e.message);
                            }
                        }}));
                    }
                }
                row.append(selector(REQUIRED.includes(key) ? ZONES.slice(0, 3) : ZONES, zone, z => this._move(key, z)));
                for (const delta of [-1, 1]) {
                    row.append(button({label: delta < 0 ? '↑' : '↓', accessibleName: `Move ${name} ${delta < 0 ? 'earlier' : 'later'}`,
                        sensitive: Boolean(group[i + delta]), onClick: () => this._move(key, zone, i + delta)}));
                }
                const drag = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
                drag.connect('prepare', () => Gdk.ContentProvider.new_for_value(key));
                row.add_controller(drag);
                const drop = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
                drop.connect('drop', (_drop, from) => {
                    if (!Object.hasOwn(BLOCKS, from) || from === key)
                        return false;
                    this._move(from, zone, i);
                    return true;
                });
                row.add_controller(drop);
                this._list.append(row);
            }
        }
        if (hidden.length) {
            this._list.append(label('Hidden blocks', 'opsdeck-meta'));
            const wrap = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, min_children_per_line: 1});
            for (const key of hidden)
                wrap.append(button({label: '+ ' + BLOCKS[key], onClick: () => this._move(key, 2)}));
            this._list.append(wrap);
        }
    }
}
