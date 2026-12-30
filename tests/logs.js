// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {formatEntry, LogsSource, parseEntry} from '../extension/sources/logs.js';

function check(value, reason) {
    if (!value)
        throw new Error(reason);
}

const now = GLib.get_real_time();
const raw = i => ({__CURSOR: String(i), __REALTIME_TIMESTAMP: now - i * 1e6,
    PRIORITY: '4', _COMM: 'network', _PID: '243', _SYSTEMD_UNIT: 'example.service',
    MESSAGE: i % 2 ? 'Example [.*] word' : 'Other message'});
const sample = parseEntry({...raw(1), MESSAGE: [65, 0, 60, 38, 10, 66]});
check(sample.message === 'A <&\nB' && formatEntry(sample).includes('network[243] · example.service'),
    'Binary fields, plain text or formatting failed');
const calls = [];
const source = new LogsSource(async argv => {
    calls.push(argv);
    const option = name => Number(argv.find(a => a.startsWith(name))?.split('=')[1] ?? 0);
    const start = option('--after-cursor');
    const rows = Array.from({length: option('--lines')}, (_, i) => JSON.stringify(raw(start + i + 1)));
    return {ok: true, stdout: rows.join('\n')};
});
const filters = {source: 'Kernel', time: 'This boot', level: 'Warnings+', query: 'eXample [.*] word'};
const first = await source.fetch(filters);
check(first.entries.length === 50 && first.cursor === '99', 'Search skipped a match');
check(calls[0].includes('_TRANSPORT=kernel') && calls[0].includes('--priority=4') &&
    calls[0].includes('--boot=0') && !calls[0].join(' ').includes(filters.query), 'Unsafe or incorrect journal filters');
const second = await source.fetch(filters, first.cursor);
check(second.entries[0].key === '101' && second.cursor === '199', 'Lookahead consumed or duplicated entries');
const recent = await source.fetch({...filters, time: 'Last hour', query: 'EXAMPLE.SERVICE'}, '3590');
check(recent.entries.length === 9 && !recent.cursor && !calls.at(-1).some(a => a.startsWith('--since')),
    'Time limit not honored after pagination');
const none = await source.fetch({...filters, query: 'nonexistent'});
check(none.paused && none.entries.length === 0 && none.cursor === '2000', 'Sparse search was not bounded');
check(none.head === '1', 'A sparse filter lost the live cursor');
const summary = await source.summary('Kernel');
check(summary.warnings === 50 && !summary.errors && calls.at(-1).includes('--output-fields=PRIORITY'),
    'Source summary should only read priority and journal metadata');
const cancelled = new Gio.Cancellable();
cancelled.cancel();
check(await source.fetch(filters, null, cancelled) === null, 'Cancelled search returned data');
print('✓ Journal summaries, filters, search privacy, metadata, paging, time bounds and cancellation');
