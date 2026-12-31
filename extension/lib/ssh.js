// SPDX-License-Identifier: MIT
// GTK only. Do not send key or configuration data through the Shell channel.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {launchInTerminal, run, which} from './subprocess.js';

const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('ssh_files.py').get_path();
const command = ['/usr/bin/python3', '-IB', helper];
const sshDir = Gio.File.new_for_path(GLib.get_home_dir()).get_child('.ssh');

export function connectionArgs({host, user, port, key}) {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(host) && !GLib.hostname_is_ip_address(host))
        throw new Error('Enter a hostname, IP address or SSH alias.');
    const args = [];
    if (user) {
        if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(user))
            throw new Error('Check the username.');
        args.push('-l', user);
    }
    if (port) {
        if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
            throw new Error('Enter a port between 1 and 65535.');
        args.push('-p', port);
    }
    if (key) {
        if (!key.pair || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(key.name))
            throw new Error('Choose a verified key pair.');
        args.push('-o', 'IdentitiesOnly=yes', '-i', sshDir.get_child(key.name).get_path());
    }
    return [...args, '--', host];
}

export class SshFiles {
    constructor(scope) {
        this._scope = scope;
    }

    async request(action, data = {}) {
        const response = await run([...command, action], {input: JSON.stringify(data),
            cancellable: this._scope.cancellable, timeoutMs: 15000});
        if (!response.ok)
            throw new Error(response.timedOut ? 'SSH file operation timed out.' :
                'Could not run the SSH helper. Check that system Python 3 is installed.');
        const result = JSON.parse(response.stdout);
        if (result.error)
            throw new Error(result.error);
        return result.value;
    }

    async connect(options) {
        const ssh = which('ssh');
        if (!ssh)
            throw new Error('Install openssh-client to connect.');
        const args = connectionArgs(options);
        if (options.key)
            await this.request('verify', options.key);
        const result = await launchInTerminal([ssh, ...args], this._scope);
        if (!result.ok)
            throw new Error(result.message);
    }

    async generate(name, comment) {
        await this.request('check', {name, comment});
        const result = await launchInTerminal([...command, 'generate', name, comment], this._scope);
        if (!result.ok)
            throw new Error(result.message);
    }

    async openConfig() {
        await this.request('open');
        const editor = Gio.AppInfo.get_default_for_type('text/plain', false);
        if (!editor)
            throw new Error('No default text editor found.');
        const result = await run(['gio', 'launch', editor.get_filename(), sshDir.get_child('config').get_path()],
            {cancellable: this._scope.cancellable});
        if (!result.ok)
            throw new Error('Could not open ~/.ssh/config in the default editor.');
    }
}
