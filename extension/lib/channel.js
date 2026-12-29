// SPDX-License-Identifier: MIT
// Private inherited pipes between the indicator and its own GTK process.
// No listening socket, public bus methods, temporary files or command-line data.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export class Channel {
    constructor(input, output, receive, onClose) {
        this._reader = new Gio.DataInputStream({base_stream: input});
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
        this._pending.push(new TextEncoder().encode(JSON.stringify(message) + '\n'));
        if (!this._writing)
            this._write();
    }

    _write() {
        if (this._closed || !this._pending.length)
            return;
        this._writing = this._pending.shift();
        this._output.write_all_async(this._writing, GLib.PRIORITY_DEFAULT, this._cancel, (stream, result) => {
            try {
                stream.write_all_finish(result);
            } catch {
                this.close();
            }
            this._writing = null;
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
