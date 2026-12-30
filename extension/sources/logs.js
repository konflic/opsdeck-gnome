// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {run, which} from '../lib/subprocess.js';

// journalctl combines repeated fields with OR. A '+' separates alternative groups.
export const SOURCES = {
    'All sources': [],
    'Kernel': ['_TRANSPORT=kernel'],
    'User session': ['--user'],
    'USB & disks': ['_TRANSPORT=kernel', '+', '_SYSTEMD_UNIT=udisks2.service'],
    'GNOME Shell': ['_COMM=gnome-shell', '+', 'SYSLOG_IDENTIFIER=gnome-shell'],
    'Services': ['_COMM=systemd'],
    'Network': ['_SYSTEMD_UNIT=NetworkManager.service', '_SYSTEMD_UNIT=systemd-resolved.service',
        '_SYSTEMD_UNIT=wpa_supplicant.service', '_SYSTEMD_UNIT=systemd-networkd.service'],
    'Login & SSH': ['SYSLOG_FACILITY=4', 'SYSLOG_FACILITY=10', '+', '_COMM=sshd', '_COMM=sshd-session',
        '_COMM=sudo', '_COMM=login', '+', '_SYSTEMD_UNIT=systemd-logind.service'],
    'Bluetooth': ['_SYSTEMD_UNIT=bluetooth.service'],
    'Docker': ['_SYSTEMD_UNIT=docker.service', '_SYSTEMD_UNIT=containerd.service', '+', '_COMM=dockerd'],
    'APT services': ['_SYSTEMD_UNIT=apt-daily.service', '_SYSTEMD_UNIT=apt-daily-upgrade.service',
        '_SYSTEMD_UNIT=unattended-upgrades.service'],
};
export const TIMES = {
    'This boot': ['--boot=0'],
    'Previous boot': ['--boot=-1'],
    'Last hour': 1,
    'Last 24 hours': 24,
    'Last 7 days': 168,
    'All history': [],
};
export const LEVELS = {'Warnings+': 4, 'Errors+': 3, 'Critical+': 2, 'Notice+': 5, 'Info+': 6, 'All levels': 7};
const PRIORITIES = ['Emergency', 'Alert', 'Critical', 'Error', 'Warning', 'Notice', 'Info', 'Debug'];
const FIELDS = 'PRIORITY,MESSAGE,_COMM,SYSLOG_IDENTIFIER,_SYSTEMD_UNIT,_SYSTEMD_USER_UNIT,_PID,_TRANSPORT';
const PAGE = 50;
const SCAN_LIMIT = 2000;
const storage = /\b(?:usb\w*|xhci\w*|scsi|sd[a-z]+\d*|nvme\w*|ata\d+|disk|blk\w*|mmc\w*|ext4|btrfs|xfs|exfat|fat-fs)\b/i;

function field(value) {
    // JSON journal output uses byte arrays for binary values, arrays for repeated fields.
    if (Array.isArray(value)) {
        if (typeof value[0] !== 'number')
            return value.map(field).join('\n');
        value = new TextDecoder().decode(Uint8Array.from(value));
    }
    return String(value ?? '').replace(/[\p{Cc}]/gu, c => '\n\t'.includes(c) ? c : ' ');
}

export function parseEntry(raw) {
    const key = raw.__CURSOR;
    const seconds = Math.floor(Number(raw.__REALTIME_TIMESTAMP) / 1e6);
    if (!key || !Number.isFinite(seconds))
        throw new Error('Invalid journal entry');
    const priority = Number(raw.PRIORITY ?? 6);
    const program = field(raw.SYSLOG_IDENTIFIER || raw._COMM || raw._TRANSPORT || 'System');
    const pid = field(raw._PID);
    const unit = field(raw._SYSTEMD_USER_UNIT || raw._SYSTEMD_UNIT);
    const message = raw.MESSAGE === null ? '[Long message omitted by journalctl]' : field(raw.MESSAGE) || '[No message]';
    const timestamp = GLib.DateTime.new_from_unix_local(seconds).format('%Y-%m-%d %H:%M:%S');
    return {key, timestamp, priority, level: PRIORITIES[priority] ?? 'Unknown', program, pid, unit, message};
}

export function formatEntry(entry) {
    const {timestamp, level, program, pid, unit, message} = entry;
    const name = pid ? `${program}[${pid}]` : program;
    return `${timestamp}  ${level.padEnd(9)}  ${name}${unit ? ' · ' + unit : ''}  ${message}`;
}

function command({source, time, level}, fields = FIELDS) {
    const tool = which('journalctl');
    if (!tool)
        throw new Error('journalctl is unavailable');
    const range = TIMES[time];
    return [tool, '--quiet', '--no-pager', '--output=json', `--output-fields=${fields}`,
        ...(Array.isArray(range) ? range : []), `--priority=${LEVELS[level]}`, ...SOURCES[source]];
}

function matches(entry, raw, source, needle) {
    if (source === 'USB & disks' && entry.unit !== 'udisks2.service' && !storage.test(entry.message))
        return false;
    return !needle || [entry.message, entry.program, field(raw._COMM), entry.unit, entry.pid]
        .some(value => value.toLowerCase().includes(needle));
}

export class LogsSource {
    constructor(execute = run) {
        this._execute = execute;
    }

    async summary(source, cancellable) {
        // Only the USB classifier needs the message field. The other summaries
        // request priority and journal timestamps without reading message bodies.
        const fields = source === 'USB & disks' ? 'PRIORITY,MESSAGE,_SYSTEMD_UNIT' : 'PRIORITY';
        const options = {source, time: 'This boot', level: 'All levels', query: ''};
        const page = await this.fetch(options, null, cancellable, fields);
        if (!page)
            return null;
        const {entries, paused} = page;
        return {count: entries.length, last: entries[0]?.timestamp, paused,
            warnings: entries.filter(e => e.priority === 4).length,
            errors: entries.filter(e => e.priority <= 3).length};
    }

    // One foreground journal reader per live window. The cursor advances even
    // over filtered messages, so resuming a quiet search does not replay them.
    follow(options, head, cancellable, onRecord, onEnd) {
        const start = head ? [`--after-cursor=${head}`] : ['--no-tail', `--since=@${options.started}`];
        const argv = [...command(options), '--follow', ...start];
        const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        // A final window close may stop the GTK loop before a pending read completes.
        const cancelId = cancellable.connect(() => proc.force_exit());
        const reader = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
        const needle = options.query.trim().toLowerCase();
        const read = () => reader.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (line !== null && !cancellable.is_cancelled()) {
                    const raw = JSON.parse(line);
                    const entry = parseEntry(raw);
                    onRecord(entry.key, matches(entry, raw, options.source, needle) ? entry : null);
                    read();
                    return;
                }
            } catch {
                // A cancelled read, malformed record or lost journal ends this stream.
            }
            if (cancelId)
                cancellable.disconnect(cancelId);
            if (!cancellable.is_cancelled()) {
                proc.force_exit();
                onEnd();
            }
        });
        read();
    }

    async fetch({source, time, level, query}, cursor, cancellable, fields = FIELDS) {
        // journalctl rejects --since together with --after-cursor. Keep the
        // lower bound on subsequent pages by checking the journal timestamp.
        const range = TIMES[time];
        const since = typeof range === 'number' ? GLib.get_real_time() - range * 3600e6 : 0;
        const args = [...command({source, time, level}, fields), '--reverse'];
        let head = null;
        // Never put search text in the process list. Bound work for sparse matches.
        const needle = query.trim().toLowerCase();
        const devices = source === 'USB & disks';
        const batch = needle || devices ? 250 : PAGE;
        const entries = [];
        for (let scanned = 0; scanned < SCAN_LIMIT; scanned += batch) {
            const argv = [...args, `--lines=${batch + 1}`];
            if (cursor)
                argv.push(`--after-cursor=${cursor}`);
            else if (since)
                argv.push(`--since=@${Math.floor(since / 1e6)}`);
            // eslint-disable-next-line no-await-in-loop -- each batch starts at the preceding cursor
            const result = await this._execute(argv, {cancellable, timeoutMs: 8000});
            if (result.cancelled || cancellable?.is_cancelled())
                return null;
            if (!result.ok) {
                if (result.timedOut)
                    throw new Error('Journal timed out. Try a shorter time range.');
                if (/boot offset|no such boot/i.test(result.stderr))
                    throw new Error('No journal available for this boot.');
                throw new Error('Cannot read the journal. Check your account’s journal access.');
            }
            const lines = result.stdout.trim().split('\n').filter(Boolean);
            for (const line of lines.slice(0, batch)) {
                const raw = JSON.parse(line);
                if (Number(raw.__REALTIME_TIMESTAMP) < since)
                    return {entries, head, cursor: null};
                const entry = parseEntry(raw);
                head ??= entry.key;
                cursor = entry.key;
                if (!matches(entry, raw, source, needle))
                    continue;
                entries.push(entry);
                if (entries.length === PAGE)
                    return {entries, head, cursor: line === lines.at(-1) ? null : cursor};
            }
            if (lines.length <= batch)
                return {entries, head, cursor: null};
        }
        return {entries, head, cursor, paused: true};
    }
}
