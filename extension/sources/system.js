// SPDX-License-Identifier: MIT
//
// Local host metrics: the same data Termix's Host Metrics plugin gathers
// over SSH (CPU, memory, disk, network, temperature, GPU), read
// directly from /proc and /sys on this machine.
//
// Cheap readings (CPU, memory, load, temperature, network counters) run on
// every poll so the top-bar counter and history stay continuous. Expensive
// ones (disks and GPU) only run while the tab is open.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {cpuPercent, diskInventory, netRates, parseLoadavg, parseMeminfo, parseMounts, parseNetDev, parseNvidiaSmi,
    parseProcStat, parseUptime, pickCpuTemp} from '../lib/procfs.js';
import {SourceError} from '../lib/source.js';
import {readText, run, which} from '../lib/subprocess.js';
import {usageLevel} from '../lib/format.js';

Gio._promisify(Gio.File.prototype, 'query_filesystem_info_async');

const HISTORY = 60;            // samples kept for sparklines

/** Synchronous sysfs directory listing; only used once, for discovery. */
function listDir(path) {
    const names = [];
    try {
        const dir = GLib.Dir.open(path, 0);
        let name;
        while ((name = dir.read_name()) !== null)
            names.push(name);
        dir.close();
    } catch {
        // missing on this machine
    }
    return names.sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

/** Every temperature sensor we can read, as {source, label, path}. */
function discoverTempSensors() {
    const sensors = [];
    for (const zone of listDir('/sys/class/thermal').filter(n => n.startsWith('thermal_zone'))) {
        const base = `/sys/class/thermal/${zone}`;
        if (exists(`${base}/temp`))
            sensors.push({source: 'thermal', typePath: `${base}/type`, label: null, path: `${base}/temp`});
    }
    for (const hw of listDir('/sys/class/hwmon')) {
        const base = `/sys/class/hwmon/${hw}`;
        for (const f of listDir(base).filter(n => /^temp\d+_input$/.test(n))) {
            sensors.push({source: 'hwmon', typePath: `${base}/name`,
                labelPath: `${base}/${f.replace('_input', '_label')}`, path: `${base}/${f}`});
        }
    }
    return sensors;
}

/** DRM cards with their vendor, e.g. {vendor: 'nvidia', card: '/sys/class/drm/card2'}. */
async function discoverGpus(cancellable) {
    const vendors = {'0x10de': 'nvidia', '0x8086': 'intel', '0x1002': 'amd'};
    const cards = listDir('/sys/class/drm')
        .filter(name => /^card\d+$/.test(name))
        .map(name => `/sys/class/drm/${name}`);
    const found = await Promise.all(cards.map(async card => {
        const vendor = vendors[(await readText(`${card}/device/vendor`, cancellable))?.trim()];
        return vendor ? {vendor, card} : null;
    }));
    return found.filter(Boolean);
}

export class SystemSource {
    id = 'system';
    displayKeys = ['system-panel-metric'];

    constructor(scope) {
        this._scope = scope;
        this._prevStat = null;
        this._prevNet = null;
        this._sensors = null;
        this._gpus = null;
        this._history = {cpu: [], mem: [], rx: [], tx: []};
        this._hostname = GLib.get_host_name();
        this._kernel = null;
    }

    async fetch() {
        const read = p => readText(p, this._scope.cancellable);

        let stat = await read('/proc/stat');
        if (stat === null)
            throw new SourceError('missing', '/proc is not readable');
        stat = parseProcStat(stat);
        if (!this._prevStat) {
            // First reading: take a short second sample so CPU % is real.
            this._prevStat = stat;
            this._prevNet = {at: GLib.get_monotonic_time(), dev: parseNetDev(await read('/proc/net/dev') ?? '')};
            await this._scope.sleep(400);
            stat = parseProcStat(await read('/proc/stat') ?? '');
        }

        const [meminfo, loadavg, uptime, netdev, cpuTemp] = await Promise.all([
            read('/proc/meminfo'), read('/proc/loadavg'), read('/proc/uptime'), read('/proc/net/dev'),
            this._cpuTemp(),
        ]);
        this._kernel ??= (await read('/proc/sys/kernel/osrelease'))?.trim() ?? '';

        const cpu = {
            total: cpuPercent(this._prevStat.total, stat.total) ?? 0,
            // Online CPUs in id order; a CPU that just came online reads 0 once.
            cores: [...stat.cores].sort(([a], [b]) => a - b)
                .map(([id, c]) => cpuPercent(this._prevStat.cores.get(id), c) ?? 0),
        };
        this._prevStat = stat;

        const now = GLib.get_monotonic_time();
        const dev = parseNetDev(netdev ?? '');
        const net = netRates(this._prevNet?.dev, dev, (now - (this._prevNet?.at ?? now)) / 1e6);
        this._prevNet = {at: now, dev};

        const mem = parseMeminfo(meminfo ?? '');
        const memPct = mem.total ? (mem.used / mem.total) * 100 : 0;
        this._push('cpu', cpu.total);
        this._push('mem', memPct);
        this._push('rx', net.reduce((a, n) => a + n.rx, 0));
        this._push('tx', net.reduce((a, n) => a + n.tx, 0));

        return {
            hostname: this._hostname,
            kernel: this._kernel,
            uptime: parseUptime(uptime ?? '0'),
            load: parseLoadavg(loadavg ?? '0 0 0'),
            cpu,
            cpuTemp,
            mem,
            memPct,
            net,
            // Snapshot for the sparklines (the ring buffers keep mutating).
            history: Object.fromEntries(Object.entries(this._history).map(([k, v]) => [k, [...v]])),
        };
    }

    _push(key, value) {
        const h = this._history[key];
        h.push(value);
        if (h.length > HISTORY)
            h.shift();
    }

    async _cpuTemp() {
        this._sensors ??= discoverTempSensors();
        const read = p => readText(p, this._scope.cancellable);
        const readings = await Promise.all(this._sensors.map(async s => {
            const [raw, type, label] = await Promise.all([
                read(s.path), s.type === undefined ? read(s.typePath) : s.type,
                s.labelPath ? read(s.labelPath) : null]);
            s.type = type?.trim() ?? ''; // cache: sensor names don't change
            return {source: s.type, label: label?.trim() ?? '', celsius: Number(raw) / 1000};
        }));
        const t = pickCpuTemp(readings);
        return t === null ? null : Math.round(t);
    }

    /** The hub requests disk and GPU details only while System is open. */
    async fetchDetails() {
        const [disks, gpus] = await Promise.all([
            this._disks(), this._gpuStats()]);
        return {disks, gpus};
    }

    async _drives() {
        const lsblk = which('lsblk');
        if (!lsblk)
            return [];
        const fields = 'PATH,TYPE,SIZE,FSTYPE,LABEL,RM,TRAN,MOUNTPOINT,MODEL';
        const result = await run([lsblk, '--tree', '--bytes', '--json', '--exclude', '7', '--output', fields],
            {cancellable: this._scope.cancellable, timeoutMs: 3000});
        try {
            return result.ok ? JSON.parse(result.stdout).blockdevices ?? [] : [];
        } catch {
            // Keep the mounted filesystems available during device changes.
            return [];
        }
    }

    async _disks() {
        const [raw, drives] = await Promise.all([
            readText('/proc/mounts', this._scope.cancellable), this._drives()]);
        const disks = diskInventory(parseMounts(raw ?? ''), drives);
        const out = await Promise.all(disks.map(async m => {
            if (!m.mount)
                return m;
            try {
                const info = await Gio.File.new_for_path(m.mount).query_filesystem_info_async(
                    'filesystem::size,filesystem::free,filesystem::used', GLib.PRIORITY_DEFAULT,
                    this._scope.cancellable);
                const used = info.get_attribute_uint64('filesystem::used');
                const free = info.get_attribute_uint64('filesystem::free');
                // Like df: percentage of what's usable by non-root users.
                return {...m, used, free, size: info.get_attribute_uint64('filesystem::size'),
                    pct: used + free ? (used / (used + free)) * 100 : 0};
            } catch {
                return m.kind ? m : null;
            }
        }));
        return out.filter(d => d && (d.kind || d.size > 0));
    }

    /* eslint-disable no-await-in-loop -- one GPU at a time: the NVIDIA power
       state must be read before deciding whether nvidia-smi may run */
    async _gpuStats() {
        this._gpus ??= await discoverGpus(this._scope.cancellable);
        const read = p => readText(p, this._scope.cancellable);
        const out = [];
        let nvidiaDone = false;
        for (const g of this._gpus) {
            if (g.vendor === 'nvidia') {
                if (nvidiaDone)
                    continue;
                nvidiaDone = true;
                // Calling nvidia-smi wakes a runtime-suspended dGPU (and drains
                // the battery on hybrid laptops), so leave a sleeping one alone.
                const state = (await read(`${g.card}/device/power/runtime_status`))?.trim();
                if (state === 'suspended' || state === 'suspending') {
                    out.push({vendor: 'nvidia', name: 'NVIDIA GPU', asleep: true});
                    continue;
                }
                const smi = which('nvidia-smi');
                if (!smi)
                    continue;
                const r = await run([smi, '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
                    '--format=csv,noheader,nounits'], {cancellable: this._scope.cancellable, timeoutMs: 4000});
                if (r.ok)
                    out.push(...parseNvidiaSmi(r.stdout).map(x => ({vendor: 'nvidia', ...x})));
            } else if (g.vendor === 'intel') {
                const [cur, max] = await Promise.all([read(`${g.card}/gt_act_freq_mhz`), read(`${g.card}/gt_max_freq_mhz`)]);
                if (cur !== null)
                    out.push({vendor: 'intel', name: 'Intel graphics', freq: Number(cur), maxFreq: Number(max) || null});
            } else if (g.vendor === 'amd') {
                const dev = `${g.card}/device`;
                const [busy, used, total] = await Promise.all([read(`${dev}/gpu_busy_percent`),
                    read(`${dev}/mem_info_vram_used`), read(`${dev}/mem_info_vram_total`)]);
                if (busy !== null) {
                    out.push({vendor: 'amd', name: 'AMD GPU', util: Number(busy),
                        memUsed: used === null ? null : Number(used), memTotal: total === null ? null : Number(total)});
                }
            }
        }
        return out;
    }
    /* eslint-enable no-await-in-loop */

    gauge(data, settings) {
        const pref = settings.get_string('system-panel-metric');
        // Machines without a readable CPU sensor fall back to CPU %.
        if (pref === 'temp' && data.cpuTemp !== null) {
            const t = data.cpuTemp;
            return {value: t, unit: '°', level: t >= 90 ? 'critical' : t >= 80 ? 'warn' : 'ok'};
        }
        const pct = Math.round(pref === 'memory' ? data.memPct : data.cpu.total);
        return {value: pct, unit: '%', level: usageLevel(pct)};
    }

    watchDisks(refresh) {
        this._volumes = Gio.VolumeMonitor.get();
        let pending;
        const changed = () => {
            this._scope.clear(pending);
            pending = this._scope.timeout(400, refresh);
        };
        this._volumeSignals = ['drive-connected', 'drive-disconnected', 'volume-added', 'volume-removed',
            'mount-added', 'mount-removed'].map(signal => this._volumes.connect(signal, changed));
    }

    destroy() {
        for (const id of this._volumeSignals ?? [])
            this._volumes.disconnect(id);
    }
}
