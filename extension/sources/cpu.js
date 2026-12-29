// SPDX-License-Identifier: MIT

import {treeRows} from '../lib/tree.js';
import {matchesQuery} from '../lib/format.js';
import {signalBlocker, signalLadder} from '../lib/process.js';
import {parseTop} from '../lib/procfs.js';
import {SourceError} from '../lib/source.js';
import {run, which} from '../lib/subprocess.js';

const FIELDS = 'pid=,ppid=,euid=,user:32=,nlwp=,stat=,rss=,etimes=,time=,pcpu=,lstart=,comm=';

// ps supplies the full list, including idle tasks, independent of top's
// configured columns or filters. Never request environment or arguments.
export function processRows(ps, top) {
    const current = new Map(parseTop(top).map(p => [p.pid, p.cpu]));
    const rows = [];
    for (const line of ps.split('\n')) {
        const f = line.trim().split(/\s+/);
        if (f.length < 16 || !/^\d+$/.test(f[0]))
            continue;
        const pid = Number(f[0]);
        const command = f.slice(15).join(' ');
        const started = f.slice(10, 15).join(' ');
        rows.push({
            key: `${pid}/${started}/${command}`, pid, parent: Number(f[1]), uid: Number(f[2]),
            user: f[3], threads: Number(f[4]), state: f[5][0], rss: Number(f[6]) * 1024,
            seconds: Number(f[7]), time: f[8], started, command,
            cpu: current.get(pid) ?? (Number(f[9]) || 0), average: !current.has(pid),
        });
    }
    return rows;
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

export function processTree(data, query, sort, collapsed) {
    const matches = query.trim() ? p => matchesQuery(query, p.pid, p.user, p.command) : null;
    return treeRows(sortedProcesses(data, '', sort), p => p.pid, matches, collapsed);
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
        const rows = processRows(snapshot.stdout, sample?.ok ? sample.stdout : '');
        for (const p of rows)
            p.own = signalBlocker({...p, comm: p.command}) === null;
        return rows;
    }

    count(rows) {
        return rows.length;
    }

    kill(p) {
        return signalLadder(p.pid, this._scope, {expectComm: p.command});
    }

    destroy() {}
}
