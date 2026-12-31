// SPDX-License-Identifier: MIT
// Packet data goes directly from the capture tool to a private file. Only
// diagnostic text enters GJS. Never elevate or invoke a shell for captures.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {which} from '../lib/subprocess.js';

export const MAX_SECONDS = 300;
export const MAX_PACKETS = 50000;
export const SNAPLEN = 256;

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

export class Recorder {
    get active() {
        return Boolean(this._proc);
    }

    async record(device, filter) {
        if (this.active)
            throw new Error('A capture is already running.');
        const tool = recorderTool();
        const args = captureArgs(tool, device, filter);
        const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'opsdeck', 'captures']);
        if (GLib.mkdir_with_parents(dir, 0o700) < 0)
            throw new Error(`Cannot create ${dir}`);
        const stamp = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const ext = tool === 'dumpcap' ? 'pcapng' : 'pcap';
        const path = `${dir}/${stamp}-${GLib.uuid_string_random().slice(0, 8)}.${ext}`;
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_PIPE});
        // Linux O_WRONLY | O_CREAT | O_EXCL. Never follow a pre-existing link.
        const fd = GLib.open(path, 0o301, 0o600);
        if (fd < 0)
            throw new Error(`Cannot create ${path}`);
        launcher.take_stdout_fd(fd);
        try {
            this._proc = launcher.spawnv([which(tool), ...args]);
        } catch (e) {
            GLib.unlink(path);
            throw e;
        } finally {
            launcher.close();
        }
        this.path = path;
        this.stopping = false;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, MAX_SECONDS, () => {
            this._timer = 0;
            this.stop();
            return GLib.SOURCE_REMOVE;
        });
        try {
            const [, stderr] = await this._proc.communicate_utf8_async(null, null);
            if (!this._proc.get_successful())
                throw new Error(stderr?.trim() || 'Capture stopped unexpectedly.');
            return path;
        } catch (e) {
            const file = Gio.File.new_for_path(path);
            if (file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size() === 0)
                GLib.unlink(path);
            else
                throw new Error(`${e.message}\nPartial capture: ${path}`);
            throw e;
        } finally {
            if (this._timer)
                GLib.source_remove(this._timer);
            this._proc = null;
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
