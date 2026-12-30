// SPDX-License-Identifier: MIT

import Adw from 'gi://Adw?version=1';

import {matchesQuery} from '../../lib/format.js';
import {purgeArgs} from '../../sources/flatpak.js';
import {button, chip, copyButton, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

export class FlatpakView extends SourceView {
    constructor(ctx) {
        super(ctx, 'flatpak', {searchHint: 'Search apps, IDs, installations or remotes'});
    }

    build(list, apps) {
        const shown = apps.filter(a => matchesQuery(this.query, a.name, a.id, a.installation, a.origin, a.branch));
        if (!shown.length)
            this.emptyResult(list, 'opsdeck-flatpak', 'No Flatpak apps installed');
        for (const app of shown) {
            const row = hbox({hexpand: true});
            const info = vbox({hexpand: true, spacing: 2});
            info.append(label(app.name, 'opsdeck-row-title'));
            info.append(label([app.id, app.version].filter(Boolean).join(' · '), 'opsdeck-meta'));
            row.append(info);
            row.append(chip(app.installation));
            row.append(label(app.size ?? '', 'opsdeck-meta'));
            list.append(this.expandable(app.key, app.name, row, (box, actions) => {
                this.detail(box, 'App ID', app.id);
                this.detail(box, 'Installation', app.installation);
                this.detail(box, 'Source', app.origin);
                this.detail(box, 'Version', [app.version, app.branch, app.arch].filter(Boolean).join(' · '));
                this.loadDetails(app.key, box, app, (slot, runtime) => this.detail(slot, 'Runtime', runtime));
                actions.append(copyButton(() => app.id, 'Copy app ID', 'Copy ID'));
                const key = `purge:${app.key}`;
                const busy = this.ctx.isBusy(key);
                actions.append(button({label: busy ? 'Purging…' : 'Purge', styleClass: 'destructive-action',
                    sensitive: !busy && Boolean(purgeArgs(app)), onClick: () => this._confirm(app, key)}));
            }));
        }
    }

    _confirm(app, key) {
        const scope = app.installation === 'user' ? 'for this user' : 'for all users';
        const dialog = new Adw.MessageDialog({
            transient_for: this.actor.get_root(), modal: true, heading: `Purge ${app.name}?`,
            body: `Remove ${app.id} (${app.arch}, ${app.branch}) from ${app.installation} ${scope}?\n\n` +
                `This permanently deletes your local app data in ~/.var/app/${app.id} and resets its permissions. ` +
                'Other installations of this app may share that data.',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('purge', 'Purge');
        dialog.set_response_appearance('purge', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.default_response = dialog.close_response = 'cancel';
        dialog.connect('response', (_dialog, response) => {
            // GJS can finalize the dialog after its parent window has gone.
            dialog.transient_for = null;
            dialog.destroy();
            if (response === 'purge')
                this.ctx.runAction(this.id, key, () => this.ctx.hub.sources.flatpak.purge(app));
        });
        dialog.present();
    }
}
