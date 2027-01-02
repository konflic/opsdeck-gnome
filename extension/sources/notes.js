// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';

import {Channel} from '../lib/channel.js';
import {spawnPiped} from '../lib/subprocess.js';

// Only this private pipe carries note text and PINs, never the Shell channel.
export function openNotebook(hidden, receive, disconnected) {
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('notes.py');
    const argv = ['/usr/bin/python3', '-IB', helper.get_path(), hidden ? 'hidden' : 'regular'];
    const {input, output} = spawnPiped(argv, {duplex: true});
    return new Channel(input, output, receive, () => {
        input.close_async(0, null, null);
        disconnected();
    });
}
