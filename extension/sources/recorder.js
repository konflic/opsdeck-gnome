// SPDX-License-Identifier: MIT
// Only the desktop authentication agent handles credentials. OpsDeck owns
// the private output file and receives binary packets over a pipe.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {which} from '../lib/subprocess.js';

Gio._promisify(Gio.BufferedInputStream.prototype, 'fill_async');
Gio._promisify(Gio.OutputStream.prototype, 'splice_async');

export const MAX_SECONDS = 300;
export const MAX_PACKETS = 50000;
export const SNAPLEN = 256;
const CLOSE_BOTH = Gio.OutputStreamSpliceFlags.CLOSE_SOURCE | Gio.OutputStreamSpliceFlags.CLOSE_TARGET;

export function recorderTool() {
    return ['dumpcap', 'tcpdump'].find(name => which(name));
}

export function captureArgs(tool, device, filter) {
    const common = ['-i', device, '-p', '-s', String(SNAPLEN), '-c', String(MAX_PACKETS), '-w', '-'];
    const rule = filter.trim();
    if (tool === 'dumpcap')
        return [...common, '-q', '-a', `duration:${MAX_SECONDS}`, ...rule ? ['-f', rule] : []];
    if (tool === 'tcpdump')
        return [...common, '-n', '-U', '--', ...rule ? [rule] : []];
    throw new Error('Install dumpcap or tcpdump to record traffic.');
}

// Never pass an executable found via PATH to pkexec. tcpdump drops back to
// the caller after opening the device, so the dashboard can still stop it.
export function authorizedCapture(device, filter, executable = path => GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE)) {
    const tcpdump = ['/usr/bin/tcpdump', '/usr/sbin/tcpdump'].find(executable);
    if (!tcpdump || !executable('/usr/bin/pkexec'))
        return null;
    return ['/usr/bin/pkexec', '--disable-internal-agent', tcpdump, '-Z', GLib.get_user_name(),
        ...captureArgs('tcpdump', device, filter)];
}

export class Recorder {
    constructor(authorize = authorizedCapture) {
        this._authorize = authorize;
    }

    get active() {
        return Boolean(this._proc);
    }

    async record(device, filter, changed = () => {}) {
        if (this.active)
            throw new Error('A capture is already running.');
        const tool = recorderTool();
        const args = captureArgs(tool, device, filter);
        const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'opsdeck', 'captures']);
        if (GLib.mkdir_with_parents(dir, 0o700) < 0)
            throw new Error(`Cannot create ${dir}`);
        const stamp = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const base = `${dir}/${stamp}-${GLib.uuid_string_random().slice(0, 8)}`;
        this.stopping = false;
        this.status = 'Starting capture…';
        try {
            const result = await this._capture([which(tool), ...args],
                base + (tool === 'dumpcap' ? '.pcapng' : '.pcap'), changed);
            if (result.ok)
                return this.path;
            const denied = /permission denied|don't have permission|operation not permitted|insufficient privileges/i;
            if (this.stopping || !denied.test(result.error))
                throw new Error(result.error);

            const command = this._authorize(device, filter);
            if (!command)
                throw new Error('Capture access denied. One-time authorization requires pkexec and tcpdump.\n' + result.error);
            this.status = 'Waiting for authorization…';
            const retry = this._capture(command, base + '.pcap', changed);
            changed();
            const authorized = await retry;
            if (authorized.ok)
                return this.path;
            if (authorized.status === 126 || this.stopping)
                throw new Error('Recording cancelled.');
            if (authorized.status === 127)
                throw new Error('Could not authorize recording. Check your desktop authentication agent.\n' + authorized.error);
            throw new Error(authorized.error);
        } finally {
            this.status = null;
        }
    }

    async _capture(argv, path, changed) {
        const file = Gio.File.new_for_path(path);
        const output = file.create(Gio.FileCreateFlags.PRIVATE, null);
        this.path = path;
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        });
        launcher.setenv('LC_ALL', 'C', true);
        try {
            const proc = this._proc = launcher.spawnv(argv);
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, MAX_SECONDS, () => {
                this._timer = 0;
                this.stop();
                return GLib.SOURCE_REMOVE;
            });
            const stderr = Gio.MemoryOutputStream.new_resizable();
            const packets = new Gio.BufferedInputStream({base_stream: proc.get_stdout_pipe()});
            // Drain diagnostics concurrently, including while polkit is waiting.
            const copyPackets = async () => {
                if (await packets.fill_async(1, GLib.PRIORITY_DEFAULT, null) && !this.stopping) {
                    this.status = null;
                    changed();
                }
                return output.splice_async(packets, CLOSE_BOTH, GLib.PRIORITY_DEFAULT, null);
            };
            const [size] = await Promise.all([
                copyPackets(),
                stderr.splice_async(proc.get_stderr_pipe(), CLOSE_BOTH, GLib.PRIORITY_DEFAULT, null),
                proc.wait_async(null),
            ]);
            if (proc.get_successful() && size > 0)
                return {ok: true};
            const error = new TextDecoder().decode(stderr.steal_as_bytes().get_data()).trim() ||
                (this.stopping ? 'Recording cancelled.' : 'Capture ended without data.');
            if (size > 0)
                throw new Error(`${error}\nPartial capture: ${path}`);
            return {ok: false, error, status: proc.get_if_exited() ? proc.get_exit_status() : -1};
        } catch (e) {
            this._proc?.force_exit();
            throw e;
        } finally {
            if (this._timer)
                GLib.source_remove(this._timer);
            this._timer = 0;
            this._proc = null;
            if (!output.is_closed())
                output.close(null);
            if (file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size() === 0)
                GLib.unlink(path);
        }
    }

    stop() {
        if (!this.active || this.stopping)
            return;
        this.stopping = true;
        this._proc.send_signal(2); // SIGINT flushes the capture file.
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            this._timer = 0;
            this._proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
    }
}
