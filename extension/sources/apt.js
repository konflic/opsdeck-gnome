// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import {SourceError} from '../lib/source.js';
import {run, which} from '../lib/subprocess.js';

// Breadth-first assignment puts shared packages at the shallowest level.
// Only the chosen parent crosses the Shell/window pipe. Full links are
// resolved from APT on expansion, including for packages in flat mode.
export function packageForest(packages) {
    const index = new Map(packages.map(p => [p.key, p]));
    const targets = new Set();
    for (const p of packages) {
        for (const key of p.dependencies)
            targets.add(key);
    }
    const queue = packages.filter(p => !p.auto || !targets.has(p.key));
    const parents = new Map(queue.map(p => [p.key, null]));
    let offset = 0;
    function assign() {
        while (offset < queue.length) {
            const parent = queue[offset++];
            for (const key of parent.dependencies) {
                const child = index.get(key);
                if (!child || parents.has(key))
                    continue;
                parents.set(key, parent.key);
                queue.push(child);
            }
        }
    }
    assign();
    // Disconnected cycles may have no manual root.
    for (const p of packages) {
        if (!parents.has(p.key)) {
            queue.push(p);
            parents.set(p.key, null);
            assign();
        }
    }
    return packages.map(({key, version, arch, section, size, auto}) =>
        ({key, version, arch, section, size, auto, parent: parents.get(key)}));
}

async function query(args, cancellable) {
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('packages.py');
    const result = await run(['/usr/bin/python3', '-I', '-B', helper.get_path(), ...args],
        {cancellable, timeoutMs: 30000});
    if (!result.ok) {
        const message = {'--links': 'Package links unavailable', '--sources': 'APT sources unavailable'}[args[0]];
        throw new SourceError('error', message ?? 'Could not load installed packages',
            result.stderr.includes('No module named') ? 'Install python3-apt to read the local APT database.'
                : 'Check your local APT configuration and refresh.');
    }
    return JSON.parse(result.stdout);
}

export class AptSource {
    visibleOnly = true;

    constructor(scope, settings) {
        this._scope = scope;
        this._settings = settings;
    }

    async fetch() {
        if (!which('dpkg-query') || !which('apt-mark'))
            throw new SourceError('missing', 'APT is not installed');
        const tree = this._settings.get_boolean('apt-tree');
        const packages = await query(tree ? [] : ['--flat'], this._scope.cancellable);
        return tree ? packageForest(packages) : packages;
    }

    fetchSources(cancellable) {
        return query(['--sources'], cancellable);
    }

    async fetchRow(item, cancellable) {
        const links = await query(['--links', item.key], cancellable);
        if (links.version !== item.version)
            throw new Error('Package changed. Refresh to see its dependencies.');
        return links;
    }

    count(packages) {
        return packages.length;
    }

    destroy() {}
}
