// SPDX-License-Identifier: MIT
// Generate the hicolor app icon set from the two SVG masters.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const app = 'io.github.konflic.OpsDeck';
const sizes = [16, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 512];
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = root.resolve_relative_path('extension/icons');
const color = source.get_child(`${app}.svg`);
const compact = source.get_child('opsdeck-compact.svg');
const [action, target] = ARGV;
if (!target || !['install', 'uninstall'].includes(action))
    throw new Error('Usage: gjs -m scripts/icons.js install|uninstall DATA_HOME');

function asset(path, write) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([target, path]));
    if (action === 'uninstall') {
        if (file.query_exists(null))
            file.delete(null);
        return;
    }
    if (GLib.mkdir_with_parents(file.get_parent().get_path(), 0o755) !== 0)
        throw new Error(`Cannot create ${file.get_parent().get_path()}`);
    write(file);
}

function copy(sourceFile) {
    return dest => sourceFile.copy(dest, Gio.FileCopyFlags.OVERWRITE, null, null);
}

asset(`applications/${app}.desktop`, copy(root.resolve_relative_path(`scripts/${app}.desktop`)));
asset(`icons/hicolor/scalable/apps/${app}.svg`, copy(color));
// Retire the old app-specific symbolic fallback on upgrade.
const legacy = Gio.File.new_for_path(target).resolve_relative_path(`icons/hicolor/symbolic/apps/${app}-symbolic.svg`);
if (legacy.query_exists(null))
    legacy.delete(null);
for (const size of sizes) {
    asset(`icons/hicolor/${size}x${size}/apps/${app}.png`, file => {
        const master = size <= 24 ? compact : color;
        const image = GdkPixbuf.Pixbuf.new_from_file_at_scale(master.get_path(), size, size, true);
        image.savev(file.get_path(), 'png', [], []);
    });
}
