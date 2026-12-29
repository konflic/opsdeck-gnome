// SPDX-License-Identifier: MIT
//
// Local host metrics, laid out like Termix's Host Metrics widgets:
// CPU, memory, GPU, network and disks.

import {formatDuration, usageLevel} from '../../lib/format.js';
import {formatBytes, formatRate} from '../../lib/procfs.js';
import {card, coreStrip, hbox, label, sparkline, usageBar} from '../widgets.js';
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

        // Disks
        if (details.disks.length) {
            const disks = card('Disks');
            for (const k of details.disks) {
                const row = hbox({hexpand: true});
                row.append(label(k.mount, 'opsdeck-row-title', {hexpand: true}));
                row.append(label(pct(k.pct), `opsdeck-meta opsdeck-level-${usageLevel(k.pct)}`));
                disks.append(row);
                disks.append(usageBar(k.pct, usageLevel(k.pct)));
                disks.append(label(`${formatBytes(k.used)} of ${formatBytes(k.used + k.free)} · ${k.fstype} · ${k.device}`,
                    'opsdeck-meta'));
            }
            list.append(disks);
        }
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
