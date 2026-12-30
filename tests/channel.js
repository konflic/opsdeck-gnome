// SPDX-License-Identifier: MIT
// A GTK client may be waiting for the compositor before it reads its next
// snapshot. Shell must still be able to dispatch events while the pipe fills.
import GLib from 'gi://GLib';

import {Channel} from '../extension/lib/channel.js';
import {spawnPiped} from '../extension/lib/subprocess.js';

let child;
const exited = new Promise(resolve => {
    child = spawnPiped(['sh', '-c', 'sleep 0.6; exec cat'], {duplex: true, onExit: resolve});
});
const data = 'A'.repeat(2 * 1024 * 1024);
let tick = null;
const start = GLib.get_monotonic_time();
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
    tick = GLib.get_monotonic_time() - start;
    return GLib.SOURCE_REMOVE;
});

const echoed = new Promise((resolve, reject) => {
    const replies = [];
    const channel = new Channel(child.input, child.output, message => {
        replies.push(message);
        if (replies.length === 2) {
            resolve(replies);
            channel.close();
        }
    }, () => reject(new Error('Pipe closed before reply')));
    channel.send({data});
    channel.send({done: true});
});
const [response, end] = await echoed;
if (!await exited)
    throw new Error('Window child failed');
if (response.data !== data || !end.done || tick === null || tick > 500000)
    throw new Error(`Large message blocked the main loop or was corrupted (timer ran after ${tick} µs)`);
print('✓ slow window receives a large snapshot without blocking the main loop');
