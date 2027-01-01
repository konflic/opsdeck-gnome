// SPDX-License-Identifier: MIT
//
// Docker containers, images and volumes via the docker CLI (works with rootless and remote
// contexts too, since we inherit the user's docker config).

import {CancelledError} from '../lib/scope.js';
import {SourceError, actionResult} from '../lib/source.js';
import {launchInTerminal, run, which} from '../lib/subprocess.js';
import {matchesQuery} from '../lib/format.js';

const ID_RE = /^[0-9a-f]{12,64}$/;

function resourceTarget(kind, item) {
    if (kind === 'container' && ID_RE.test(item.id))
        return item.id;
    if (kind === 'image' && /^sha256:[0-9a-f]{64}$/.test(item.id))
        return item.id;
    if (kind === 'volume' && typeof item.name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(item.name))
        return item.name;
    throw new SourceError('error', 'Invalid Docker resource');
}

/**
 * @typedef {object} Container
 * @property {string} id
 * @property {string} name
 * @property {string} image
 * @property {string} state - running, exited, paused, restarting, created, dead
 * @property {string} status - human text, e.g. "Up 2 hours"
 * @property {boolean} running
 * @property {string|null} project - docker compose project, if any
 * @property {string[]} ports - published ports, e.g. "8080→80/tcp"
 * @property {PublishedPort[]} published
 *
 * @typedef {object} PublishedPort
 * @property {number} hostPort
 * @property {string} proto - tcp | udp | sctp
 * @property {string} containerPort - e.g. "80" or "3000-3002"
 *
 * @typedef {object} ContainerStats
 * @property {string} cpu - e.g. "7.75%"
 * @property {string} mem - e.g. "34MiB"
 * @property {number} memPct
 */

const MAX_RANGE = 1024; // don't expand absurd published port ranges

function* jsonRows(raw) {
    for (const line of raw.split('\n')) {
        if (!line.trim())
            continue;
        try {
            const row = JSON.parse(line);
            if (row && typeof row === 'object')
                yield row;
        } catch {
            // Some CLI versions include diagnostics alongside the JSON lines.
        }
    }
}

export function parseImages(raw) {
    const images = [];
    for (const row of jsonRows(raw)) {
        if (!row.ID)
            continue;
        const id = String(row.ID);
        const shortId = id.replace(/^sha256:/, '').slice(0, 12);
        const repo = row.Repository === '<none>' ? '' : row.Repository;
        const tag = row.Tag === '<none>' ? '' : row.Tag;
        const digest = row.Digest === '<none>' ? '' : row.Digest;
        const ref = repo && tag ? `${repo}:${tag}` : repo && digest ? `${repo}@${digest}` : '';
        images.push({id, shortId, digest, ref, name: ref || repo || 'Untagged image',
            size: row.Size, created: row.CreatedAt || row.CreatedSince});
    }
    return images;
}

export function parseVolumes(raw) {
    const volumes = [];
    for (const row of jsonRows(raw)) {
        if (!row.Name)
            continue;
        volumes.push({name: row.Name, driver: row.Driver, scope: row.Scope,
            mount: row.Mountpoint, project: parseLabels(row.Labels)['com.docker.compose.project']});
    }
    return volumes.sort((a, b) => a.name.localeCompare(b.name));
}

/** Parse `docker ps -a --format '{{json .}}'` (one JSON object per line). */
export function parseContainers(raw) {
    const out = [];
    for (const o of jsonRows(raw)) {
        const state = (o.State ?? '').toLowerCase() ||
            ((o.Status ?? '').startsWith('Up') ? 'running' : 'exited');
        out.push({
            id: String(o.ID ?? '').slice(0, 12),
            name: String(o.Names ?? '').split(',')[0].replace(/^\//, ''),
            created: o.CreatedAt ?? '',
            networks: o.Networks ?? '',
            image: o.Image ?? '',
            state,
            status: o.Status ?? state,
            running: state === 'running',
            project: parseLabels(o.Labels)['com.docker.compose.project'] ?? null,
            ports: publishedPorts(o.Ports ?? ''),
            published: parsePublished(o.Ports ?? ''),
        });
    }
    // Running first, then by name.
    return out.sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name));
}

export function parseLabels(labels) {
    const map = {};
    for (const pair of String(labels ?? '').split(',')) {
        const i = pair.indexOf('=');
        if (i > 0)
            map[pair.slice(0, i)] = pair.slice(i + 1);
    }
    return map;
}

/** "0.0.0.0:8080->80/tcp, :::8080->80/tcp, 5432/tcp" → ["8080→80/tcp"] */
export function publishedPorts(ports) {
    const out = new Set();
    for (const m of ports.matchAll(/:(\d+(?:-\d+)?)->(\d+(?:-\d+)?\/\w+)/g))
        out.add(`${m[1]}→${m[2]}`);
    return [...out];
}

/**
 * Structured published ports, one entry per host port (ranges expanded).
 * "0.0.0.0:8080->80/tcp, :::8080->80/tcp" → [{hostPort: 8080, proto: 'tcp', containerPort: '80'}]
 *
 * @returns {PublishedPort[]}
 */
export function parsePublished(ports) {
    const out = new Map();
    for (const m of ports.matchAll(/:(\d+)(?:-(\d+))?->(\d+(?:-\d+)?)\/(\w+)/g)) {
        const first = Number(m[1]);
        const last = m[2] ? Math.min(Number(m[2]), first + MAX_RANGE) : first;
        const cFirst = Number(m[3].split('-')[0]);
        for (let p = first; p <= last; p++) {
            const containerPort = m[2] ? String(cFirst + (p - first)) : m[3];
            out.set(`${m[4]}/${p}`, {hostPort: p, proto: m[4], containerPort});
        }
    }
    return [...out.values()];
}

/**
 * Index published host ports to the containers that own them.
 *
 * @param {Container[]} containers
 * @returns {Map<string, {name: string, containerPort: string, running: boolean}>} keyed "tcp/8080"
 */
export function hostPortIndex(containers) {
    const index = new Map();
    for (const c of containers ?? []) {
        for (const p of c.published ?? []) {
            const key = `${p.proto}/${p.hostPort}`;
            // Prefer a running container if a stopped one claims the same port.
            if (!index.has(key) || c.running)
                index.set(key, {name: c.name, containerPort: p.containerPort, running: c.running});
        }
    }
    return index;
}

/**
 * Parse `docker stats --no-stream --format '{{json .}}'`.
 *
 * @returns {Map<string, ContainerStats>} keyed by 12-char container id
 */
export function parseStats(raw) {
    const out = new Map();
    for (const o of jsonRows(raw)) {
        const id = String(o.ID ?? o.Container ?? '').slice(0, 12);
        if (!id)
            continue;
        out.set(id, {
            cpu: o.CPUPerc ?? '',
            mem: String(o.MemUsage ?? '').split('/')[0].trim(),
            memPct: parseFloat(o.MemPerc) || 0,
        });
    }
    return out;
}

/** Turn docker CLI stderr into a user-facing SourceError. */
export function classifyDockerError(stderr) {
    const s = stderr.trim();
    if (/permission denied/i.test(s)) {
        return new SourceError('permission', 'No permission to talk to Docker',
            'Add yourself to the "docker" group, then log out and back in.');
    }
    if (/cannot connect|failed to connect|is the docker daemon running|no such file or directory/i.test(s))
        return new SourceError('daemon', 'Docker daemon is not running', 'Start it with: systemctl start docker');
    return new SourceError('error', s.split('\n')[0] || 'docker failed');
}

export function matchesContainer(c, query) {
    return matchesQuery(query, c.name, c.image, c.project, c.id, ...c.ports);
}

export function canRemoveContainer(container) {
    return !container.running && ['created', 'exited', 'dead'].includes(container.state);
}

// Use the immutable local ID when starting, even if a tag has moved.
export function runImageArgs(image, interactive, command = []) {
    if (!/^sha256:[0-9a-f]{64}$/.test(image.id))
        return null;
    return ['run', '--pull=never', interactive ? '-it' : '--detach', image.id, ...command];
}

export class DockerSource {
    id = 'docker';

    // Settings that only change what's shown, not what's fetched.
    displayKeys = ['docker-show-stopped'];
    detailsRequireSelection = true;

    constructor(scope) {
        this._scope = scope;
    }

    // Only the selected list needs a request. The regular container poll
    // stays independent so panel counts and published ports remain current.
    async fetchDetails(kind) {
        if (kind === 'images')
            return parseImages(await this._list(['image', 'ls', '--no-trunc', '--digests']));
        if (kind === 'volumes')
            return parseVolumes(await this._list(['volume', 'ls']));

        return null;
    }

    async fetchRow(container, cancellable) {
        const docker = this._docker(container);
        if (!docker || !container.running)
            throw new Error('Container unavailable');
        // Omitting the ID would sample every running container.
        const r = await run([docker, 'stats', '--no-stream', '--format', '{{json .}}', container.id],
            {cancellable, timeoutMs: 15000});
        const stats = r.ok && parseStats(r.stdout).get(container.id);
        if (!stats)
            throw new Error('Resource usage unavailable');
        return stats;
    }

    async fetch() {
        return parseContainers(await this._list(['ps', '-a']));
    }

    _list(args) {
        return this._command([...args, '--format', '{{json .}}']);
    }

    async _command(args, timeoutMs = 8000, cancellable = this._scope.cancellable) {
        const docker = which('docker');
        if (!docker)
            throw new SourceError('missing', 'Docker is not installed');
        const r = await run([docker, ...args], {cancellable, timeoutMs});
        if (r.cancelled)
            throw new CancelledError();
        if (!r.ok) {
            if (r.timedOut)
                throw new SourceError('daemon', 'Docker did not respond in time', 'Check the daemon and refresh.');
            throw classifyDockerError(r.stderr);
        }
        return r.stdout;
    }

    count(containers) {
        return containers.filter(c => c.running).length;
    }

    /** The docker binary, if `container` is a well-formed target. */
    _docker(container) {
        return ID_RE.test(container?.id ?? '') ? which('docker') : null;
    }

    /** @param {'start'|'stop'|'restart'} verb */
    async act(verb, container) {
        const docker = this._docker(container);
        if (!docker || !['start', 'stop', 'restart'].includes(verb))
            return actionResult(false, 'Invalid docker action');
        const argv = [docker, verb];
        if (verb !== 'start')
            argv.push('-t', '10');
        argv.push(container.id);
        const r = await run(argv, {cancellable: this._scope.cancellable, timeoutMs: 30000});
        return r.ok
            ? actionResult(true, `${verb} ${container.name}`)
            : actionResult(false, r.stderr.trim().split('\n')[0] || `docker ${verb} failed`);
    }

    async runImage(image, interactive, command) {
        const docker = which('docker');
        const args = runImageArgs(image, interactive, command);
        if (!docker || !args)
            return actionResult(false, 'Invalid Docker image');
        if (interactive)
            return launchInTerminal([docker, ...args], this._scope);
        const r = await run([docker, ...args], {cancellable: this._scope.cancellable, timeoutMs: 30000});
        return actionResult(r.ok, r.ok ? `Started container ${r.stdout.trim().slice(0, 12)}`
            : r.stderr.trim() || 'Docker could not start the container');
    }

    inspect(kind, item, cancellable) {
        return this._command([kind, 'inspect', '--', resourceTarget(kind, item)], 15000, cancellable);
    }

    async context() {
        const context = (await this._command(['context', 'show'])).trim();
        if (!context)
            throw new SourceError('error', 'Could not identify the active Docker context');
        return context;
    }

    async _checkContext(context) {
        if (context !== await this.context())
            throw new SourceError('error', 'Docker context changed. Refresh and try again.');
    }

    async prune(context) {
        await this._checkContext(context);
        // The dashboard already confirmed the default prune. Never include volumes or --all.
        const output = await this._command(['system', 'prune', '--force'], 120000);
        return actionResult(true, output.match(/^Total reclaimed space: .+$/m)?.[0] ?? 'Docker prune completed');
    }

    async remove(kind, item, context) {
        let target = resourceTarget(kind, item);
        const args = [kind, 'rm'];
        if (kind === 'container' && !canRemoveContainer(item))
            return actionResult(false, 'Stop the container before removing it.');
        if (kind === 'image') {
            // The confirmation may have been open while a tag was reassigned.
            target = item.ref || item.id;
            if (typeof target !== 'string' || target.startsWith('-') || !(await this.fetchDetails('images')).some(i =>
                i.id === item.id && i.ref === item.ref && i.digest === item.digest))
                return actionResult(false, 'Image changed. Refresh and select the image again.');
            args.push('--no-prune');
        }
        await this._checkContext(context);
        await this._command([...args, '--', target], 60000);
        return actionResult(true, `Removed ${item.name || target}`);
    }

    interactive(container) {
        if (container.running)
            return this._inTerminal(container, docker => [docker, 'attach', '--sig-proxy=false', container.id]);
        if (['created', 'exited'].includes(container.state))
            return this._inTerminal(container, docker => [docker, 'start', '--attach', '--interactive', container.id]);
        return actionResult(false, 'Container is not ready for an interactive session');
    }

    /** Open an interactive shell in the container in a terminal window. */
    openShell(container) {
        return this._inTerminal(container, docker => [docker, 'exec', '-it', container.id, 'sh', '-c',
            'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi']);
    }

    /** Follow the container's logs in a terminal window. */
    openLogs(container) {
        return this._inTerminal(container, docker => [docker, 'logs', '--follow', '--tail', '200', container.id]);
    }

    async _inTerminal(container, argvFor) {
        const docker = this._docker(container);
        if (!docker)
            return actionResult(false, 'Invalid container');
        return launchInTerminal(argvFor(docker), this._scope);
    }

    destroy() {}
}
