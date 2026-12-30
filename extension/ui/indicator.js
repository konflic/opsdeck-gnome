// SPDX-License-Identifier: MIT
//
// Top-bar button: one compact counter per module, and a native GTK window.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {SOURCE_IDS} from '../lib/hub.js';

const SHORTCUT = 'opsdeck-open-clipboard';
const COUNTERS = SOURCE_IDS.filter(id => !['cpu', 'apt', 'flatpak'].includes(id));
const COUNTER_SETTINGS = ['show-panel-counters', 'hide-zero-counters',
    ...COUNTERS.map(id => `show-${id}-counter`)];

export const OpsDeckIndicator = GObject.registerClass(
class OpsDeckIndicator extends PanelMenu.Button {
    /**
     * @param {object} o
     * @param {import('resource:///org/gnome/shell/extensions/extension.js').Extension} o.extension
     * @param {import('gi://Gio').default.Settings} o.settings
     * @param {import('../lib/hub.js').Hub} o.hub
     */
    _init({extension, settings, hub, launcher, primary = false, compact = false}) {
        super._init(0.5, 'OpsDeck', true);
        this.add_style_class_name('opsdeck-indicator');
        this._settings = settings;
        this._hub = hub;

        const iconCache = new Map();
        const icon = name => {
            if (!iconCache.has(name)) {
                const file = extension.dir.get_child('icons').get_child(`opsdeck-${name}.svg`);
                iconCache.set(name, new Gio.FileIcon({file}));
            }
            return iconCache.get(name);
        };

        // Top bar
        const box = new St.BoxLayout({style_class: 'panel-status-indicators-box opsdeck-counters'});
        this._icon = icon;
        this._fallbackIcon = new St.Icon({gicon: icon('compact'), style_class: 'system-status-icon'});
        box.add_child(this._fallbackIcon);
        this._counters = {};
        for (const id of COUNTERS) {
            const counter = new St.BoxLayout({style_class: 'opsdeck-counter', y_align: Clutter.ActorAlign.CENTER});
            counter.add_child(new St.Icon({gicon: icon(id), style_class: 'opsdeck-counter-icon'}));
            const text = new St.Label({style_class: 'opsdeck-counter-label', y_align: Clutter.ActorAlign.CENTER});
            counter.add_child(text);
            box.add_child(counter);
            this._counters[id] = {actor: counter, text};
        }
        this.add_child(box);

        this.launcher = launcher;
        this._compact = compact;
        this._hubId = hub.connect('changed', id => this._updateCounter(id));
        this._settingsIds = COUNTER_SETTINGS.map(k =>
            settings.connect(`changed::${k}`, () => this._updateAll()));
        if (primary) {
            for (const key of ['enable-clipboard', 'clipboard-shortcut-enabled'])
                this._settingsIds.push(settings.connect(`changed::${key}`, () => this._syncShortcut()));
            this._syncShortcut();
        }
        // A monitor's panel may be destroyed independently by Dash to Panel.
        this.connect('destroy', () => this._disconnect());
        this._updateAll();
    }

    vfunc_event(event) {
        const type = event.type();
        if ((type === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) ||
            type === Clutter.EventType.TOUCH_BEGIN ||
            (type === Clutter.EventType.KEY_PRESS && [Clutter.KEY_Return, Clutter.KEY_space,
                Clutter.KEY_KP_Enter].includes(event.get_key_symbol()))) {
            this.launcher.open(null, Main.layoutManager.findIndexForActor(this));
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _syncShortcut() {
        const enabled = this._settings.get_boolean('enable-clipboard') &&
            this._settings.get_boolean('clipboard-shortcut-enabled');
        if (enabled && !this._bound) {
            Main.wm.addKeybinding(SHORTCUT, this._settings, Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL, () => this.openClipboard());
            this._bound = true;
        } else if (!enabled && this._bound) {
            Main.wm.removeKeybinding(SHORTCUT);
            this._bound = false;
        }
    }

    openClipboard() {
        if (!this._hub.state.clipboard.enabled)
            return;
        this.launcher.open('clipboard');
    }

    setPanelMode(mode) {
        this._mode = mode;
        this._fallbackIcon.gicon = this._icon(mode === 'Grid' ? 'modules' : 'compact');
        this._updateAll();
    }

    _updateAll() {
        for (const id of COUNTERS)
            this._updateCounter(id);
    }

    _updateCounter(id) {
        if (!this._counters[id])
            return;
        const {actor, text} = this._counters[id];
        const d = this._hub.display(id);
        const show = !this._compact &&
            (this._mode ? this._mode === 'Counters' : this._settings.get_boolean('show-panel-counters')) &&
            this._settings.get_boolean(`show-${id}-counter`) &&
            d !== null &&
            !(d.quiet && this._settings.get_boolean('hide-zero-counters'));
        actor.visible = show;
        if (show) {
            text.text = d.text;
            actor.style_class = 'opsdeck-counter';
            if (d.level)
                actor.add_style_class_name(`opsdeck-level-${d.level}`);
        }
        // Never leave an empty button in the top bar.
        this._fallbackIcon.visible = COUNTERS.every(sid => !this._counters[sid].actor.visible);
    }

    _disconnect() {
        if (this._bound)
            Main.wm.removeKeybinding(SHORTCUT);
        this._hub.disconnect(this._hubId);
        for (const sid of this._settingsIds)
            this._settings.disconnect(sid);
    }
});
