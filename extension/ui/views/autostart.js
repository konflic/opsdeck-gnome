// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {matchesQuery} from '../../lib/format.js';
import {banner, button, chip, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

export class AutostartView extends SourceView {
    constructor(ctx) {
        super(ctx, 'autostart', {searchHint: 'Search startup apps'});
        this._source = ctx.hub.sources.autostart;
        this._filter = new Gtk.DropDown({model: Gtk.StringList.new(['Apps', 'All entries', 'Enabled', 'Disabled', 'Background'])});
        this._filter.connect('notify::selected', () => {
            this.ctx.scrollTop();
            this.render();
        });
        this.addToolbarButton(this._filter);
        this.addToolbarButton(button({label: 'Add app', styleClass: 'suggested-action', onClick: () => this._edit()}));
    }

    cancelDetails() {
        super.cancelDetails();
        this._snapshot = null;
        this._dialog?.response('cancel');
    }

    refresh() {
        this._snapshot = null;
        this.render();
    }

    _renderList() {
        if (!this.ctx.hub.state.autostart.enabled)
            return super._renderList();
        this._toolbar.visible = true;
        this._snapshot ??= this._source.list();
        const {entries, errors} = this._snapshot;
        const shown = entries.filter(e => [!e.background, true, e.enabled && !e.reason, !e.enabled, e.background][this._filter.selected] &&
            matchesQuery(this.query, e.name, e.key, e.description, e.cmd));
        this._list.append(label(`${shown.length} of ${entries.length} entries · Changes apply at next sign-in`, 'opsdeck-meta'));
        if (errors.length)
            this._list.append(banner(`Skipped unreadable or linked entries: ${errors.join(', ')}`));
        if (!shown.length)
            this._list.append(emptyState({iconName: 'opsdeck-autostart', title: 'No matching startup apps',
                hint: 'Choose All entries to include background components.'}));
        for (const entry of shown)
            this._list.append(this._row(entry));
    }

    _row(e) {
        const line = hbox({hexpand: true});
        const theme = Gtk.IconTheme.get_for_display(this.actor.get_display());
        const icon = e.icon && !e.icon.includes('/') && theme.has_icon(e.icon) ? e.icon : 'opsdeck-autostart';
        line.append(new Gtk.Image({icon_name: icon, pixel_size: 26}));
        const text = vbox({spacing: 2, hexpand: true});
        text.append(label(e.name, 'opsdeck-row-title'));
        const origin = e.user ? e.system ? 'User override' : 'Personal' : 'System';
        text.append(label(`${origin} · ${e.reason || e.description || e.key}`, 'opsdeck-meta', {single_line_mode: true}));
        line.append(text);
        if (e.reason || e.condition)
            line.append(chip(e.reason ? 'Read-only' : 'Conditional'));
        const toggle = new Gtk.Switch({active: e.enabled, sensitive: !e.reason, valign: Gtk.Align.CENTER,
            tooltip_text: e.reason || `Start ${e.name} at login`, margin_end: 12});
        toggle.connect('state-set', (_switch, value) => {
            if (value !== e.enabled)
                this._change(() => this._source.toggle(e));
            return true;
        });
        return this.expandable(e.key, e.name, line, (box, actions) => {
            this.detail(box, 'Command', e.cmd);
            this.detail(box, 'File', e.path);
            this.detail(box, 'Condition', e.condition);
            this.detail(box, 'Delay', e.delay && `${e.delay} seconds`);
            this.detail(box, 'Status', e.reason || (e.enabled ? 'Enabled' : 'Disabled'));
            if (e.user && !e.reason)
                actions.append(button({label: 'Edit', onClick: () => this._edit(e)}));
            if (e.user && (!e.reason || e.system && !e.cmd))
                actions.append(button({label: e.system ? 'Restore default' : 'Remove',
                    styleClass: 'destructive-action', onClick: () => this._remove(e)}));
        }, toggle);
    }

    _change(action) {
        try {
            action();
        } catch (e) {
            this.ctx.toast(e.message);
        }
        this.refresh();
    }

    _show(dialog, accept = null, fn = null) {
        this._dialog = dialog;
        dialog.add_response('cancel', 'Cancel');
        if (accept)
            dialog.add_response('apply', accept);
        dialog.close_response = 'cancel';
        dialog.connect('response', (_d, response) => {
            this._dialog = null;
            dialog.transient_for = null;
            dialog.destroy();
            if (response === 'apply')
                fn();
        });
        dialog.present();
    }

    _remove(e) {
        const dialog = new Adw.MessageDialog({transient_for: this.ctx.window, modal: true,
            heading: e.system ? `Restore ${e.name}?` : `Remove ${e.name} from startup?`,
            body: e.system ? 'Delete your override and use the system login settings again.' :
                'Delete this login entry. The app will stay installed.'});
        this._show(dialog, e.system ? 'Restore' : 'Remove', () => this._change(() => this._source.remove(e)));
        dialog.set_response_appearance('apply', Adw.ResponseAppearance.DESTRUCTIVE);
    }

    _edit(item = null) {
        const dialog = new Adw.MessageDialog({transient_for: this.ctx.window, modal: true,
            heading: item ? 'Edit startup app' : 'Add startup app',
            body: 'The command runs at sign-in. Only add apps you trust.'});
        const fields = vbox();
        const name = new Gtk.Entry({placeholder_text: 'Name', text: item?.name || ''});
        const cmd = new Gtk.Entry({placeholder_text: 'Executable and arguments', text: item?.cmd || ''});
        let selected;
        if (!item) {
            const apps = this._source.applications();
            const picker = new Gtk.DropDown({enable_search: true,
                model: Gtk.StringList.new(['Custom command', ...apps.map(a => a.name)])});
            picker.connect('notify::selected', () => {
                selected = apps[picker.selected - 1];
                name.text = selected?.name ?? '';
                cmd.text = selected?.cmd ?? '';
            });
            fields.append(picker);
        }
        fields.append(label('Name', 'opsdeck-meta'));
        fields.append(name);
        fields.append(label('Command', 'opsdeck-meta'));
        fields.append(cmd);
        const error = label('', 'error', {wrap: true, ellipsize: 0, visible: false});
        fields.append(error);
        const save = button({label: item ? 'Save changes' : 'Add to startup', styleClass: 'suggested-action',
            onClick: () => {
                try {
                    const app = selected?.cmd === cmd.text ? selected : null;
                    this._source.save(item, {...app, name: name.text, cmd: cmd.text});
                    dialog.response('cancel');
                    this.refresh();
                    this.ctx.toast('Startup settings saved for your next sign-in.');
                } catch (e) {
                    error.label = e.message;
                    error.visible = true;
                }
            }});
        fields.append(save);
        dialog.extra_child = fields;
        this._show(dialog);
    }
}
