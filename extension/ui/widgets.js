// SPDX-License-Identifier: MIT

import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

const classes = s => s.split(' ').filter(Boolean);

export function vbox(props = {}) {
    return new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6, ...props});
}

export function hbox(props = {}) {
    return new Gtk.Box({spacing: 8, ...props});
}

export function clear(box) {
    // Removing a focused child makes GTK focus a sibling and animate the
    // viewport back to it. Release only focus inside the part being replaced.
    const root = box.get_root();
    if (root?.get_focus()?.is_ancestor(box))
        root.set_focus(null);
    while (box.get_first_child())
        box.remove(box.get_first_child());
}

export function label(text, styleClass = '', props = {}) {
    return new Gtk.Label({label: String(text), xalign: 0, valign: Gtk.Align.CENTER,
        css_classes: classes(styleClass), ellipsize: Pango.EllipsizeMode.END, ...props});
}

export function button({label: text, iconName, styleClass = 'opsdeck-button',
    accessibleName, sensitive = true, onClick}) {
    const b = new Gtk.Button({sensitive, valign: Gtk.Align.CENTER, css_classes: classes(styleClass),
        tooltip_text: accessibleName ?? null});
    if (iconName)
        b.icon_name = iconName;
    else
        b.label = text;
    b.connect('clicked', () => onClick());
    return b;
}

export function colorButton(change) {
    const widget = new Gtk.ColorButton({use_alpha: false, valign: Gtk.Align.CENTER});
    widget.connect('color-set', () => {
        const c = widget.rgba;
        change('#' + [c.red, c.green, c.blue].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join(''));
    });
    return widget;
}

export function chip(text, variant = '') {
    return label(text, `opsdeck-chip opsdeck-chip-${variant}`);
}

export function card(title, value = '', level = null) {
    const box = vbox({css_classes: ['card', 'opsdeck-usage'], hexpand: true});
    const head = hbox({hexpand: true});
    head.append(label(title, 'heading', {hexpand: true}));
    if (value)
        head.append(label(value, `heading opsdeck-level-${level}`));
    box.append(head);
    return box;
}

export function usageBar(pct, level) {
    return new Gtk.ProgressBar({fraction: Math.min(1, Math.max(0, pct / 100)), hexpand: true,
        css_classes: [`opsdeck-level-${level}`]});
}

export function emptyState({iconName, title, hint, actionLabel, onAction, variant = ''}) {
    const box = vbox({hexpand: true, margin_top: 40, spacing: 12});
    box.append(iconName
        ? new Gtk.Image({icon_name: iconName, pixel_size: 38})
        : new Gtk.Spinner({spinning: true, halign: Gtk.Align.CENTER, width_request: 38, height_request: 38}));
    box.append(label(title, 'title-3', {xalign: 0.5, wrap: true, ellipsize: Pango.EllipsizeMode.NONE}));
    if (hint)
        box.append(label(hint, variant === 'error' ? 'error' : 'dim-label', {xalign: 0.5, wrap: true,
            ellipsize: Pango.EllipsizeMode.NONE}));
    if (actionLabel) {
        const action = button({label: actionLabel, onClick: onAction});
        action.halign = Gtk.Align.CENTER;
        box.append(action);
    }
    return box;
}

export function banner(text) {
    return label(text, 'warning', {wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
}

export function copyButton(getText, accessibleName, text = null) {
    return button({label: text, iconName: text ? null : 'opsdeck-copy',
        styleClass: text ? 'opsdeck-button' : 'flat', accessibleName,
        onClick: () => Gdk.Display.get_default().get_clipboard().set(getText())});
}

export function sparkline(series, {max = null} = {}) {
    const area = new Gtk.DrawingArea({content_height: 46, hexpand: true});
    const peak = Math.max(max ?? 0, ...series.flat(), 1e-9);
    area.set_draw_func((_area, cr, w, h) => {
        series.forEach((values, i) => {
            if (values.length < 2)
                return;
            const rgb = i ? [0.94, 0.55, 0.14] : [0.2, 0.56, 0.93];
            const x = k => (k / (values.length - 1)) * w;
            const y = v => h - 1 - (Math.min(v, peak) / peak) * (h - 2);
            cr.moveTo(0, y(values[0]));
            for (let k = 1; k < values.length; k++)
                cr.lineTo(x(k), y(values[k]));
            cr.setSourceRGB(...rgb);
            cr.setLineWidth(2);
            cr.strokePreserve();
            cr.lineTo(w, h);
            cr.lineTo(0, h);
            cr.closePath();
            cr.setSourceRGBA(...rgb, 0.13);
            cr.fill();
        });
    });
    return area;
}

export function coreStrip(percents) {
    const area = new Gtk.DrawingArea({content_height: 20, hexpand: true});
    area.set_draw_func((_area, cr, w, h) => {
        const step = Math.min(11, w / percents.length);
        percents.forEach((pct, i) => {
            cr.setSourceRGB(...(pct > 90 ? [0.9, 0.2, 0.2] : pct > 70 ? [0.95, 0.65, 0.1] : [0.2, 0.73, 0.5]));
            const height = Math.max(2, h * pct / 100);
            cr.rectangle(i * step, h - height, Math.max(1, step - 2), height);
            cr.fill();
        });
    });
    return area;
}
