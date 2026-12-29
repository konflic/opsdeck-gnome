// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import {SourceError} from '../lib/source.js';
import {run, which} from '../lib/subprocess.js';

// Turn the dependency graph into a spanning forest. Manually installed
// packages are roots. Breadth-first assignment puts shared packages at the
// shallowest available level. Keep all original edges for the details pane.
export function packageForest(packages) {
    const rows = packages.map(p => ({...p, requiredBy: [], parent: null}));
    const index = new Map(rows.map(p => [p.key, p]));
    for (const p of rows) {
        for (const dep of p.dependencies)
            index.get(dep)?.requiredBy.push(p.key);
    }
    const queue = rows.filter(p => !p.auto || !p.requiredBy.length);
    const assigned = new Set(queue.map(p => p.key));
    let offset = 0;
    function assign() {
        while (offset < queue.length) {
            const parent = queue[offset++];
            for (const key of parent.dependencies) {
                const child = index.get(key);
                if (!child || assigned.has(key))
                    continue;
                child.parent = parent.key;
                queue.push(child);
                assigned.add(key);
            }
        }
    }
    assign();
    // Disconnected cycles may have no manual root.
    for (const p of rows) {
        if (!assigned.has(p.key)) {
            queue.push(p);
            assigned.add(p.key);
            assign();
        }
    }
    return rows;
}

export class AptSource {
    visibleOnly = true;

    constructor(scope) {
        this._scope = scope;
    }

    async fetch() {
        if (!which('dpkg-query') || !which('apt-mark'))
            throw new SourceError('missing', 'APT is not installed');
        const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('packages.py');
        const result = await run(['/usr/bin/python3', '-I', '-B', helper.get_path()],
            {cancellable: this._scope.cancellable, timeoutMs: 30000});
        if (!result.ok)
            throw new SourceError('error', 'Could not load installed packages',
                result.stderr.includes('apt_pkg') ? 'Install python3-apt to read the local APT database.' : result.stderr.trim());
        return JSON.parse(result.stdout);
    }

    count(packages) {
        return packages.length;
    }

    destroy() {}
}
