// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Scope} from '../lib/scope.js';
import {actionResult} from '../lib/source.js';
import {launchInTerminal, run, self, which} from '../lib/subprocess.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.File.prototype, 'trash_async');

const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const ATTRS = 'standard::name,standard::type,id::file,etag::value,time::changed,time::changed-usec';
const DEFAULT_CONFIG = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_home_dir(), '.kube', 'config']));
const MAX_JOBS = 4;

// Print only names and whether a server is configured. Even redacted config
// JSON can contain sensitive exec arguments and environment variables.
const METADATA = 'go-template={{printf "%q" (index . "current-context")}}\n' +
    '{{range .clusters}}{{if .cluster.server}}{{printf "%q\\n" .name}}{{end}}{{end}}' +
    '{{range .contexts}}{{printf "[%q,%q]\\n" .name .context.cluster}}{{end}}';

function revision(info) {
    if (info.get_file_type() !== Gio.FileType.REGULAR)
        return null;
    return ['id::file', 'etag::value', 'time::changed', 'time::changed-usec']
        .map(key => info.get_attribute_as_string(key)).join('/');
}

function unchanged(file) {
    try {
        return file.dir.query_file_type(NOFOLLOW, null) === Gio.FileType.DIRECTORY &&
            revision(file.handle.query_info(ATTRS, NOFOLLOW, null)) === file.version;
    } catch {
        return false;
    }
}

function defaultConfigId() {
    try {
        return DEFAULT_CONFIG.query_info('id::file', Gio.FileQueryInfoFlags.NONE, null).get_attribute_string('id::file');
    } catch {
        return null;
    }
}

async function userShell(cancellable) {
    const executable = path => path && GLib.path_is_absolute(path) &&
        GLib.file_test(path, GLib.FileTest.IS_REGULAR) && GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE);
    const shell = GLib.getenv('SHELL');
    if (executable(shell))
        return shell;
    const account = await run(['/usr/bin/getent', 'passwd', String(self().uid)], {cancellable});
    const loginShell = account.stdout.trim().split(':')[6];
    return executable(loginShell) ? loginShell : '/bin/sh';
}

function contexts(output) {
    const [current, ...items] = output.trim().split('\n').map(line => JSON.parse(line));
    const clusters = new Set(items.filter(item => typeof item === 'string'));
    return items.filter(Array.isArray).map(([name, cluster]) => ({
        name, cluster, current: name === current,
        error: name && cluster && clusters.has(cluster) ? '' : 'Missing context, cluster or API server',
    }));
}

// Only direct transport failures qualify a file for bulk cleanup. A credential
// helper can itself fail with a network error unrelated to the cluster.
function connectivity(result) {
    if (result.ok)
        return {status: 'Reachable'};
    if (result.timedOut)
        return {error: 'kubectl timed out'};
    const message = result.stderr.trim();
    if (/getting credentials|exec plugin|executable .* not found|auth provider/i.test(message))
        return {error: 'Credential helper failed'};
    if (/x509:|tls:|certificate/i.test(message))
        return {error: 'Check the TLS certificate'};
    if (/Error from server|Unauthorized|Forbidden|You must be logged in|server has asked for .*credentials/i.test(message))
        return {status: 'Reachable', error: 'API returned an error. Check access and server readiness.'};
    if (/^The connection to the server .* was refused/i.test(message) ||
        /^Unable to connect to the server: (dial tcp|net\/http:|context deadline exceeded)/i.test(message)) {
        if (/connection refused|was refused/i.test(message))
            return {status: 'Unreachable', error: 'Connection refused'};
        if (/no such host|temporary failure in name resolution|lookup .+: server misbehaving/i.test(message))
            return {status: 'Unreachable', error: 'DNS lookup failed'};
        if (/no route to host|network is unreachable|i\/o timeout|deadline exceeded|timeout (awaiting|exceeded)/i.test(message))
            return {status: 'Unreachable', error: 'Network unavailable or request timed out'};
    }
    return {error: 'Could not verify the connection with kubectl'};
}

function nodeCounts(nodes) {
    let ready = 0;
    let control = 0;
    for (const node of nodes) {
        const labels = node.metadata?.labels ?? {};
        if (Object.hasOwn(labels, 'node-role.kubernetes.io/control-plane') ||
            Object.hasOwn(labels, 'node-role.kubernetes.io/master'))
            control++;
        if (node.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True'))
            ready++;
    }
    return {nodes: `${ready}/${nodes.length}`, control: control || 'Unknown'};
}

function json(result) {
    try {
        return result.ok ? JSON.parse(result.stdout) : null;
    } catch {
        return null;
    }
}

async function probe(kubectl, context) {
    const check = (...args) => kubectl('--context', context.name, '--request-timeout=5s', ...args);
    const api = connectivity(await check('get', '--raw=/readyz'));
    if (api.status !== 'Reachable')
        return api;

    const identity = await check('auth', 'whoami', '-o', 'json');
    const nodes = await check('get', 'nodes', '-o', 'json');
    const user = json(identity)?.status?.userInfo?.username;
    const items = json(nodes)?.items;
    const unavailable = /forbidden/i.test(nodes.stderr) ? 'Restricted' : 'Unknown';
    const counts = Array.isArray(items) ? nodeCounts(items) : {nodes: unavailable, control: unavailable};
    return {...api, user: user || 'Unknown', ...counts};
}

export class KubernetesSource {
    constructor(settings) {
        this._settings = settings;
        this.files = new Map();
        this.errors = [];
    }

    start(changed, priority) {
        this._scope = new Scope();
        this._changed = changed;
        this._priority = priority;
        this._queue = [];
        this._running = 0;
        this._monitors = [];
        this._debounce = 0;
        this._foldersId = this._settings.connect('changed::kubernetes-folders', () => {
            this.stop();
            this.start(changed, priority);
            changed();
        });
        this.dirs = [...new Set(this._settings.get_strv('kubernetes-folders'))]
            .filter(path => GLib.path_is_absolute(path)).map(path => Gio.File.new_for_path(path));
        for (const dir of this.dirs) {
            try {
                const monitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
                monitor.connect('changed', () => this._rescanSoon());
                this._monitors.push(monitor);
            } catch {
                // Missing directories are retried on the next periodic scan.
            }
        }
        this._scope.interval(120, () => {
            if (!this.busy)
                this.refresh();
        });
        this.refresh();
    }

    stop() {
        if (!this._scope)
            return;
        this._scope.dispose();
        this._scope = null;
        this._settings.disconnect(this._foldersId);
        for (const monitor of this._monitors)
            monitor.cancel();
        for (const file of this.files.values())
            file.cancel.cancel();
        this.files.clear();
        this.errors = [];
        this._queue = [];
        this._running = 0;
        this._scanning = false;
    }

    get busy() {
        return this._scanning || this._running > 0;
    }

    _rescanSoon() {
        if (!this._scope)
            return;
        this._scope.clear(this._debounce);
        this._debounce = this._scope.timeout(250, () => this.refresh(false));
    }

    async _list(dir, scope) {
        const files = [];
        if (dir.query_file_type(NOFOLLOW, null) !== Gio.FileType.DIRECTORY)
            throw new Error('Invalid folder');
        const list = await dir.enumerate_children_async(ATTRS, NOFOLLOW, GLib.PRIORITY_DEFAULT, scope.cancellable);
        try {
            for (;;) {
                // eslint-disable-next-line no-await-in-loop -- one cursor, read in batches
                const batch = await list.next_files_async(100, GLib.PRIORITY_DEFAULT, scope.cancellable);
                if (!batch.length)
                    return files;
                for (const info of batch) {
                    const name = info.get_name();
                    const version = revision(info);
                    if (!version || name.startsWith('.') || /[\r\n]/.test(name) ||
                        !/^(?:config|kubeconfig|.+-kubeconfig|.+\.(?:kubeconfig|ya?ml|json))$/i.test(name))
                        continue;
                    const handle = dir.get_child(name);
                    files.push({dir, name, handle, version, path: handle.get_path(), id: info.get_attribute_string('id::file')});
                }
            }
        } finally {
            list.close(null);
        }
    }

    async refresh(force = true) {
        if (!this._scope)
            return;
        if (this._scanning) {
            this._rescanSoon();
            return;
        }
        const scope = this._scope;
        this._scanning = true;
        const results = await Promise.allSettled(this.dirs.map(dir => this._list(dir, scope)));
        if (scope.disposed)
            return;
        this._scanning = false;
        this.errors = [];
        this._defaultId = defaultConfigId();
        const next = new Map();
        results.forEach((result, i) => {
            if (result.status === 'rejected') {
                this.errors.push(`Cannot read folder · ${this.dirs[i].get_path()}`);
                return;
            }
            for (const candidate of result.value) {
                const old = this.files.get(candidate.path);
                const same = old?.version === candidate.version;
                if (same && (!force || old.pending || old.ignore)) {
                    next.set(candidate.path, old);
                    continue;
                }
                next.set(candidate.path, this._schedule(candidate, same ? old : null));
            }
        });
        for (const [path, file] of this.files) {
            if (next.get(path) !== file)
                file.cancel.cancel();
        }
        this.files = next;
        this._changed();
        this._pump();
    }

    // Keep the last snapshot on screen while rechecking an unchanged file.
    // Replacing the file object also invalidates any open removal confirmation.
    _schedule(candidate, old, urgent = false) {
        const rows = old && !old.error ? old.rows.map(row => ({...row})) : [];
        const file = {...candidate, cancel: new Gio.Cancellable(), error: '', rows, pending: 0};
        const jobs = rows.length ? rows.filter(row => row.checked).map(row => ({file, row})) : [{file}];
        file.pending = jobs.length;
        if (urgent)
            this._queue.unshift(...jobs);
        else
            this._queue.push(...jobs);
        return file;
    }

    retry(file) {
        if (file.pending || this.files.get(file.path) !== file)
            return;
        this.files.set(file.path, this._schedule(file, file, true));
        this._changed();
        this._pump();
    }

    _pump() {
        const scope = this._scope;
        while (this._running < MAX_JOBS && this._queue.length) {
            const index = this._queue.findIndex(job => this._priority(job.file, job.row));
            const [job] = this._queue.splice(Math.max(0, index), 1);
            const {file} = job;
            if (file.cancel.is_cancelled())
                continue;
            this._running++;
            this._check(file, job.row).catch(() => {
                file.error = 'Could not read kubeconfig or server response';
            }).finally(() => {
                if (scope.disposed)
                    return;
                this._running--;
                file.pending--;
                this._changed();
                this._pump();
            });
        }
    }

    async _check(file, row) {
        const kubectl = (...args) => {
            if (file.cancel.is_cancelled() || !unchanged(file)) {
                if (!file.cancel.is_cancelled())
                    this._rescanSoon();
                throw new Error('File changed during check');
            }
            return run([which('kubectl') ?? 'kubectl', '--kubeconfig', file.path, ...args],
                {cancellable: file.cancel, timeoutMs: 8000});
        };
        if (row) {
            const result = await probe(kubectl, row);
            if (!file.cancel.is_cancelled() && unchanged(file)) {
                Object.assign(row, {status: null, error: '', nodes: null, control: null, user: null},
                    result, {checked: Date.now()});
            } else if (!file.cancel.is_cancelled()) {
                file.error = 'File changed during check';
                this._rescanSoon();
            }
            return;
        }

        const result = await kubectl('config', 'view', '-o', METADATA);
        if (file.cancel.is_cancelled())
            return;
        if (result.ok)
            file.rows = contexts(result.stdout);
        if (!file.rows.length) {
            if (/\.ya?ml$|\.json$/i.test(file.name) && (result.ok || /no kind .* is registered/i.test(result.stderr)))
                file.ignore = true;
            else
                file.error = 'Invalid kubeconfig or no contexts';
            return;
        }
        for (const context of file.rows) {
            if (!context.error) {
                file.pending++;
                this._queue.push({file, row: context});
            }
        }
    }

    async openTerminal(file, row) {
        const scope = this._scope;
        if (!scope || !file.rows.includes(row) || row.status !== 'Reachable')
            return actionResult(false, 'Choose a reachable cluster.');
        if (file.path.includes(GLib.SEARCHPATH_SEPARATOR_S))
            return actionResult(false, 'KUBECONFIG treats a colon in the path as a separator. Rename the file or folder first.');
        const shell = await userShell(scope.cancellable);
        if (scope.disposed || this.files.get(file.path) !== file || !unchanged(file))
            return actionResult(false, 'The kubeconfig changed. Refresh and try again.');
        // Set the variable inside the terminal, including for terminals that
        // hand the command to an existing server with its own environment.
        return launchInTerminal(['/usr/bin/env', `KUBECONFIG=${file.path}`, shell], scope);
    }

    isDefault(file) {
        return file.handle.equal(DEFAULT_CONFIG) || file.id === this._defaultId;
    }

    canRemove(file) {
        // Wait for discovery to distinguish kubeconfigs from unrelated manifests.
        return this.files.get(file.path) === file && !file.ignore && (file.rows.length > 0 || !file.pending);
    }

    eligible(file) {
        return this.canRemove(file) && !this.isDefault(file) && !file.pending && !file.error &&
            file.rows.length > 0 && file.rows.every(row => row.status === 'Unreachable');
    }

    async trash(files, {bulk = true} = {}) {
        const report = {moved: 0, skipped: 0, failed: 0, issues: []};
        const scope = this._scope;
        for (const file of files) {
            const allowed = bulk ? this.eligible(file) && file.id !== defaultConfigId()
                : files.length === 1 && this.canRemove(file);
            if (!scope || scope.disposed || !allowed || !unchanged(file)) {
                report.skipped++;
                report.issues.push(`${file.path} · Changed or no longer eligible`);
                continue;
            }
            try {
                // eslint-disable-next-line no-await-in-loop -- revalidate immediately before each move
                await file.handle.trash_async(GLib.PRIORITY_DEFAULT, scope.cancellable);
                file.cancel.cancel();
                report.moved++;
            } catch {
                report.failed++;
                report.issues.push(`${file.path} · Could not move to Trash`);
            }
        }
        if (scope && !scope.disposed)
            this.refresh(false);
        return report;
    }
}
