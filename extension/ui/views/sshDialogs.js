// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {banner, button, hbox, label, vbox} from '../widgets.js';

function field(box, caption, value = '', placeholder = '') {
    const group = vbox({spacing: 2, hexpand: true});
    group.append(label(caption, 'opsdeck-meta'));
    const entry = new Gtk.Entry({text: value, placeholder_text: placeholder, width_chars: 8,
        tooltip_text: caption, max_length: 256});
    group.append(entry);
    box.append(group);
    return entry;
}

function picker(box, caption, options, value) {
    if (value && !options.includes(value))
        options.push(value); // Preserve identities outside the discovered set.
    const menu = new Gtk.DropDown({model: Gtk.StringList.new(['OpenSSH default', ...options]),
        selected: options.indexOf(value) + 1, tooltip_text: caption, enable_search: options.length > 6});
    box.append(label(caption, 'opsdeck-meta'));
    box.append(menu);
    return () => options[menu.selected - 1] ?? '';
}

export class SshDialogs {
    constructor(view) {
        this.view = view;
        this.files = view.files;
    }

    close() {
        this.dialog?.response('cancel');
    }

    // Keep fields and validation errors visible until the action succeeds.
    _show(heading, fields, accept, run, destructive = false) {
        this.close();
        const dialog = new Adw.MessageDialog({transient_for: this.view.ctx.window, modal: true, heading});
        this.dialog = dialog;
        dialog.add_response('cancel', 'Cancel');
        dialog.close_response = dialog.default_response = 'cancel';
        const message = label('', 'error', {wrap: true, ellipsize: 0, visible: false});
        fields.append(message);
        const submit = button({label: accept, styleClass: destructive ? 'destructive-action' : 'suggested-action',
            onClick: async () => {
                submit.sensitive = false;
                try {
                    const next = await run();
                    if (this.dialog === dialog) {
                        this.close();
                        next?.();
                    }
                } catch (e) {
                    if (this.dialog === dialog) {
                        message.label = e.message;
                        message.visible = true;
                        submit.sensitive = true;
                    }
                }
            }});
        fields.append(submit);
        dialog.extra_child = fields;
        dialog.connect('response', () => {
            this.dialog = null;
            dialog.transient_for = null;
            dialog.destroy();
        });
        dialog.present();
    }

    async connection({config = null, row = null, key = null, draft = null} = {}) {
        const generation = this.view._generation;
        const values = draft ?? row?.values ?? {};
        const fields = vbox();
        let pairs = [];
        try {
            pairs = (await this.files.request('keys')).filter(k => k.pair);
        } catch (e) {
            fields.append(banner(e.message));
        }
        if (generation !== this.view._generation)
            return;
        const alias = config ? field(fields, 'Alias', values.alias, 'staging') : null;
        const host = field(fields, config ? 'Hostname or IP address' : 'Host or SSH alias', values.host,
            config ? 'staging.example.org' : 'bastion');
        const both = hbox();
        fields.append(both);
        const user = field(both, 'Username', values.user, 'SSH default');
        const port = field(both, 'Port', values.port, 'SSH default');
        port.input_purpose = Gtk.InputPurpose.DIGITS;
        const identity = picker(fields, 'Identity', pairs.map(k => `~/.ssh/${k.name}`),
            key ? `~/.ssh/${key.name}` : values.identity);
        if (!config) {
            this._show('New SSH connection', fields, 'Connect', async () => {
                const chosen = identity();
                const selected = pairs.find(k => `~/.ssh/${k.name}` === chosen);
                if (chosen && !selected)
                    throw new Error('This key is no longer available.');
                await this.files.connect({host: host.text.trim(), user: user.text.trim(), port: port.text.trim(), key: selected});
            });
            return;
        }
        const aliases = config.rows.map(r => r.values.alias).filter(a => a && a !== row?.values.alias);
        const jump = picker(fields, 'Jump host', aliases, values.jump);
        this._show(row ? 'Edit SSH host' : 'New SSH host', fields, 'Review changes', async () => {
            const updated = {alias: alias.text.trim(), host: host.text.trim(), user: user.text.trim(),
                port: port.text.trim(), identity: identity(), jump: jump()};
            return this.review(config, row, updated);
        });
    }

    async review(config, row, values, restore = false) {
        const data = {revision: config.revision, start: row?.start ?? null, values, restore};
        const {target, diff} = await this.files.request('preview', data);
        const remove = !values && !restore;
        const fields = vbox();
        fields.append(label(row ? `~/.ssh/config · ${row.title}` : '~/.ssh/config', 'opsdeck-meta'));
        const lines = vbox({spacing: 2});
        for (const line of diff.split('\n')) {
            const style = line.startsWith('+') ? 'success' : 'error';
            lines.append(label(line, `monospace ${style}`, {wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: 0, selectable: true, max_width_chars: 48}));
        }
        fields.append(new Gtk.ScrolledWindow({child: lines, min_content_width: 300, max_content_height: 240,
            propagate_natural_height: true, hscrollbar_policy: Gtk.PolicyType.NEVER}));
        if (row && row.values.alias !== values?.alias) {
            const refs = config.rows.filter(r => r.values.jump === row.values.alias);
            if (refs.length)
                fields.append(banner(`Used as a jump host by ${refs.map(r => r.title).join(', ')}.`));
        }
        if (values) {
            fields.append(button({label: 'Back to editor', onClick: () => {
                this.close();
                this.view.perform(() => this.connection({config, row, draft: values}));
            }}));
        }
        return () => this._show(restore ? 'Restore SSH config?' : remove ? 'Remove host?' : 'Review changes',
            fields, restore ? 'Restore' : remove ? 'Remove host' : 'Save changes', async () => {
                await this.files.request('save', {...data, target});
                this.view.refresh();
            }, remove || restore);
    }

    newKey() {
        const fields = vbox();
        const name = field(fields, 'Key name', '', 'id_ed25519_work');
        const comment = field(fields, 'Comment', '', 'Optional');
        fields.append(label('Create an Ed25519 pair in ~/.ssh. Set the passphrase in your terminal.',
            'opsdeck-meta', {wrap: true, ellipsize: 0, max_width_chars: 38}));
        this._show('New SSH key', fields, 'Create in terminal', async () => {
            await this.files.generate(name.text.trim(), comment.text.trim());
            this.view.ctx.toast('Refresh Keys after completing the terminal prompts.');
        });
    }

    async deleteKey(key) {
        const generation = this.view._generation;
        const fields = vbox();
        const paths = [`~/.ssh/${key.name}.pub`];
        if (key.pair)
            paths.unshift(`~/.ssh/${key.name}`);
        fields.append(label('Permanently delete these local files?', '', {wrap: true, ellipsize: 0}));
        for (const path of paths)
            fields.append(label(path, 'monospace', {wrap: true, ellipsize: 0, wrap_mode: Pango.WrapMode.CHAR}));
        try {
            const refs = await this.files.request('refs', {name: key.name});
            if (refs.length)
                fields.append(banner(`Referenced in ~/.ssh/config by ${refs.join(', ')}.`));
        } catch {
            fields.append(banner('Could not check references in SSH config.'));
        }
        if (generation !== this.view._generation)
            return;
        fields.append(banner('You may lose access. Remote authorizations stay in place.'));
        this._show(key.pair ? 'Delete key pair?' : 'Delete public key?', fields,
            key.pair ? 'Delete pair' : 'Delete public key', async () => {
                await this.files.request('delete', key);
                this.view.refresh();
            }, true);
    }
}
