// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {matchesQuery} from '../../lib/format.js';
import {openNotebook} from '../../sources/notes.js';
import {banner, button, clear, emptyState, hbox, label, vbox} from '../widgets.js';
import {SourceView} from './base.js';

function pinEntry(placeholder) {
    return new Gtk.Entry({placeholder_text: placeholder, visibility: false, buffer: new Gtk.PasswordEntryBuffer(),
        input_purpose: Gtk.InputPurpose.DIGITS, input_hints: Gtk.InputHints.PRIVATE, enable_undo: false});
}

function validPin(value) {
    return /^[0-9]{4}$/u.test(value);
}

export class NotesView extends SourceView {
    constructor(ctx) {
        super(ctx, 'notes');
        this._hidden = false;
        this._tabs = ['Regular', 'Hidden'].map((name, i) => {
            const tab = button({label: name, onClick: () => {
                if (this._hidden !== Boolean(i))
                    this._open(Boolean(i));
            }});
            this.addToolbarButton(tab);
            return tab;
        });
        this._toolbar.append(hbox({hexpand: true}));
        this._lock = button({label: 'Lock', onClick: () => this._open(true)});
        this._add = button({label: 'Add note', styleClass: 'suggested-action', onClick: () => this._edit()});
        this.addToolbarButton(this._lock);
        this.addToolbarButton(this._add);
    }

    cancelDetails() {
        super.cancelDetails();
        const channel = this._channel;
        this._channel = null;
        channel?.close();
        this._confirm?.response('cancel');
        this._closeEditor();
        this._notes = null;
        for (const field of [this._entry, this._pin, this._repeat]) {
            if (field)
                field.text = '';
        }
        this._entry = this._results = this._pin = this._repeat = null;
        this._setup = undefined;
        this._busy = false;
        this._error = null;
        clear(this._list);
    }

    _open(hidden) {
        this.cancelDetails();
        this._hidden = hidden;
        this.ctx.scrollTop();
        try {
            const channel = openNotebook(hidden, result => {
                if (this._channel === channel)
                    this._receive(result);
            }, () => {
                if (this._channel === channel) {
                    this.cancelDetails();
                    this._failed();
                }
            });
            this._channel = channel;
            this._request({action: 'open'});
        } catch {
            this._failed();
        }
    }

    _failed() {
        this._error = 'Could not start the notes helper.';
        this.render();
    }

    _request(message) {
        if (this._busy || !this._channel)
            return;
        this._busy = true;
        this._channel.send(message);
        this.render();
    }

    _receive(result) {
        this._busy = false;
        this._error = result.error;
        if (!result.error) {
            this._closeEditor();
            this._notes = result.notes;
            this._setup = result.setup;
            this._legacy = result.legacy;
            if (this._entry)
                this._entry.text = '';
        }
        this.render();
        this._pin?.grab_focus();
    }

    render() {
        if (!this.ctx.hub.state.notes.enabled) {
            this.cancelDetails();
            super.render();
            return;
        }
        if (!this._channel && !this._error) {
            this._open(this._hidden);
            return;
        }
        this._toolbar.visible = true;
        this._tabs.forEach((tab, i) => {
            tab[Boolean(i) === this._hidden ? 'add_css_class' : 'remove_css_class']('suggested-action');
        });
        this._lock.visible = Boolean(this._hidden && this._notes);
        this._add.visible = Boolean(this._notes);
        this._toolbar.sensitive = !this._busy;
        if (this._editor) {
            this._editor.sensitive = !this._busy;
            this._editError.visible = Boolean(this._error);
            this._editError.label = this._error ?? '';
            return;
        }
        this._list.sensitive = !this._busy;
        if (this._busy && !this._notes) {
            this._pin = this._repeat = null;
            clear(this._list);
            this._list.append(emptyState({title: 'Opening notes…'}));
        } else if (this._notes) {
            this._showNotes();
        } else if (this._hidden && this._setup !== undefined && this._channel) {
            this._showPin();
        } else {
            clear(this._list);
            this._list.append(emptyState({iconName: 'opsdeck-error', title: this._error,
                actionLabel: 'Retry', onAction: () => this._open(this._hidden)}));
        }
    }

    _showPin() {
        clear(this._list);
        const setup = this._setup;
        const box = vbox({css_classes: ['opsdeck-usage'], spacing: 12, margin_top: 24});
        box.append(new Gtk.Image({icon_name: 'opsdeck-lock', pixel_size: 36}));
        box.append(label(setup ? 'Protect hidden notes' : 'Hidden notes are locked', 'title-3', {xalign: 0.5}));
        const hint = setup ? 'Choose a four-digit PIN. You’ll also need your login keyring to unlock these notes.'
            : this._legacy ? 'Enter your existing PIN or passphrase.' : 'Enter your four-digit PIN.';
        box.append(label(hint, 'opsdeck-meta', {wrap: true, ellipsize: 0, xalign: 0.5, justify: Gtk.Justification.CENTER}));
        const pin = this._pin = this._legacy ? new Gtk.PasswordEntry({placeholder_text: 'PIN or passphrase', enable_undo: false})
            : pinEntry(setup ? 'New PIN' : 'PIN');
        box.append(pin);
        const repeat = this._repeat = pinEntry('Confirm PIN');
        repeat.visible = setup;
        box.append(repeat);
        const warning = banner(this._error ?? '');
        warning.visible = Boolean(this._error);
        box.append(warning);
        const submit = () => {
            const value = pin.text;
            if (!this._legacy && !validPin(value)) {
                warning.label = 'Enter exactly four digits.';
                warning.visible = true;
                pin.grab_focus();
                return;
            }
            if (setup && value !== repeat.text) {
                warning.label = 'The PINs do not match.';
                warning.visible = true;
                repeat.text = '';
                repeat.grab_focus();
                return;
            }
            pin.text = repeat.text = '';
            this._request({action: setup ? 'setup' : 'unlock', pin: value});
        };
        pin.connect('activate', () => setup ? repeat.grab_focus() : submit());
        repeat.connect('activate', submit);
        box.append(button({label: setup ? 'Set PIN' : 'Unlock', styleClass: 'suggested-action', onClick: submit}));
        if (!setup)
            box.append(this._resetButton());
        this._list.append(new Adw.Clamp({child: box, maximum_size: 440, tightening_threshold: 360}));
    }

    _showNotes() {
        if (!this._entry) {
            clear(this._list);
            this._entry = new Gtk.Entry({placeholder_text: 'Search notes', primary_icon_name: 'opsdeck-search',
                enable_undo: false, input_hints: Gtk.InputHints.PRIVATE});
            this._entry.connect('changed', () => {
                if (this._notes)
                    this._rows();
            });
            this._list.append(this._entry);
            const info = hbox();
            const hint = this._hidden ? 'Hidden notes lock when you leave this section.' :
                'Regular notes are stored on this device without encryption.';
            info.append(label(hint, 'opsdeck-meta', {wrap: true, ellipsize: 0, hexpand: true}));
            if (this._hidden)
                info.append(this._resetButton());
            this._list.append(info);
            this._results = vbox();
            this._list.append(this._results);
        }
        this._rows();
    }

    _rows() {
        clear(this._results);
        if (this._error)
            this._results.append(banner(this._error));
        const notes = this._notes.filter(note => matchesQuery(this.query, note.title, note.body));
        if (!notes.length)
            this._results.append(emptyState({iconName: 'opsdeck-notes', title: this.query ? 'No matching notes' : 'No notes yet',
                hint: this.query ? '' : 'Choose Add note to start writing.'}));
        for (const note of notes) {
            const row = hbox({css_classes: ['opsdeck-row', 'panel-setting']});
            const text = vbox({spacing: 3, hexpand: true});
            text.append(label(note.title || 'Untitled', 'heading', {single_line_mode: true}));
            if (note.body)
                text.append(label(note.body.slice(0, 180).replace(/\s+/gu, ' '), 'opsdeck-meta'));
            const open = new Gtk.Button({child: text, hexpand: true, css_classes: ['flat'], tooltip_text: 'Open note'});
            open.connect('clicked', () => this._edit(note));
            row.append(open);
            row.append(button({iconName: 'user-trash-symbolic', accessibleName: 'Delete note', onClick: () => this._delete(note)}));
            this._results.append(row);
        }
    }

    _resetButton() {
        return button({label: 'Reset PIN…', styleClass: 'flat', onClick: () => {
            const fields = vbox();
            const pin = pinEntry('New PIN');
            const repeat = pinEntry('Confirm PIN');
            fields.append(pin);
            fields.append(repeat);
            const dialog = this._confirmation('Reset PIN and delete all hidden notes?',
                'This permanently deletes every hidden note. Regular notes are unaffected. Enter a new four-digit PIN twice.',
                'Delete hidden notes and reset PIN', confirmed => {
                    if (confirmed && validPin(pin.text) && pin.text === repeat.text)
                        this._request({action: 'reset', deleteHidden: true, pin: pin.text});
                    pin.text = repeat.text = '';
                });
            dialog.extra_child = fields;
            const validate = () => dialog.set_response_enabled('delete', validPin(pin.text) && pin.text === repeat.text);
            pin.connect('changed', validate);
            repeat.connect('changed', validate);
            validate();
            dialog.present();
            pin.grab_focus();
        }});
    }

    _delete(note) {
        this._confirmation('Delete this note?', 'This action cannot be undone.', 'Delete', confirmed => {
            if (confirmed)
                this._request({action: 'delete', id: note.id});
        }).present();
    }

    _confirmation(heading, body, accept, done) {
        const dialog = this._confirm = new Adw.MessageDialog({transient_for: this.ctx.window, modal: true,
            heading, body});
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('delete', accept);
        dialog.default_response = dialog.close_response = 'cancel';
        dialog.set_response_appearance('delete', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response', (_d, response) => {
            this._confirm = null;
            done(response === 'delete');
            dialog.transient_for = null;
            dialog.destroy();
        });
        return dialog;
    }

    _closeEditor() {
        if (this._editor) {
            this._clearFields();
            this._clearFields = null;
            this._editor.transient_for = null;
            this._editor.destroy();
            this._editor = this._editError = null;
        }
    }

    _edit(note = null) {
        const editor = this._editor = new Gtk.Window({title: this._hidden ? 'Hidden note' : 'Regular note',
            transient_for: this.ctx.window, modal: true, default_width: 540, default_height: 400});
        const fields = vbox({spacing: 12, css_classes: ['opsdeck-view']});
        const hints = this._hidden ? Gtk.InputHints.PRIVATE | Gtk.InputHints.NO_SPELLCHECK : 0;
        const title = new Gtk.Entry({placeholder_text: 'Title', text: note?.title ?? '', input_hints: hints});
        fields.append(title);
        const body = new Gtk.TextView({wrap_mode: Gtk.WrapMode.WORD_CHAR, accepts_tab: false, input_hints: hints,
            top_margin: 12, left_margin: 12, bottom_margin: 12, right_margin: 12});
        body.buffer.text = note?.body ?? '';
        this._clearFields = () => {
            title.enable_undo = body.buffer.enable_undo = false;
            title.text = body.buffer.text = '';
        };
        fields.append(new Gtk.ScrolledWindow({child: body, has_frame: true, vexpand: true}));
        this._editError = banner('');
        this._editError.visible = false;
        fields.append(this._editError);
        editor.child = fields;
        const header = new Gtk.HeaderBar({show_title_buttons: false});
        header.pack_start(button({label: 'Cancel', onClick: () => editor.close()}));
        header.pack_end(button({label: 'Save', styleClass: 'suggested-action', onClick: () =>
            this._request({action: 'save', id: note?.id, title: title.text, body: body.buffer.text})}));
        editor.set_titlebar(header);
        editor.connect('close-request', () => {
            if (!this._busy)
                this._closeEditor();
            return true;
        });
        editor.present();
        title.grab_focus();
    }
}
