// SPDX-License-Identifier: MIT

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Limit the override to panel calendars. Never change the system locale or
// GNOME's own calendar preference.
export class PanelCalendars {
    constructor(settings) {
        this._settings = settings;
        this._calendars = new Map();
        this._overrides = new InjectionManager();
        this._signal = settings.connect('changed::week-starts-on-monday', () => {
            for (const calendar of this._calendars.keys())
                this._apply(calendar, settings.get_boolean('week-starts-on-monday'));
        });
    }

    sync(panels) {
        const current = new Set([Main.panel, ...panels.values()].map(panel => panel.statusArea?.dateMenu?._calendar));
        for (const calendar of this._calendars.keys()) {
            if (!current.has(calendar))
                this._remove(calendar);
        }
        for (const calendar of current) {
            if (this._calendars.has(calendar) || typeof calendar?._onSettingsChange !== 'function' ||
                !Number.isInteger(calendar._weekStart))
                continue;
            const destroyId = calendar.connect('destroy', () => {
                this._overrides.restoreMethod(calendar, '_getWeekStartDay');
                this._calendars.delete(calendar);
            });
            this._calendars.set(calendar, {destroyId, original: null});
            this._apply(calendar, this._settings.get_boolean('week-starts-on-monday'));
        }
    }

    _apply(calendar, enabled) {
        const state = this._calendars.get(calendar);
        if (enabled === (state.original !== null))
            return;
        // Shell 46 uses the field directly. Shell 50 rereads the weekday
        // through a getter whenever calendar settings change.
        if (enabled) {
            state.original = calendar._weekStart;
            if (typeof calendar._getWeekStartDay === 'function')
                this._overrides.overrideMethod(calendar, '_getWeekStartDay', () => () => 1);
            calendar._weekStart = 1;
        } else {
            this._overrides.restoreMethod(calendar, '_getWeekStartDay');
            calendar._weekStart = state.original;
            state.original = null;
        }
        calendar._onSettingsChange();
    }

    _remove(calendar) {
        calendar.disconnect(this._calendars.get(calendar).destroyId);
        this._apply(calendar, false);
        this._calendars.delete(calendar);
    }

    destroy() {
        this._settings.disconnect(this._signal);
        for (const calendar of this._calendars.keys())
            this._remove(calendar);
    }
}
