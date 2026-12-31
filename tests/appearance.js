// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {AppearanceSource} from '../extension/sources/appearance.js';

if (GLib.getenv('GSETTINGS_BACKEND') !== 'memory')
    throw new Error('Tests require an isolated GSettings backend.');

function check(ok, message) {
    if (!ok)
        throw new Error(message);
}

const src = new AppearanceSource();
src.configure(Gio.SettingsSchemaSource.get_default());
src.entries = [{name: 'Moon', kinds: ['icon-theme', 'cursor-theme'], user: true},
    {name: 'Base', kinds: ['cursor-theme', 'icon-theme'], user: false}];
const before = src.snapshot();
src.validate(before);
const patch = src.write({'cursor-size': 48, 'icon-theme': 'Moon', 'cursor-theme': 'Moon'});
check(src.get('cursor-size') === 48 && src.get('icon-theme') === 'Moon', 'Settings not applied');
const fallback = src.fallback(src.entries[0]);
check(fallback['icon-theme'] === 'Base' && fallback['cursor-theme'] === 'Base', 'Incomplete fallback');
src.write(patch);
check(JSON.stringify(src.snapshot()) === JSON.stringify(before), 'Undo failed');
for (const invalid of [{'unknown': 'text'}, {'cursor-size': 0}, {'cursor-size': 9.5}, {'color-scheme': 'red'},
    {'icon-theme': '../tmp'}, {'text-scaling-factor': 3000}, {'picture-uri': 'https://example.org/picture'}]) {
    let rejected = false;
    try {
        src.validate(invalid);
    } catch {
        rejected = true;
    }
    check(rejected, 'Accepted ' + JSON.stringify(invalid));
}
try {
    src.write({'cursor-size': 64, 'gtk-theme': 'Missing'});
} catch {
    // A missing theme must abort the entire batch.
}
check(src.get('cursor-size') === before['cursor-size'], 'Partial write on failed restore');
print('✓ Appearance validation, multi-component fallback, undo and atomic preflight');
