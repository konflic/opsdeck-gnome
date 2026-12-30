// SPDX-License-Identifier: MIT
//
// Local host metrics, laid out like Termix's Host Metrics widgets:
// CPU, memory, GPU, network and disks.

import Gtk from 'gi://Gtk?version=4.0';

import {formatDuration, usageLevel} from '../../lib/format.js';
import {formatBytes, formatRate} from '../../lib/procfs.js';
import {card, coreStrip, hbox, label, sparkline, usageBar, vbox} from '../widgets.js';
import {SourceView} from './base.js';

const pct = v => `${Math.round(v)}%`;

export class SystemView extends SourceView {
    constructor(ctx) {
        super(ctx, 'system');
    }

    showToolbar() {
        return false;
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

        const disks = card('Disks');
        if (!details.disks.length)
            disks.append(label('No mounted disks available', 'opsdeck-meta'));
        for (const disk of details.disks)
            disks.append(this._diskRow(disk));
        list.append(disks);
    }

    _diskRow({mount, device, fstype, pct: percent, used, free}) {
        const row = hbox({spacing: 16, hexpand: true});
        const pie = new Gtk.DrawingArea({content_width: 72, content_height: 72, valign: Gtk.Align.CENTER});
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
        row.append(pie);
        const info = vbox({hexpand: true, spacing: 4});
        const heading = hbox();
        heading.append(label(mount, 'opsdeck-row-title', {hexpand: true, tooltip_text: mount}));
        heading.append(label(`${pct(percent)} used`, `heading opsdeck-level-${usageLevel(percent)}`));
        info.append(heading);
        info.append(label(`${device} · ${fstype} · ${formatBytes(used + free)} usable`, 'opsdeck-meta'));
        const legend = hbox({spacing: 5});
        legend.append(label('●', 'disk-used'));
        legend.append(label(`${formatBytes(used)} used`));
        legend.append(label('●', 'disk-free', {margin_start: 10}));
        legend.append(label(`${formatBytes(free)} available`));
        info.append(legend);
        row.append(info);
        return row;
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
