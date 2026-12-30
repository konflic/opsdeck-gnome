// SPDX-License-Identifier: MIT
// Private inherited pipes between the indicator and its own GTK process.
// No listening socket, public bus methods, temporary files or command-line data.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';

// GLib 2.88 exposes g_bytes_new_from_bytes as a static constructor.
// Earlier GI bindings expose it on the bytes instance instead.
const sliceBytes = GLib.Bytes.new_from_bytes ?? ((bytes, offset, length) =>
    bytes.new_from_bytes(offset, length));

export class Channel {
    constructor(input, output, receive, onClose) {
        this._reader = new Gio.DataInputStream({base_stream: input});
        // A writable pipe may only have room for part of a snapshot. Even
        // write_all_async can block Shell if the descriptor is blocking.
        GLibUnix.set_fd_nonblocking(output.fd, true);
        this._output = output;
        this._receive = receive;
        this._onClose = onClose;
        this._pending = [];
        this._cancel = new Gio.Cancellable();
        this._read();
    }

    _read() {
        this._reader.read_line_async(GLib.PRIORITY_DEFAULT, this._cancel, (stream, result) => {
            if (this._closed)
                return;
            let message;
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (line === null)
                    return this.close();
                message = JSON.parse(line);
            } catch {
                this.close();
                return;
            }
            this._read();
            this._receive(message);
        });
    }

    send(message) {
        if (this._closed)
            return;
        this._pending.push(new GLib.Bytes(new TextEncoder().encode(JSON.stringify(message) + '\n')));
        if (!this._writing)
            this._write();
    }

    _write() {
        if (this._closed)
            return;
        this._writing ??= this._pending.shift();
        if (!this._writing)
            return;
        this._output.write_bytes_async(this._writing, GLib.PRIORITY_DEFAULT, this._cancel, (stream, result) => {
            try {
                const count = stream.write_bytes_finish(result);
                if (count <= 0)
                    return this.close();
                const remaining = this._writing.get_size() - count;
                this._writing = remaining ? sliceBytes(this._writing, count, remaining) : null;
            } catch {
                this.close();
                return;
            }
            this._write();
        });
    }

    close() {
        if (this._closed)
            return;
        this._closed = true;
        this._cancel.cancel();
        this._pending.length = 0;
        this._output.close_async(GLib.PRIORITY_DEFAULT, null, null);
        this._reader.close_async(GLib.PRIORITY_DEFAULT, null, null);
        this._onClose();
    }
}
