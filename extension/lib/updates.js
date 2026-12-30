// SPDX-License-Identifier: MIT

import {run} from './subprocess.js';

export function lastUpdate(settings) {
    try {
        return JSON.parse(settings.get_string('update-result')) ?? {};
    } catch {
        return {};
    }
}

export function updateDue(settings, now = Date.now()) {
    if (!settings.get_boolean('update-checks'))
        return false;
    const {time, channel, error} = lastUpdate(settings);
    const hours = {daily: 24, weekly: 168}[settings.get_string('update-frequency')];
    return !time || time > now || channel !== settings.get_string('update-channel') ||
        now - time >= (error ? 1 : hours) * 3600000;
}

export function updateMessage(result) {
    if (result.error)
        return result.error;
    if (result.installed)
        return `Version ${result.installed} installed. Log out and back in to load it.`;
    if (result.empty)
        return 'No releases have been published on this channel yet.';
    if (result.available)
        return `Version ${result.available} is available.`;
    return result.current ? 'OpsDeck is up to date.' : 'No updates checked yet.';
}

export async function runUpdate(settings, dir, shellVersion, action, expected = '', cancellable = null) {
    const channel = settings.get_string('update-channel');
    const helper = dir.resolve_relative_path('lib/updater.py').get_path();
    const response = await run(['/usr/bin/python3', '-IB', helper, action,
        shellVersion.split('.')[0], channel, expected], {timeoutMs: 60000, cancellable});
    if (response.cancelled)
        return null;
    let result;
    try {
        result = JSON.parse(response.stdout);
    } catch {
        result = {error: response.timedOut ? 'Update request timed out.' :
            'Could not run the update helper. Check that system Python 3 is installed.'};
    }
    if (result.rollback)
        settings.set_boolean('update-install', false);
    settings.set_string('update-result', JSON.stringify({...result, time: Date.now(), channel}));
    return result;
}

export function scheduleUpdates(settings, extension, shellVersion, scope, notify) {
    const {dir, metadata} = extension;
    const last = lastUpdate(settings);
    if (last.installed && last.installed === metadata['version-name']) {
        const {time, channel, installed} = last;
        settings.set_string('update-result', JSON.stringify({time, channel, current: installed}));
    }
    // Delay the first check until after login. Re-enabling the extension or
    // waking the desktop does not repeat a recently completed check.
    let busy = false;
    const check = async () => {
        if (busy || !updateDue(settings))
            return;
        busy = true;
        const previous = lastUpdate(settings);
        const action = settings.get_boolean('update-install') ? 'auto' : 'check';
        try {
            const result = await runUpdate(settings, dir, shellVersion, action, '', scope.cancellable);
            if (!scope.disposed && (result?.installed ||
                (result?.available && result.available !== previous.available)))
                notify(updateMessage(result));
        } finally {
            busy = false;
        }
    };
    scope.timeout(60000, check);
    scope.interval(900, check);
}
