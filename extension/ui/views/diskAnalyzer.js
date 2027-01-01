// SPDX-License-Identifier: MIT

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {formatBytes} from '../../lib/procfs.js';
import {analyzeDisk} from '../../sources/disk.js';
import {banner, button, clear, copyButton, hbox, label, vbox} from '../widgets.js';

const COLORS = ['#3b7af7', '#21bd99', '#ed9654', '#956cec', '#e45d80', '#39adce', '#d2b03d', '#8795a7'];
const MINIMUMS = [1048576, 10485760, 1, 0];

function color(cr, index) {
    const rgb = new Gdk.RGBA();
    rgb.parse(COLORS[Math.min(index, COLORS.length - 1)]);
    Gdk.cairo_set_source_rgba(cr, rgb);
}

function dot(index) {
    const area = new Gtk.DrawingArea({content_width: 12, content_height: 12, valign: Gtk.Align.CENTER});
    area.set_draw_func((_area, cr) => {
        color(cr, index);
        cr.arc(6, 6, 5, 0, Math.PI * 2);
        cr.fill();
    });
    return area;
}

function ring(sizes, title, caption) {
    const total = sizes.reduce((a, b) => a + b, 0);
    // Draw the long tail as a single gray segment.
    if (sizes.length > COLORS.length) {
        const rest = sizes.splice(COLORS.length - 1);
        sizes.push(rest.reduce((a, b) => a + b, 0));
    }
    const area = new Gtk.DrawingArea({content_width: 196, content_height: 196});
    area.set_draw_func((_area, cr, w, h) => {
        const radius = Math.min(w, h) * 0.42;
        cr.setLineWidth(radius * 0.26);
        let start = -Math.PI / 2;
        (total ? sizes : [1]).forEach((size, index) => {
            const angle = size / (total || 1) * Math.PI * 2;
            const gap = size === total ? 0 : Math.min(0.012, angle * 0.1);
            color(cr, total ? index : COLORS.length - 1);
            cr.arc(w / 2, h / 2, radius, start + gap, start + angle - gap);
            cr.stroke();
            start += angle;
        });
    });
    const chart = new Gtk.Overlay({child: area, valign: Gtk.Align.CENTER});
    const center = vbox({spacing: 2, valign: Gtk.Align.CENTER, halign: Gtk.Align.CENTER});
    center.append(label(title, 'title-2', {xalign: 0.5}));
    center.append(label(caption, 'opsdeck-meta', {xalign: 0.5}));
    chart.add_overlay(center);
    return chart;
}

function pathLine(path, size = null) {
    const row = hbox({css_classes: ['opsdeck-usage']});
    const names = vbox({hexpand: true, spacing: 2});
    names.append(label(GLib.path_get_basename(path), 'heading', {tooltip_text: path}));
    names.append(label(GLib.path_get_dirname(path), 'opsdeck-meta', {tooltip_text: path,
        ellipsize: Pango.EllipsizeMode.MIDDLE}));
    row.append(names);
    if (size !== null)
        row.append(label(formatBytes(size), 'heading'));
    row.append(copyButton(() => path, 'Copy full path'));
    return row;
}

function scroll(child) {
    return new Gtk.ScrolledWindow({child, hexpand: true, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER});
}

export class DiskAnalyzer {
    constructor(parent, disk, closed) {
        this._disk = disk;
        this.window = new Gtk.Window({title: 'Disk Space Analyzer', transient_for: parent,
            modal: true, default_width: 710, default_height: 610});
        this.window.connect('close-request', () => {
            this._closed = true;
            this._request?.cancel();
            closed();
            return false;
        });
        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_controller, key) => {
            if (key !== Gdk.KEY_Escape)
                return false;
            this.window.close();
            return true;
        });
        this.window.add_controller(keys);
        this.window.set_titlebar(new Gtk.HeaderBar());
        const body = vbox({css_classes: ['opsdeck-view'], spacing: 14});
        this.window.child = body;
        const head = hbox();
        const identity = vbox({hexpand: true, spacing: 2});
        identity.append(label(disk.name || disk.mount || disk.device, 'title-3', {tooltip_text: disk.mount ?? null}));
        identity.append(label([disk.device, disk.fstype, disk.name && disk.mount].filter(Boolean).join(' · '),
            'opsdeck-meta', {tooltip_text: disk.mount ?? null}));
        head.append(new Gtk.Image({icon_name: 'opsdeck-drive', pixel_size: 38}));
        head.append(identity);
        head.append(label('Check duplicates', 'opsdeck-meta'));
        this._minimum = Gtk.DropDown.new_from_strings(['≥ 1 MiB', '≥ 10 MiB', 'All sizes', 'Skip']);
        this._minimum.valign = Gtk.Align.CENTER;
        this._minimum.sensitive = Boolean(disk.mount);
        this._minimum.tooltip_text = 'Minimum file size for the next duplicate check';
        head.append(this._minimum);
        this._start = button({label: 'Analyze', styleClass: 'suggested-action', sensitive: Boolean(disk.mount),
            onClick: () => this._analyze()});
        head.append(this._start);
        this._cancel = button({label: 'Cancel', onClick: () => this._request?.cancel()});
        this._cancel.visible = false;
        head.append(this._cancel);
        body.append(head);
        this._content = vbox({vexpand: true, spacing: 12});
        body.append(this._content);
        const footer = hbox();
        this._spinner = new Gtk.Spinner({visible: false});
        footer.append(this._spinner);
        this._status = label('', 'opsdeck-meta', {wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
        footer.append(this._status);
        body.append(footer);
        this._overview();
    }

    _overview() {
        clear(this._content);
        const {mount, pct, used, free, capacity, size} = this._disk;
        const card = vbox({css_classes: ['opsdeck-usage'], vexpand: true});
        const summary = vbox({spacing: 16, vexpand: true, valign: Gtk.Align.CENTER});
        if (Number.isFinite(pct)) {
            summary.append(ring([used, free], Math.round(pct) + '%', 'Used'));
            const key = hbox({halign: Gtk.Align.CENTER});
            key.append(dot(0));
            key.append(label(formatBytes(used) + ' used', 'heading'));
            key.append(dot(1));
            key.append(label(formatBytes(free) + ' available', 'heading'));
            summary.append(key);
        } else {
            summary.append(label(formatBytes(size || capacity), 'title-1', {xalign: 0.5}));
        }
        summary.append(label(mount ? 'Choose Analyze to explore folders, large files and duplicates.' :
            'Mount this disk and reopen it from System to analyze it.', '', {wrap: true, xalign: 0.5, ellipsize: 0}));
        card.append(summary);
        this._content.append(card);
        this._status.label = 'Read-only analysis stays on this disk. Duplicate checks read matching files.';
    }

    async _analyze() {
        if (this._request || !this._disk.mount)
            return;
        const request = this._request = new Gio.Cancellable();
        const minimum = MINIMUMS[this._minimum.selected];
        this._start.visible = this._minimum.sensitive = false;
        this._spinner.spinning = this._spinner.visible = this._cancel.visible = true;
        this._snapshot = this._duplicates = this._duplicateTab = null;
        this._status.label = 'Measuring folders…';
        clear(this._content);
        this._content.append(label('Measuring allocated space…', 'title-3', {vexpand: true, xalign: 0.5}));
        let error;
        try {
            await analyzeDisk(this._disk, minimum, request, ({progress, snapshot, duplicates}) => {
                if (progress)
                    this._status.label = progress.files !== undefined ? `Measured ${progress.files} files…` :
                        `Checking duplicates · ${progress.checked} of ${progress.count} files…`;
                if (snapshot) {
                    this._snapshot = snapshot;
                    this._results(minimum);
                    this._status.label = 'Checking duplicates…';
                }
                if (duplicates)
                    this._duplicates = duplicates;
            });
        } catch (e) {
            error = e.message;
        }
        this._request = null;
        if (this._closed)
            return;
        this._start.visible = this._minimum.sensitive = true;
        this._spinner.spinning = this._spinner.visible = this._cancel.visible = false;
        if (!this._snapshot)
            this._overview();
        else if (this._duplicates)
            this._duplicateTab.sensitive = true;
        const status = [];
        if (this._snapshot) {
            const {count, skipped} = this._snapshot;
            status.push(`${count.toLocaleString()} files measured`);
            if (skipped)
                status.push(`${skipped} entries skipped`);
        }
        if (request.is_cancelled())
            status.push('Analysis canceled');
        else if (error)
            status.push(error);
        this._status.label = status.join(' · ');
    }

    _results(minimum) {
        clear(this._content);
        const tabs = hbox({spacing: 0, css_classes: ['linked'], halign: Gtk.Align.CENTER});
        const panel = vbox({vexpand: true, spacing: 10});
        const addTab = (name, show) => {
            const tab = new Gtk.ToggleButton({label: name});
            if (tabs.get_first_child())
                tab.group = tabs.get_first_child();
            tab.connect('toggled', () => {
                if (tab.active) {
                    clear(panel);
                    show();
                }
            });
            tabs.append(tab);
            return tab;
        };
        this._folder = this._disk.mount;
        addTab('Folders', () => this._showFolder(panel)).active = true;
        addTab('Large Files', () => {
            const {files} = this._snapshot;
            panel.append(label(files.length ? `Largest files by space on disk · ${files.length} shown` : 'No files using disk space',
                'heading'));
            const list = vbox();
            for (const [size, path] of files)
                list.append(pathLine(path, size));
            panel.append(scroll(list));
        });
        if (minimum) {
            this._duplicateTab = addTab('Duplicates', () => this._showDuplicates(panel));
            this._duplicateTab.sensitive = false;
        }
        this._content.append(tabs);
        this._content.append(panel);
    }

    _showFolder(panel) {
        const path = this._folder;
        const navigate = target => {
            this._folder = target;
            clear(panel);
            this._showFolder(panel);
        };
        const bar = hbox();
        bar.append(button({iconName: 'go-up-symbolic', accessibleName: 'Parent folder',
            sensitive: path !== this._disk.mount, onClick: () => navigate(GLib.path_get_dirname(path))}));
        bar.append(label(path, 'heading', {hexpand: true, tooltip_text: path, ellipsize: Pango.EllipsizeMode.MIDDLE}));
        bar.append(copyButton(() => path, 'Copy folder path'));
        panel.append(bar);
        const {folders} = this._snapshot;
        const [, total, direct] = folders.find(([p]) => p === path);
        const rows = folders.filter(([p]) => p !== path && GLib.path_get_dirname(p) === path)
            .map(([p, size]) => ({path: p, name: GLib.path_get_basename(p), size}));
        const other = total - direct - rows.reduce((sum, row) => sum + row.size, 0);
        if (direct)
            rows.push({name: 'Files here', size: direct});
        if (other > 0)
            rows.push({name: 'Other folders', size: other});
        rows.sort((a, b) => b.size - a.size);
        const split = hbox({spacing: 16, vexpand: true});
        split.append(ring(rows.map(row => row.size), formatBytes(total), 'On disk'));
        const list = vbox({spacing: 4});
        if (!rows.length)
            list.append(label('No file space measured', 'opsdeck-meta'));
        // Avoid building thousands of GTK widgets for a wide folder.
        let shown = 0;
        const more = new Gtk.Button({label: 'Show more folders'});
        const appendPage = () => {
            const end = Math.min(shown + 100, rows.length);
            for (; shown < end; shown++)
                list.append(this._folderRow(rows[shown], shown, total, navigate));
            if (shown < rows.length)
                list.append(more);
        };
        more.connect('clicked', () => {
            list.remove(more);
            appendPage();
        });
        appendPage();
        split.append(scroll(list));
        panel.append(split);
    }

    _folderRow(row, i, total, navigate) {
        const line = hbox({spacing: 10});
        line.append(dot(i));
        line.append(label(row.name, row.path ? 'heading' : 'opsdeck-meta', {hexpand: true, tooltip_text: row.name}));
        line.append(label(formatBytes(row.size)));
        line.append(label((100 * row.size / total).toFixed(1) + '%', 'opsdeck-meta', {width_chars: 7, xalign: 1}));
        line.append(new Gtk.Image({icon_name: row.path ? 'go-next-symbolic' : null, pixel_size: 16}));
        if (row.path) {
            const open = new Gtk.Button({child: line, css_classes: ['opsdeck-usage', 'disk-entry']});
            open.connect('clicked', () => navigate(row.path));
            return open;
        }
        line.add_css_class('disk-entry');
        return line;
    }

    _showDuplicates(panel) {
        const {groups, minimum, errors, omitted} = this._duplicates;
        const filter = minimum === 1 ? 'all sizes' : '≥ ' + formatBytes(minimum, 0);
        panel.append(label((groups.length ? 'Identical files' : 'No duplicates found') + ' · ' + filter, 'heading'));
        if (errors || omitted)
            panel.append(banner(`${errors} files unreadable or changed · ${omitted} over the candidate limit`));
        const list = vbox();
        for (const [extra, size, count, paths] of groups) {
            const box = vbox({css_classes: ['opsdeck-usage']});
            const details = vbox();
            const expand = new Gtk.Expander({child: details,
                label: `${count} copies × ${formatBytes(size)} · ${formatBytes(extra)} extra`});
            expand.connect('notify::expanded', () => {
                if (!expand.expanded || details.get_first_child())
                    return;
                for (const path of paths)
                    details.append(pathLine(path));
                if (paths.length < count)
                    details.append(label(`… ${count - paths.length} more copies`, 'opsdeck-meta'));
            });
            box.append(expand);
            list.append(box);
        }
        panel.append(scroll(list));
    }
}
