// SPDX-License-Identifier: MIT
// Render at actual panel size so broken or symbolic SVG assets fail before install.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';

const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('extension/icons');
const entries = icons.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
let count = 0;
for (let entry = entries.next_file(null); entry; entry = entries.next_file(null)) {
    const name = entry.get_name();
    if (!name.endsWith('.svg'))
        continue;
    const icon = GdkPixbuf.Pixbuf.new_from_file_at_scale(icons.get_child(name).get_path(), 14, 14, true);
    const pixels = icon.get_pixels();
    let colored = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        const [r, g, b, a] = pixels.subarray(i, i + 4);
        if (a > 128 && Math.max(r, g, b) - Math.min(r, g, b) > 40)
            colored++;
    }
    if (!icon.has_alpha || colored < 10 || name.endsWith('-symbolic.svg'))
        throw new Error(`Expected color artwork at panel size for ${name}`);
    count++;
}
entries.close(null);
if (!count)
    throw new Error('No icons found');
print(`✓ ${count} full-color icons rendered at 14 px`);
