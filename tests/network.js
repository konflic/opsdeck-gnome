// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';

import {filterSockets, firewallCommand, interfaceSample, parseSockets} from '../extension/sources/network.js';
import {authorizedCapture, captureArgs} from '../extension/sources/recorder.js';

function check(value, message) {
    if (!value)
        throw new Error(message);
}

const fixture = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('fixtures/ss-listening.txt');
const rows = parseSockets(new TextDecoder().decode(fixture.load_contents(null)[1]) +
    'tcp ESTAB 3 4 192.0.2.1:53213 198.51.100.10:443 users:(("web",pid=34,fd=8)) rtt:3.1/0.8 bytes_sent:122 bytes_received:755\n');
check(rows.length === 11 && rows[0].rtt === '3.1' && rows[0].received === '755', 'Missing TCP details');
check(filterSockets(rows, 'WEB tcp port:443 198.51.100.0/24')[0] === rows[0], 'Combined filters');
check(filterSockets(rows, 'port:53').length === 1, 'Partial port match');
check(filterSockets(rows, 'udp 5353')[0].peer === '*:*', 'UDP wildcard');
check(filterSockets(rows, 'fe80::/10 enp3s0')[0].process === 'python3 (777)', 'Scoped IPv6');
check(filterSockets(rows, 'listen 311')[0].process.includes('310'), 'Multiple owners');
const tcp = (id, bytes) => `tcp ESTAB 0 0 192.0.2.1:53213 198.51.100.10:443 sk:${id} bytes_sent:${bytes}`;
const baseline = parseSockets(tcp('f41', 200));
check(parseSockets(tcp('f41', 280), baseline, 2)[0].rate.tx === 40, 'TCP throughput');
check(!parseSockets(tcp('f42', 280), baseline, 2)[0].rate, 'Reused endpoint inherited rate');
const sample = (rx, tx) => JSON.stringify([{ifname: 'lo', stats64: {rx: {bytes: rx}, tx: {bytes: tx}},
    addr_info: [{local: '::1', prefixlen: 128}]}]);
const before = interfaceSample(sample(10, 55), null, 1000000);
const after = interfaceSample(sample(40, 15), before, 3000000).interfaces[0];
check(!before.interfaces[0].rate && after.rate.rx === 15 && after.rate.tx === 0, 'Counter reset or elapsed time');
check(after.addresses[0] === '::1/128', 'Missing loopback address');
check(firewallCommand('iptables (IPv4)').join(' ') === 'iptables-save -c', 'Unexpected firewall command');
const filter = 'net 192.0.2.0/24 and tcp port 443';
for (const tool of ['tcpdump', 'dumpcap']) {
    const args = captureArgs(tool, 'wlan0', filter);
    check(args.at(-1) === filter && args.at(-2) === (tool === 'tcpdump' ? '--' : '-f'), 'Filter must be a single argument');
    check(args.includes('-p') && args.includes('-c') && args.includes('-s') && args[args.indexOf('-w') + 1] === '-',
        'Capture bounds or private output missing');
}
const authorized = authorizedCapture('any', filter, () => true);
check(authorized.slice(0, 4).join(' ') === '/usr/bin/pkexec --disable-internal-agent /usr/bin/tcpdump -Z',
    'Only authorize the system tcpdump');
check(authorized.slice(5).join(' ') === captureArgs('tcpdump', 'any', filter).join(' '), 'Preserve capture bounds');
check(!authorizedCapture('any', '', path => path !== '/usr/bin/pkexec'), 'Missing polkit');
check(!authorizedCapture('any', '', path => path === '/usr/bin/pkexec'), 'Missing system tcpdump');
print('✓ Network socket filtering, link rates and capture arguments');
