// SPDX-License-Identifier: MIT
// Local snapshots only. No DNS lookups, probes or packet capture during polling.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {netRates} from '../lib/procfs.js';
import {parseUsers} from '../lib/sockets.js';
import {readText, run, which} from '../lib/subprocess.js';

export async function readCapture(file, cancellable) {
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('capture.py');
    const result = await run(['/usr/bin/python3', '-IB', helper.get_path(), file.get_path()],
        {cancellable, timeoutMs: 15000});
    if (!result.ok)
        throw new Error(result.timedOut ? 'Reading the file timed out.' :
            'Could not read the file. Check that system Python 3 is installed.');
    const data = JSON.parse(result.stdout);
    if (data.error)
        throw new Error(data.error);
    data.rows.forEach((row, index) => {
        row.number = index + 1;
        row.search = [row.proto, row.src, row.dst, row.flags, row.link, row.method,
            row.url, row.status, row.mime, row.version, row.server].join(' ').toLowerCase();
    });
    return data;
}

export function filterCapture(rows, query) {
    const tests = query.trim().toLowerCase().split(/\s+/).filter(Boolean).map(term => {
        if (/^#\d+$/.test(term))
            return row => row.number === Number(term.slice(1));
        if (/^port:\d+$/.test(term))
            return row => ['TCP', 'UDP'].includes(row.proto) &&
                (row.src.endsWith(term.slice(4)) || row.dst.endsWith(term.slice(4)));
        if (/^status:\d+$/.test(term))
            return row => row.status === Number(term.slice(7));
        return row => row.search.includes(term);
    });
    return tests.length ? rows.filter(row => tests.every(test => test(row))) : rows;
}

export function parseSockets(text, previous = [], seconds = 0) {
    const prior = new Map(previous.map(row => [row.key, row]));
    const rows = [];
    // -O keeps TCP_INFO on the same line. Keep the original endpoints for
    // scoped IPv6 addresses and wildcard ports on unconnected UDP sockets.
    for (const line of text.split('\n')) {
        const match = line.match(/^\s*(tcp|udp)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)(.*)$/);
        if (!match)
            continue;
        const [, proto, state, recvQ, sendQ, local, peer, info] = match;
        const owners = parseUsers(info);
        const process = owners.map(p => `${p.name} (${p.pid})`).join(', ');
        // The socket cookie distinguishes sockets sharing a port and avoids
        // carrying byte counts across connections that reuse the same tuple.
        const cookie = info.match(/\bsk:([0-9a-f]+)/i)?.[1];
        const key = cookie ?? JSON.stringify([proto, local, peer, process, info.match(/\bfd=(\d+)/)?.[1]]);
        const received = info.match(/\bbytes_received:(\d+)/)?.[1];
        const sent = info.match(/\bbytes_sent:(\d+)/)?.[1];
        const rtt = info.match(/\brtt:([\d.]+)/)?.[1];
        const old = cookie && prior.get(key);
        const rate = old && seconds > 0 && (received || sent) ? {
            rx: Math.max(0, (Number(received ?? 0) - Number(old.received ?? 0)) / seconds),
            tx: Math.max(0, (Number(sent ?? 0) - Number(old.sent ?? 0)) / seconds),
        } : null;
        rows.push({key, proto, state, local, peer, recvQ, sendQ, process, received, sent, rtt, rate});
    }
    const traffic = r => r.rate ? r.rate.rx + r.rate.tx : 0;
    return rows.sort((a, b) => traffic(b) - traffic(a) || Number(a.state !== 'ESTAB') - Number(b.state !== 'ESTAB'));
}

function address(endpoint) {
    const host = endpoint.slice(0, endpoint.lastIndexOf(':')).replace(/^\[|\]$/g, '').split('%')[0];
    return Gio.InetAddress.new_from_string(host);
}

export function filterSockets(rows, query) {
    const tests = query.trim().toLowerCase().split(/\s+/).filter(Boolean).map(term => {
        if (term === 'tcp' || term === 'udp')
            return r => r.proto === term;
        if (/^port:\d+$/.test(term))
            return r => [r.local, r.peer].some(ep => ep.endsWith(term.slice(4)));
        if (term.includes('/')) {
            const mask = Gio.InetAddressMask.new_from_string(term);
            return r => [r.local, r.peer].some(ep => {
                const addr = address(ep);
                return addr && mask.matches(addr);
            });
        }
        return r => `${r.proto} ${r.state} ${r.local} ${r.peer} ${r.process}`.toLowerCase().includes(term);
    });
    return rows.filter(r => tests.every(test => test(r)));
}

async function output(argv, cancellable, timeoutMs = 5000) {
    const tool = which(argv[0]);
    if (!tool)
        throw new Error(`${argv[0]} is not installed`);
    const result = await run([tool, ...argv.slice(1)], {cancellable, timeoutMs});
    if (!result.ok)
        throw new Error(result.stderr.trim() || result.stdout.trim() || `${argv[0]} failed`);
    return result.stdout.trimEnd();
}

export function interfaceSample(raw, previous, at) {
    const links = JSON.parse(raw);
    const counters = new Map();
    for (const link of links) {
        const stats = link.stats64 ?? link.stats;
        if (stats)
            counters.set(link.ifname, {rx: stats.rx.bytes, tx: stats.tx.bytes});
    }
    const rates = netRates(previous?.counters, counters, (at - previous?.at) / 1e6);
    const byName = new Map(rates.map(rate => [rate.name, rate]));
    const interfaces = links.map(link => ({
        name: link.ifname, state: link.operstate, mac: link.address, mtu: link.mtu, type: link.link_type,
        addresses: (link.addr_info ?? []).map(a => `${a.local}/${a.prefixlen}`),
        stats: link.stats64 ?? link.stats, rate: byName.get(link.ifname),
    }));
    return {interfaces, counters, at};
}

export async function fetchNetwork(tab, previous, cancellable) {
    const errors = [];
    const read = async argv => {
        try {
            return await output(argv, cancellable);
        } catch (e) {
            errors.push(e.message);
            return '';
        }
    };
    const [raw, sockets, routes4, routes6, dns] = await Promise.all([
        read(['ip', '-j', '-s', 'address', 'show']),
        tab === 'Activity' && read(['ss', '-HtanupOie']),
        tab === 'Interfaces' && read(['ip', '-4', 'route', 'show', 'table', 'all']),
        tab === 'Interfaces' && read(['ip', '-6', 'route', 'show', 'table', 'all']),
        tab === 'Interfaces' ? readText('/etc/resolv.conf', cancellable) : null,
    ]);
    const sample = interfaceSample(raw || '[]', previous, GLib.get_monotonic_time());
    return {...sample, errors, sockets: parseSockets(sockets || '', previous?.sockets, (sample.at - previous?.at) / 1e6),
        routes: [routes4, routes6].filter(Boolean).join('\n'),
        dns: dns?.split('\n').filter(line => /^\s*(nameserver|search|domain)\s/.test(line)).join('\n')};
}

// Only these fixed read operations may be requested through polkit. Never
// resolve a privileged executable from the dashboard's PATH.
const FIREWALL = {
    nftables: ['nft', '-n', 'list', 'ruleset'],
    'iptables (IPv4)': ['iptables-save', '-c'],
    'ip6tables (IPv6)': ['ip6tables-save', '-c'],
    UFW: ['ufw', 'status', 'verbose'],
    firewalld: ['firewall-cmd', '--list-all-zones'],
};

export const firewallNames = Object.keys(FIREWALL);

export function firewallCommand(name, admin = false) {
    const [tool, ...args] = FIREWALL[name];
    if (!admin)
        return [tool, ...args];
    const path = ['/usr/sbin', '/usr/bin', '/sbin'].map(dir => `${dir}/${tool}`)
        .find(p => GLib.file_test(p, GLib.FileTest.IS_EXECUTABLE));
    return path && GLib.file_test('/usr/bin/pkexec', GLib.FileTest.IS_EXECUTABLE)
        ? ['/usr/bin/pkexec', path, ...args] : null;
}

export function fetchFirewall(name, admin, cancellable) {
    return output(firewallCommand(name, admin), cancellable, admin ? 90000 : 5000);
}
