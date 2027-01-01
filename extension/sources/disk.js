// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';

import {Channel} from '../lib/channel.js';
import {spawnPiped} from '../lib/subprocess.js';

// Only Analyze starts a worker. Folder navigation requests pages from the
// same in-memory snapshot, without sending the full inventory through GTK.
export function analyzeDisk({mount, device}, minimum, receive, disconnected) {
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('disk.py');
    const argv = ['/usr/bin/python3', '-IB', helper.get_path(), mount, device, String(minimum)];
    const {input, output} = spawnPiped(argv, {duplex: true});
    return new Channel(input, output, receive, disconnected);
}
