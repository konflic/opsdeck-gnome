// SPDX-License-Identifier: MIT

import Gdk from 'gi://Gdk?version=4.0';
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
        this.window = new Gtk.ApplicationWindow({application: parent.application, icon_name: parent.icon_name,
            title: `${disk.name || disk.mount || disk.device} · Disk Space Analyzer`,
            default_width: 840, default_height: 650});
        this.window.connect('close-request', () => {
            this._disconnect();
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
        this.window.set_titlebar(new Gtk.HeaderBar({decoration_layout: ':minimize,maximize,close'}));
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
        this._cancel = button({label: 'Cancel', onClick: () => {
            if (this._snapshot)
                this._worker.send({stop: true});
            else
                this._reset('Analysis canceled');
        }});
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

    _disconnect() {
        const worker = this._worker;
        this._worker = null;
        worker?.close();
    }

    _busy(active) {
        this._start.visible = this._minimum.sensitive = !active;
        this._spinner.spinning = this._spinner.visible = this._cancel.visible = active;
        this._cancel.label = 'Cancel';
    }

    _reset(message) {
        this._disconnect();
        this._snapshot = this._duplicates = this._duplicateTab = this._trail = this._folderPanel = null;
        this._busy(false);
        this._overview();
        this._status.label = message;
    }

    _analyze() {
        if (!this._start.visible || !this._disk.mount)
            return;
        this._reset('Measuring folders…');
        this._busy(true);
        clear(this._content);
        this._content.append(label('Measuring allocated space…', 'title-3', {vexpand: true, xalign: 0.5}));
        const minimum = MINIMUMS[this._minimum.selected];
        try {
            this._worker = analyzeDisk(this._disk, minimum, msg => this._receive(msg, minimum), () => {
                if (this._worker)
                    this._reset('Disk analysis stopped unexpectedly.');
            });
        } catch (e) {
            this._reset(e.message);
        }
    }

    _receive({error, progress, snapshot, duplicates, stopped, page}, minimum) {
        if (error)
            return this._reset(error);
        if (progress) {
            if (progress.files !== undefined) {
                this._status.label = `Measured ${progress.files.toLocaleString()} files…`;
                clear(this._content);
                this._content.append(label('Largest files found so far', 'heading'));
                const list = vbox();
                for (const [size, path] of progress.largest)
                    list.append(pathLine(path, size));
                this._content.append(scroll(list));
            } else {
                this._status.label = `Checking duplicates · ${progress.checked} of ${progress.count} files…`;
            }
            return;
        }
        if (page) {
            const current = this._trail.at(-1);
            if (page.folder === current.folder && page.start === current.start) {
                current.page = page;
                if (this._folderPanel)
                    this._showFolder();
            }
            return;
        }
        if (snapshot) {
            this._snapshot = snapshot;
            this._trail = [{path: this._disk.mount, folder: snapshot.page.folder, start: 0, page: snapshot.page}];
            this._results(minimum);
            if (minimum) {
                this._status.label = 'Checking duplicates…';
                this._cancel.label = 'Stop duplicate check';
                return;
            }
        }
        if (duplicates) {
            this._duplicates = duplicates;
            this._duplicateTab.sensitive = true;
        }
        if (stopped)
            this._duplicateTab.visible = false;
        this._busy(false);
        const {count, skipped} = this._snapshot;
        this._status.label = [`${count.toLocaleString()} files measured`,
            skipped && `${skipped} entries skipped`, stopped && 'Duplicate check stopped'].filter(Boolean).join(' · ');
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
                    this._folderPanel = null;
                    clear(panel);
                    show();
                }
            });
            tabs.append(tab);
            return tab;
        };
        addTab('Files & Folders', () => {
            this._folderPanel = panel;
            this._showFolder();
        }).active = true;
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

    _showFolder() {
        const panel = this._folderPanel;
        clear(panel);
        const current = this._trail.at(-1);
        const {path, folder, start, page} = current;
        if (!page) {
            panel.append(label('Loading list…', 'opsdeck-meta'));
            this._worker.send({folder, start});
            return;
        }
        const {total, rows, count} = page;
        const bar = hbox();
        bar.append(button({iconName: 'go-up-symbolic', accessibleName: 'Parent folder',
            sensitive: this._trail.length > 1, onClick: () => {
                this._trail.pop();
                this._showFolder();
            }}));
        bar.append(label(path, 'heading', {hexpand: true, tooltip_text: path, ellipsize: Pango.EllipsizeMode.MIDDLE}));
        bar.append(copyButton(() => path, 'Copy folder path'));
        const jump = offset => {
            current.start = offset;
            current.page = null;
            this._showFolder();
        };
        const end = start + rows.length;
        if (start || end < count) {
            bar.append(label(`${start + 1}–${end} of ${count.toLocaleString()}`, 'opsdeck-meta'));
            bar.append(button({iconName: 'go-previous-symbolic', accessibleName: 'Previous page',
                sensitive: start > 0, onClick: () => jump(start - current.pageSize)}));
            bar.append(button({iconName: 'go-next-symbolic', accessibleName: 'Next page',
                sensitive: end < count, onClick: () => jump(end)}));
        }
        panel.append(bar);
        if (!count) {
            panel.append(label('No files or folders to show', 'opsdeck-meta', {xalign: 0.5, vexpand: true}));
            return;
        }
        if (!start) {
            current.pageSize = rows.length;
            current.sizes = rows.map(([, size]) => size);
            current.sizes.push(total - current.sizes.reduce((a, b) => a + b, 0));
        }
        const split = hbox({spacing: 18, vexpand: true});
        const list = vbox({spacing: 0, css_classes: ['opsdeck-row']});
        const heading = hbox({css_classes: ['disk-columns']});
        heading.append(label('Name', 'heading', {hexpand: true}));
        heading.append(label('Size on disk ↓', 'heading', {width_chars: 14, xalign: 1}));
        heading.append(label('Share', 'heading', {width_chars: 7, xalign: 1}));
        list.append(heading);
        list.append(new Gtk.Separator());
        const entries = vbox({spacing: 0});
        for (const [i, [name, size, child]] of rows.entries()) {
            const target = GLib.build_filenamev([path, name]);
            const line = hbox();
            line.append(dot(start + i));
            line.append(new Gtk.Image({icon_name: child === null ? 'text-x-generic-symbolic' : 'folder-symbolic'}));
            line.append(label(name, child === null ? '' : 'heading', {hexpand: true, tooltip_text: target,
                ellipsize: Pango.EllipsizeMode.MIDDLE}));
            line.append(label(formatBytes(size), 'numeric', {width_chars: 14, xalign: 1}));
            const share = total ? size * 100 / total : 0;
            line.append(label(share.toFixed(1) + '%', 'opsdeck-meta', {width_chars: 7, xalign: 1}));
            if (child === null) {
                line.add_css_class('disk-entry');
                line.append(copyButton(() => target, 'Copy full path'));
                entries.append(line);
            } else {
                line.append(new Gtk.Image({icon_name: 'go-next-symbolic', width_request: 34}));
                const open = new Gtk.Button({child: line, css_classes: ['flat', 'disk-entry']});
                open.connect('clicked', () => {
                    this._trail.push({path: target, folder: child, start: 0});
                    this._showFolder();
                });
                entries.append(open);
            }
        }
        list.append(scroll(entries));
        split.append(list);
        const chart = vbox({valign: Gtk.Align.CENTER});
        chart.append(ring([...current.sizes], formatBytes(total), 'On disk'));
        chart.append(label(`${count.toLocaleString()} ${count === 1 ? 'item' : 'items'}`, 'opsdeck-meta', {xalign: 0.5}));
        split.append(chart);
        panel.append(split);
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
