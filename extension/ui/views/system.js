// SPDX-License-Identifier: MIT
//
// Local host metrics, laid out like Termix's Host Metrics widgets:
// CPU, memory, GPU, network and disks.

import Gtk from 'gi://Gtk?version=4.0';

import {formatDuration, usageLevel} from '../../lib/format.js';
import {formatBytes, formatRate} from '../../lib/procfs.js';
import {card, coreStrip, hbox, label, sparkline, usageBar, vbox} from '../widgets.js';
import {SourceView} from './base.js';
import {DiskAnalyzer} from './diskAnalyzer.js';

const pct = v => `${Math.round(v)}%`;

export class SystemView extends SourceView {
    constructor(ctx) {
        super(ctx, 'system');
        this.windows = new Map();
    }

    showToolbar() {
        return false;
    }

    open(disk) {
        const key = JSON.stringify([disk.device, disk.mount]);
        if (!this.windows.has(key)) {
            const analyzer = new DiskAnalyzer(this.ctx.window, disk, () => {
                this.windows.delete(key);
                if (!this.windows.size && !this.ctx.window.visible)
                    this.ctx.window.close();
            });
            this.windows.set(key, analyzer);
        }
        this.windows.get(key).window.present();
    }

    closeAll() {
        for (const analyzer of this.windows.values())
            analyzer.window.close();
    }

    build(list, d) {
        const details = this.ctx.hub.state.system.details;
        const [l1, l5, l15] = d.load;

        list.append(label(`${d.hostname} · Linux ${d.kernel} · up ${formatDuration(d.uptime * 1000)} · ` +
            `load ${l1.toFixed(2)} ${l5.toFixed(2)} ${l15.toFixed(2)}`, 'opsdeck-note'));

        // CPU
        const cpu = card('CPU', pct(d.cpu.total), usageLevel(d.cpu.total));
        cpu.append(label([`${d.cpu.cores.length} threads`,
            d.cpuTemp !== null && `${d.cpuTemp} °C`].filter(Boolean).join(' · '), 'opsdeck-meta'));
        cpu.append(sparkline([d.history.cpu], {max: 100}));
        cpu.append(coreStrip(d.cpu.cores));
        list.append(cpu);

        // Memory
        const mem = card('Memory', pct(d.memPct), usageLevel(d.memPct));
        mem.append(usageBar(d.memPct, usageLevel(d.memPct)));
        mem.append(label(`${formatBytes(d.mem.used)} of ${formatBytes(d.mem.total)}` +
            (d.mem.swapTotal ? ` · swap ${formatBytes(d.mem.swapUsed)} of ${formatBytes(d.mem.swapTotal)}` : ''),
        'opsdeck-meta'));
        list.append(mem);

        // GPU(s)
        for (const g of details?.gpus ?? [])
            list.append(this._gpuCard(g));

        // Network
        const rx = d.net.reduce((a, n) => a + n.rx, 0);
        const tx = d.net.reduce((a, n) => a + n.tx, 0);
        const net = card('Network', `↓ ${formatRate(rx)}  ↑ ${formatRate(tx)}`);
        net.append(sparkline([d.history.rx, d.history.tx]));
        for (const n of d.net.filter(i => i.rx + i.tx > 0).slice(0, 4))
            net.append(label(`${n.name}  ↓ ${formatRate(n.rx)}  ↑ ${formatRate(n.tx)}`, 'opsdeck-meta'));
        list.append(net);

        if (!details) {
            list.append(label('Reading disks and GPUs…', 'opsdeck-note'));
            return;
        }

        this.heading(list, 'Disks');
        if (!details.disks.length) {
            list.append(label('No disks available', 'opsdeck-meta'));
            return;
        }
        const disks = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, homogeneous: true,
            min_children_per_line: 1, column_spacing: 10, row_spacing: 10, halign: Gtk.Align.START,
            css_classes: ['opsdeck-disks']});
        for (const disk of details.disks) {
            const {kind, model, capacity, device, fstype, mount} = disk;
            const description = [kind, model, capacity && formatBytes(capacity), device, fstype, mount].filter(Boolean);
            const open = new Gtk.Button({child: this._diskTile(disk), css_classes: ['flat', 'opsdeck-disk-button'],
                tooltip_text: `Open disk analyzer · ${description.join(' · ')}`});
            open.connect('clicked', () => this.open(disk));
            disks.append(open);
        }
        list.append(disks);
    }

    _diskTile({mount, device, fstype, pct: percent, used, free, size, kind, name, capacity, readOnly}) {
        const tile = vbox({spacing: 4, css_classes: ['card', 'opsdeck-disk'],
            halign: Gtk.Align.START, valign: Gtk.Align.START});
        const head = hbox();
        head.append(label(name || mount || device, 'opsdeck-row-title', {hexpand: true, max_width_chars: 12}));
        const usageKnown = mount && !readOnly && Number.isFinite(percent);
        if (usageKnown)
            head.append(label(pct(percent), `heading opsdeck-level-${usageLevel(percent)}`));
        else if (kind)
            head.append(label(kind, 'heading'));
        tile.append(head);
        const info = [usageKnown && kind, device, fstype].filter(Boolean);
        tile.append(label(info.join(' · '), 'opsdeck-meta', {max_width_chars: 22}));
        if (!usageKnown) {
            tile.append(new Gtk.Image({icon_name: 'opsdeck-drive', pixel_size: 52, vexpand: true}));
            const status = readOnly ? `Read-only · ${formatBytes(size)}` : 'Usage unavailable';
            tile.append(label(mount ? status : 'Not mounted', 'opsdeck-meta'));
            tile.append(label(capacity ? `Drive · ${formatBytes(capacity)}` : 'Read-only filesystem', 'heading'));
            return tile;
        }
        const pie = new Gtk.DrawingArea({content_width: 82, content_height: 82, vexpand: true});
        pie.set_draw_func((_area, cr, width, height) => {
            const start = -Math.PI / 2;
            const split = start + Math.PI * 2 * percent / 100;
            const radius = Math.min(width, height) / 2 - 1;
            cr.translate(width / 2, height / 2);
            cr.setSourceRGB(0.13, 0.77, 0.63);
            cr.arc(0, 0, radius, 0, 2 * Math.PI);
            cr.fill();
            cr.moveTo(0, 0);
            cr.setSourceRGB(0.23, 0.48, 0.97);
            cr.arc(0, 0, radius, start, split);
            cr.fill();
        });
        tile.append(pie);
        for (const [title, color, bytes] of [['Used', 'disk-used', used], ['Available', 'disk-free', free]]) {
            const line = hbox({spacing: 5});
            line.append(label('●', color));
            line.append(label(title, 'opsdeck-meta', {hexpand: true}));
            line.append(label(formatBytes(bytes), 'opsdeck-meta'));
            tile.append(line);
        }
        return tile;
    }

    _gpuCard(g) {
        if (g.asleep) {
            const c = card(g.name, 'asleep');
            c.append(label('Polling paused while the GPU sleeps.', 'opsdeck-meta'));
            return c;
        }
        if (g.vendor === 'intel') {
            // i915 has no utilisation counter; the current clock is the best proxy.
            const c = card(g.name, g.freq > 0 ? `${g.freq} MHz` : 'idle');
            if (g.maxFreq)
                c.append(usageBar((g.freq / g.maxFreq) * 100, 'ok'));
            c.append(label(g.freq > 0 ? `clock ${g.freq}${g.maxFreq ? ` of ${g.maxFreq}` : ''} MHz`
                : 'powered down (RC6)', 'opsdeck-meta'));
            return c;
        }
        const util = g.util ?? 0;
        const c = card(g.name, pct(util), usageLevel(util));
        c.append(usageBar(util, usageLevel(util)));
        c.append(label([
            g.memTotal ? `VRAM ${formatBytes(g.memUsed)} of ${formatBytes(g.memTotal)}` : null,
            g.temp !== null && g.temp !== undefined ? `${g.temp} °C` : null,
            g.power !== null && g.power !== undefined ? `${g.power.toFixed(1)} W` : null,
        ].filter(Boolean).join(' · '), 'opsdeck-meta'));
        return c;
    }
}
