// SPDX-License-Identifier: MIT

import {treeRows} from '../lib/tree.js';
import {matchesQuery} from '../lib/format.js';
import {signalBlocker, signalLadder} from '../lib/process.js';
import {parseTop} from '../lib/procfs.js';
import {SourceError} from '../lib/source.js';
import {run, which} from '../lib/subprocess.js';

const FIELDS = 'pid=,ppid=,user:32=,rss=,pcpu=,lstart=,comm=';
const DETAIL_FIELDS = 'pid=,euid=,nlwp=,stat=,etimes=,time=,lstart=,comm=';

// ps supplies the full list, including idle tasks, independent of top's
// configured columns or filters. Never request environment or arguments.
export function processRows(ps, top) {
    const current = new Map(parseTop(top).map(p => [p.pid, p.cpu]));
    const rows = [];
    for (const line of ps.split('\n')) {
        const f = line.trim().split(/\s+/);
        if (f.length < 11 || !/^\d+$/.test(f[0]))
            continue;
        const pid = Number(f[0]);
        const command = f.slice(10).join(' ');
        // Retain the start time in the identity to reject recycled PIDs.
        const key = `${pid}/${f.slice(5, 10).join(' ')}/${command}`;
        rows.push({key, pid, parent: Number(f[1]), user: f[2], rss: Number(f[3]) * 1024, command,
            cpu: current.get(pid) ?? (Number(f[4]) || 0), average: !current.has(pid)});
    }
    return rows;
}

export function processDetail(line, key) {
    const f = line.trim().split(/\s+/);
    const started = f.slice(6, 11).join(' ');
    const comm = f.slice(11).join(' ');
    if (f.length < 12 || `${f[0]}/${started}/${comm}` !== key)
        return null;
    const info = {pid: Number(f[0]), uid: Number(f[1]), state: f[3][0], comm};
    return {uid: info.uid, state: info.state, threads: Number(f[2]), seconds: Number(f[4]),
        time: f[5], started, own: signalBlocker(info) === null};
}

export function sortedProcesses(rows, query, sort) {
    const [field, direction] = sort.split('-');
    const sign = direction === 'asc' ? 1 : -1;
    return rows.filter(p => matchesQuery(query, p.pid, p.user, p.command))
        .sort((a, b) => {
            const diff = typeof a[field] === 'string'
                ? a[field].localeCompare(b[field]) : a[field] - b[field];
            return sign * diff || a.pid - b.pid;
        });
}

export function processTree(data, query, sort, collapsed, searchFolds) {
    const matches = query.trim() ? p => matchesQuery(query, p.pid, p.user, p.command) : null;
    return treeRows(sortedProcesses(data, '', sort), p => p.pid, matches, collapsed, searchFolds);
}

export class CpuSource {
    id = 'cpu';
    visibleOnly = true;

    constructor(scope) {
        this._scope = scope;
    }

    async fetch() {
        const ps = which('ps');
        if (!ps)
            throw new SourceError('missing', 'Install procps to list processes');
        const opts = {cancellable: this._scope.cancellable};
        const top = which('top');
        const sample = top && await run([top, '-b', '-n', '2', '-d', '0.4', '-w', '512', '-o', '%CPU'], opts);
        const snapshot = await run([ps, '-e', '-ww', '-o', FIELDS], opts);
        if (!snapshot.ok)
            throw new SourceError('error', 'Could not list processes');
        return processRows(snapshot.stdout, sample?.ok ? sample.stdout : '');
    }

    async fetchRow(p, cancellable) {
        if (!Number.isInteger(p.pid) || p.pid <= 0)
            throw new Error('Invalid process');
        const result = await run([which('ps'), '-ww', '-p', String(p.pid), '-o', DETAIL_FIELDS], {cancellable});
        const info = result.ok && processDetail(result.stdout, p.key);
        if (!info)
            throw new Error('Process exited or changed');
        return info;
    }

    count(rows) {
        return rows.length;
    }

    async kill(p) {
        const info = await this.fetchRow(p, this._scope.cancellable);
        if (!info.own)
            return {ok: false, message: 'Process is protected or belongs to another user'};
        return signalLadder(p.pid, this._scope, {expectComm: p.command});
    }

    destroy() {}
}
