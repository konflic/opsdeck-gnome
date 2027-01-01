// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {spawnPiped} from '../lib/subprocess.js';

// This is the only entry point to the worker. Results stay in the GTK
// process, separate from the periodic System snapshots sent by Shell.
export async function analyzeDisk({mount, device}, minimum, cancellable, receive) {
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('disk.py');
    const argv = ['/usr/bin/python3', '-IB', helper.get_path(), mount, device, String(minimum)];
    let onExit;
    const exited = new Promise(resolve => { onExit = resolve; });
    const {input} = spawnPiped(argv, {onExit});
    const reader = new Gio.DataInputStream({base_stream: input});
    try {
        await new Promise((resolve, reject) => {
            const read = () => reader.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
                try {
                    const [line] = stream.read_line_finish_utf8(result);
                    if (line === null)
                        return resolve();
                    const message = JSON.parse(line);
                    if (message.error)
                        throw new Error(message.error);
                    if (!cancellable.is_cancelled())
                        receive(message);
                    read();
                } catch (e) {
                    reject(e);
                }
            });
            read();
        });
    } finally {
        // The helper exits on pipe hangup, including if the dashboard dies.
        reader.close(null);
    }
    if (!await exited)
        throw new Error('Disk analysis stopped unexpectedly.');
}
