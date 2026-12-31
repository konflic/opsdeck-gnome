// SPDX-License-Identifier: MIT

import Gdk from 'gi://Gdk?version=4.0';

import {matchesQuery} from '../../lib/format.js';
import {SshFiles} from '../../lib/ssh.js';
import {formatEndpoint} from '../../lib/sockets.js';
import {matchesSession} from '../../sources/ssh.js';
import {banner, button, chip, copyButton, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';
import {SshDialogs} from './sshDialogs.js';

const TABS = {
    sessions: ['Sessions', 'Filter by user, host, TTY or port', 'New connection'],
    hosts: ['Hosts', 'Filter by alias, host, user or key', 'New host'],
    keys: ['Keys', 'Filter by name, comment or fingerprint', 'New key'],
};

const FORWARD_KIND = {L: ['LOCAL', 'in'], R: ['REMOTE', 'out'], D: ['SOCKS', 'muted']};

/** "8080" → "localhost:8080"; keep explicit bind addresses. */
function listenAddress(listen) {
    return /^\d+$/.test(listen) ? `localhost:${listen}` : listen;
}

function describeForward(f, via) {
    const what = f.type === 'D' ? `SOCKS proxy on ${listenAddress(f.listen)}`
        : f.type === 'L' ? `${listenAddress(f.listen)} → ${f.to}`
            : `remote ${f.listen} → ${f.to ?? 'SOCKS'}`;
    return `${what} (via ${via})`;
}

export class SshView extends SourceView {
    constructor(ctx) {
        super(ctx, 'ssh', {searchHint: TABS.sessions[1]});
        this.files = new SshFiles(ctx.scope);
        this._dialogs = new SshDialogs(this);
        this._tab = 'sessions';
        this._generation = 0;
        this._tabs = hbox({css_classes: ['opsdeck-toolbar']});
        this.actor.prepend(this._tabs);
        this._buttons = {};
        for (const [id, [title]] of Object.entries(TABS)) {
            const tab = button({label: title, styleClass: 'opsdeck-button opsdeck-column',
                onClick: () => this._select(id)});
            tab.hexpand = true;
            this._tabs.append(tab);
            this._buttons[id] = tab;
        }
        this._add = button({label: 'New connection', styleClass: 'suggested-action', onClick: () => {
            if (this._tab === 'keys')
                this._dialogs.newKey();
            else
                this.perform(() => this._dialogs.connection({config: this._tab === 'hosts' ? this._data : null}));
        }});
        this.addToolbarButton(this._add);
        ctx.window.connect('notify::is-active', () => {
            if (ctx.window.is_active && this.actor.get_mapped() && this._tab !== 'sessions' && !this._dialogs.dialog)
                this.refresh();
        });
    }

    _select(id) {
        if (this._tab === id)
            return;
        this.cancelDetails();
        this._tab = id;
        this.ctx.scrollTop();
        this._entry.placeholder_text = TABS[id][1];
        this._entry.set_text('');
        this.render();
    }

    cancelDetails() {
        super.cancelDetails();
        this._generation++;
        this._dialogs.close();
        this._pending = this._data = this._error = null;
    }

    refresh() {
        if (this._tab === 'sessions') {
            this.ctx.hub.refresh('ssh');
            return;
        }
        this._pending = this._data = this._error = null;
        this.render();
    }

    async perform(fn) {
        try {
            await fn();
        } catch (e) {
            if (!this.ctx.scope.disposed)
                this.ctx.toast(e.message);
        }
    }

    async _load() {
        const request = this.files.request(this._tab);
        this._pending = request;
        try {
            const data = await request;
            if (this._pending === request)
                this._data = data;
        } catch (e) {
            if (this._pending === request)
                this._error = e.message;
        }
        if (this._pending === request && !this.ctx.scope.disposed) {
            this._pending = null;
            this.render();
        }
    }

    _renderList() {
        this._tabs.visible = this.ctx.hub.state.ssh.enabled;
        for (const [id, tab] of Object.entries(this._buttons))
            tab[id === this._tab ? 'add_css_class' : 'remove_css_class']('checked');
        this._add.label = TABS[this._tab][2];
        this._add.sensitive = this._tab === 'sessions' || Boolean(this._data);
        if (!this._tabs.visible || this._tab === 'sessions') {
            super._renderList();
            this._toolbar.visible = this._tabs.visible;
            return;
        }
        this._toolbar.visible = true;
        if (!this._data && !this._error && !this._pending)
            this._load();
        if (this._tab === 'hosts') {
            const controls = hbox();
            controls.append(label('~/.ssh/config', 'opsdeck-heading', {hexpand: true}));
            if (this._data?.exists || this._error)
                controls.append(button({label: 'Open config', onClick: () => this.perform(() => this.files.openConfig())}));
            if (this._data?.backup)
                controls.append(button({label: 'Restore backup…', onClick: () => this._review(null, null, true)}));
            this._list.append(controls);
        }
        if (!this._data) {
            this._list.append(emptyState({iconName: this._error ? 'opsdeck-error' : null,
                title: this._error || 'Loading…'}));
        } else if (this._tab === 'hosts') {
            if (this._data.complex)
                this._list.append(banner('Match and Include rules are preserved. Only local Host blocks are listed.'));
            const rows = this._data.rows.filter(r => matchesQuery(this.query, r.title, ...Object.values(r.values)));
            this.renderFiltered(this._list, rows, row => this._hostRow(row), {emptyIcon: 'opsdeck-ssh',
                emptyTitle: 'No saved hosts', emptyHint: 'Choose New host to add an SSH alias.'});
        } else {
            const rows = this._data.filter(k => matchesQuery(this.query, k.name, k.type, k.comment, k.fingerprint));
            this.heading(this._list, `~/.ssh · ${rows.length}`);
            this.renderFiltered(this._list, rows, key => this._keyRow(key), {emptyIcon: 'opsdeck-ssh',
                emptyTitle: 'No public keys found', emptyHint: 'Choose New key to create a key pair.'});
        }
    }

    _summary(tag, title, meta, variant) {
        const row = hbox({hexpand: true});
        row.append(chip(tag, variant));
        const info = vbox({hexpand: true, css_classes: ['opsdeck-row-info']});
        info.append(label(title, 'opsdeck-row-title'));
        info.append(label(meta, 'opsdeck-meta'));
        row.append(info);
        return row;
    }

    _review(row, values, restore = false) {
        const generation = this._generation;
        this.perform(async () => {
            const show = await this._dialogs.review(this._data, row, values, restore);
            if (generation === this._generation)
                show();
        });
    }

    _hostRow(row) {
        const {alias, host, port, user, identity, jump} = row.values;
        const target = (user ? user + '@' : '') + (host || row.title) + (port ? ':' + port : '');
        const summary = this._summary(row.readonly ? 'READ ONLY' : 'HOST', row.title,
            target + (jump ? ' · via ' + jump : ''), row.readonly ? 'muted' : 'in');
        return this.expandable(`host:${row.start}:${row.title}`, row.title, summary, (details, actions) => {
            this.detail(details, 'HostName', host);
            this.detail(details, 'User', user);
            this.detail(details, 'Port', port);
            this.detail(details, 'IdentityFile', identity);
            this.detail(details, 'ProxyJump', jump);
            if (alias)
                actions.append(button({label: 'Connect', onClick: () => this.perform(() => this.files.connect({host: alias}))}));
            if (row.readonly) {
                this.detail(details, 'Editing', 'Use Open config for complex or repeated blocks.');
                return;
            }
            actions.append(button({label: 'Edit…',
                onClick: () => this.perform(() => this._dialogs.connection({config: this._data, row}))}));
            actions.append(button({label: 'Remove…', styleClass: 'opsdeck-button opsdeck-button-danger',
                onClick: () => this._review(row, null)}));
        });
    }

    _keyRow(key) {
        const summary = this._summary(key.pair ? 'PAIR' : 'PUBLIC', key.name,
            [key.type, key.comment].filter(Boolean).join(' · '), key.pair ? 'in' : 'muted');
        return this.expandable(`key:${key.name}`, key.name, summary, (details, actions) => {
            this.detail(details, 'Public file', `~/.ssh/${key.name}.pub`);
            this.detail(details, 'Fingerprint', key.fingerprint);
            actions.append(button({label: 'Copy public key', onClick: () => this.perform(async () => {
                const text = await this.files.request('copy', key);
                Gdk.Display.get_default().get_clipboard().set(text);
                this.ctx.toast('Public key copied.');
            })}));
            if (key.pair)
                actions.append(button({label: 'Connect…', onClick: () => this.perform(() => this._dialogs.connection({key}))}));
            actions.append(button({label: 'Remove…', styleClass: 'opsdeck-button opsdeck-button-danger',
                onClick: () => this.perform(() => this._dialogs.deleteKey(key))}));
        });
    }

    build(list, {incoming, outgoing}) {
        const inc = incoming.filter(s => matchesSession(s, this.query));
        const out = outgoing.filter(s => matchesSession(s, this.query));

        if (!inc.length && !out.length) {
            this.emptyResult(list, 'opsdeck-ssh', 'No SSH sessions',
                'Remote logins to this machine and ssh connections you open appear here.');
            return;
        }

        const tunnels = out.flatMap(s => s.forwards.map(f => ({f, s})));
        if (tunnels.length) {
            this.heading(list, `Tunnels · ${tunnels.length}`);
            for (const {f, s} of tunnels)
                list.append(this._tunnelRow(f, s));
        }
        if (inc.length) {
            this.heading(list, `Incoming · ${inc.length}`);
            for (const s of inc)
                list.append(this._row(s, `${s.user}@${s.from}`, `${s.tty} · since ${s.since}`));
        }
        if (out.length) {
            this.heading(list, `Outgoing · ${out.length}`);
            for (const s of out) {
                const peer = formatEndpoint(s.host, s.port);
                const fw = s.forwards.length ? ` · ${s.forwards.length} tunnel${s.forwards.length > 1 ? 's' : ''}` : '';
                list.append(this._row(s, s.target, `${peer} · PID ${s.pid}${fw}`));
            }
        }
    }

    _tunnelRow(f, session) {
        const [kind, variant] = FORWARD_KIND[f.type];
        // Short listen address as the title; where it leads on the second line.
        const title = f.type === 'R' ? `remote :${f.listen}` : listenAddress(f.listen);
        const to = f.type === 'D' ? 'SOCKS proxy' : `→ ${f.to ?? 'SOCKS proxy'}`;
        const row = this._summary(kind, title, `${to} · via ${session.target}`, variant);

        const key = `${session.pid}/${f.type}/${f.listen}/${f.to}`;
        return this.expandable(key, title, row, (details, actions) => {
            this.detail(details, 'Listen', f.type === 'R' ? title : listenAddress(f.listen));
            this.detail(details, 'Target', f.to ?? 'SOCKS proxy');
            this.detail(details, 'Via', `${session.target} · PID ${session.pid}`);
            this.detail(details, 'End', 'Closes this SSH session and all its tunnels.');
            actions.append(copyButton(() => describeForward(f, session.target), 'Copy tunnel details', 'Copy details'));
            actions.append(copyButton(() => f.listen, 'Copy listen address', 'Copy listen'));
            const localPort = f.type === 'L' ? f.listen.match(/(\d+)$/)?.[1] : null;
            if (localPort)
                actions.append(this.openUrlButton(`http://localhost:${localPort}`, `Open localhost:${localPort} in browser`));
            this._endAction(key, actions, session, `${session.target} (closes its tunnels)`);
        });
    }

    _row(session, title, meta) {
        const row = this._summary(session.direction.toUpperCase(), title, meta, session.direction);
        const incoming = session.direction === 'in';
        const key = incoming ? `${title}/${session.tty}/${session.since}` : `${title}/${session.pid}`;
        return this.expandable(key, title, row, (details, actions) => {
            if (incoming) {
                this.detail(details, 'Login', session.user);
                this.detail(details, 'From', session.from);
                this.detail(details, 'Terminal', `${session.tty} · since ${session.since}`);
            } else {
                this.detail(details, 'Target', session.target);
                this.detail(details, 'Remote', formatEndpoint(session.host, session.port));
                if (session.local)
                    this.detail(details, 'Local', formatEndpoint(session.local.host, session.local.port));
                this.detail(details, 'Client', `ssh · PID ${session.pid}`);
                for (const f of session.forwards)
                    this.detail(details, FORWARD_KIND[f.type][0], `${f.listen} → ${f.to ?? 'SOCKS proxy'}`);
            }
            actions.append(copyButton(() => session.from ?? session.host, 'Copy host', 'Copy host'));
            actions.append(copyButton(() => title, 'Copy SSH target', 'Copy target'));
            this._endAction(key, actions, session, title);
        });
    }

    _endAction(key, actions, session, title) {
        if (session.direction === 'in') {
            actions.append(this._endButton(session, title));
            return;
        }
        this.loadDetails(key, actions, session, (slot, own) =>
            slot.append(this._endButton({...session, own}, title)));
    }

    _endButton(session, title) {
        if (!session.own)
            return label('other user', 'opsdeck-meta');
        return this.actionButton({
            key: `ssh:end:${session.direction === 'in' ? `in:${session.tty}` : `out:${session.pid}`}`,
            text: 'End', confirmText: 'End?', busyText: 'Ending…', variant: 'danger',
            accessibleName: `End SSH session ${title}`,
            run: () => this.ctx.hub.sources.ssh.terminate(session),
        });
    }
}
