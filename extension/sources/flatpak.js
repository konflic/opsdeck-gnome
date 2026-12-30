// SPDX-License-Identifier: MIT

import {SourceError, actionResult} from '../lib/source.js';
import {run, which} from '../lib/subprocess.js';

const COLUMNS = 'application,arch,branch,installation,origin,name,version,size';
const ID = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+\.[A-Za-z_][A-Za-z0-9_-]*$/;
const PART = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;

export function parseFlatpaks(raw) {
    const apps = [];
    for (const line of raw.split('\n')) {
        const [id, arch, branch, installation, origin, name, version, size] = line.split('\t');
        if (!id || !arch || !branch || !installation)
            continue;
        apps.push({id, arch, branch, installation, origin, name: name || id, version, size,
            key: `${installation}/${id}/${arch}/${branch}`});
    }
    return apps.sort((a, b) => a.name.localeCompare(b.name));
}

// An omitted ref with --delete-data has much broader consequences. Always
// supply a single full app ref and an explicit installation, or refuse.
function appTarget({id, arch, branch, installation}) {
    if (!ID.test(id) || ![arch, branch, installation].every(s => typeof s === 'string' && PART.test(s)))
        return null;
    const target = ['user', 'system'].includes(installation) ? `--${installation}` : `--installation=${installation}`;
    return {target, ref: `app/${id}/${arch}/${branch}`};
}

export function purgeArgs(app) {
    const dest = appTarget(app);
    return dest ? ['uninstall', dest.target, '--app', '--delete-data', '--noninteractive', '--assumeyes', dest.ref] : null;
}

export class FlatpakSource {
    visibleOnly = true;

    constructor(scope) {
        this._scope = scope;
    }

    async fetch() {
        const bin = which('flatpak');
        if (!bin)
            throw new SourceError('missing', 'Flatpak is not installed');
        const result = await run([bin, 'list', '--app', `--columns=${COLUMNS}`],
            {cancellable: this._scope.cancellable, timeoutMs: 12000});
        if (!result.ok)
            throw new SourceError('error', result.stderr.trim() || 'Could not list Flatpak apps');
        return parseFlatpaks(result.stdout);
    }

    async fetchRow(app, cancellable) {
        const dest = appTarget(app);
        if (!dest)
            throw new Error('Invalid app reference');
        const result = await run([which('flatpak'), 'info', dest.target, '--show-runtime', dest.ref],
            {cancellable, timeoutMs: 12000});
        if (!result.ok)
            throw new Error('Runtime unavailable');
        return result.stdout.trim();
    }

    count(apps) {
        return apps.length;
    }

    async purge(app) {
        const args = purgeArgs(app);
        if (!args || !(await this.fetch()).some(a => a.key === app.key))
            return actionResult(false, 'Installation changed. Refresh and select the app again.');
        const result = await run([which('flatpak'), ...args],
            {cancellable: this._scope.cancellable, timeoutMs: 180000});
        return actionResult(result.ok, result.ok ? `Purged ${app.name}` :
            result.stderr.trim() || 'Flatpak could not remove this app. Refresh to check its status.');
    }

    destroy() {}
}
