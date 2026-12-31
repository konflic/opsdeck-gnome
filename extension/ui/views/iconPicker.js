// SPDX-License-Identifier: MIT
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {button, chip, clear, hbox, label, vbox} from '../widgets.js';

const SAMPLES = [
    ['Folder', 'folder'], ['Document', 'text-x-generic'], ['Photos', 'folder-pictures'],
    ['Downloads', 'folder-download'], ['Home', 'user-home'], ['Music', 'folder-music'],
    ['Videos', 'folder-videos'], ['Trash', 'user-trash'], ['Image', 'image-x-generic'],
    ['Archive', 'application-x-archive', 'package-x-generic'], ['PDF', 'application-pdf'],
    ['Drive', 'drive-harddisk'], ['Files', 'org.gnome.Nautilus', 'system-file-manager'],
    ['Browser', 'firefox', 'web-browser'], ['Terminal', 'utilities-terminal', 'org.gnome.Terminal'],
    ['Settings', 'org.gnome.Settings', 'preferences-system'],
];

function sample(icons, names, size) {
    const name = names.find(n => icons.has_icon(n));
    if (!name)
        return null;
    return {paintable: icons.lookup_icon(name, null, size, 1, Gtk.TextDirection.NONE, 0),
        pixel_size: size, tooltip_text: name};
}

// Load one theme per main-loop turn so large collections don't stall the picker.
// Only retain the four small paintables, never the theme or its widgets.
export class IconPreviews {
    constructor(scope) {
        this._scope = scope;
        this._cache = new Map();
        this._queue = [];
    }

    clear() {
        this._timer = this._scope.clear(this._timer);
        this._queue = [];
        this._cache.clear();
    }

    strip(name) {
        const box = hbox({spacing: 5, height_request: 26, width_request: 119});
        if (this._cache.has(name))
            this._fill(box, name);
        else {
            this._queue.push({box, name});
            this._schedule();
        }
        return box;
    }

    _schedule() {
        if (this._timer || !this._queue.length)
            return;
        this._timer = this._scope.timeout(1, () => {
            this._timer = 0;
            while (this._queue.length) {
                const {box, name} = this._queue.shift();
                if (box.get_root()) {
                    this._fill(box, name);
                    break;
                }
            }
            this._schedule();
        });
    }

    _fill(box, name) {
        if (!this._cache.has(name)) {
            const icons = new Gtk.IconTheme({theme_name: name});
            this._cache.set(name, [0, 1, 8, 14].map(i => sample(icons, SAMPLES[i].slice(1), 26)).filter(Boolean));
        }
        for (const props of this._cache.get(name))
            box.append(new Gtk.Image(props));
    }
}

export class IconPicker {
    constructor(parent, source, previews, selected, done) {
        this._source = source;
        this._previews = previews;
        this._selected = selected;
        this.window = new Gtk.Window({title: 'Icon themes', transient_for: parent, modal: true,
            default_width: 740, default_height: 540});
        this.window.connect('close-request', () => {
            done(this._applyName);
            return false;
        });
        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_controller, key) => {
            if (key !== Gdk.KEY_Escape)
                return false;
            this.close();
            return true;
        });
        this.window.add_controller(keys);
        const header = new Gtk.HeaderBar({show_title_buttons: false});
        header.pack_start(button({label: 'Cancel', onClick: () => this.close()}));
        this._apply = button({label: 'Apply icons', styleClass: 'suggested-action', onClick: () => {
            this._applyName = this._selected;
            this.close();
        }});
        header.pack_end(this._apply);
        this.window.set_titlebar(header);

        const body = hbox({spacing: 0});
        this.window.child = body;
        const sidebar = vbox({css_classes: ['rail'], width_request: 218});
        this._search = new Gtk.SearchEntry({placeholder_text: 'Search icon themes'});
        sidebar.append(this._search);
        this._list = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.SINGLE, css_classes: ['navigation-sidebar']});
        sidebar.append(new Gtk.ScrolledWindow({child: this._list, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER}));
        body.append(sidebar);
        body.append(new Gtk.Separator({orientation: Gtk.Orientation.VERTICAL}));
        this._preview = vbox({css_classes: ['opsdeck-view'], spacing: 16});
        body.append(new Gtk.ScrolledWindow({child: this._preview, hexpand: true, vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER}));
        this._list.connect('row-selected', (_list, row) => {
            if (row)
                this._show(row._themeName);
        });
        this._search.connect('search-changed', () => this.refresh());
        this.refresh();
        this.window.present();
    }

    close() {
        this.window.close();
    }

    refresh() {
        const query = this._search.text.toLowerCase().trim();
        const active = this._source.get('icon-theme');
        const names = this._source.choices('icon-theme').filter(name => name.toLowerCase().includes(query));
        const activeIndex = names.indexOf(active);
        if (activeIndex > 0)
            names.unshift(...names.splice(activeIndex, 1));
        const first = names.includes(this._selected) ? this._selected : names[0];
        while (this._list.get_first_child())
            this._list.remove(this._list.get_first_child());
        let target;
        for (const name of names) {
            const box = vbox({spacing: 5, margin_top: 5, margin_bottom: 5});
            const heading = hbox();
            heading.append(label(name, 'heading', {hexpand: true, tooltip_text: name}));
            if (name === active)
                heading.append(new Gtk.Image({icon_name: 'object-select-symbolic', tooltip_text: 'Current theme'}));
            box.append(heading);
            box.append(this._previews.strip(name));
            const row = new Gtk.ListBoxRow({child: box});
            row._themeName = name;
            this._list.append(row);
            if (name === first)
                target = row;
        }
        if (target) {
            this._list.select_row(target);
            if (!query)
                target.grab_focus();
        } else {
            this._apply.sensitive = false;
            clear(this._preview);
            this._preview.append(label('No matching icon themes', 'heading'));
        }
    }

    _show(name) {
        this._selected = name;
        const active = name === this._source.get('icon-theme');
        this._apply.sensitive = !active && this._source.available('icon-theme');
        clear(this._preview);
        const heading = hbox();
        heading.append(label(name, 'title-2', {hexpand: true, tooltip_text: name}));
        if (active)
            heading.append(chip('Current'));
        this._preview.append(heading);
        const grid = new Gtk.Grid({column_homogeneous: true, column_spacing: 4, row_spacing: 20,
            hexpand: true, css_classes: ['opsdeck-usage']});
        const icons = new Gtk.IconTheme({theme_name: name});
        SAMPLES.forEach(([title, ...names], i) => {
            const item = vbox();
            const props = sample(icons, names, 52);
            item.append(props ? new Gtk.Image(props) : label('—', 'dim-label', {xalign: 0.5, height_request: 52}));
            item.append(label(title, 'opsdeck-meta', {xalign: 0.5}));
            grid.attach(item, i % 4, Math.floor(i / 4), 1, 1);
        });
        this._preview.append(grid);
        this._preview.append(label('Samples include inherited icons. A dash means no matching icon was found.',
            'opsdeck-meta', {wrap: true, ellipsize: 0}));
    }
}
