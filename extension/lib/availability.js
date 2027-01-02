// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';

import {which} from './subprocess.js';

// Probe local tools only. A stopped Docker daemon or an empty inventory
// should still leave the module available for troubleshooting.
export function missingTool(id, find = which, exists = path => GLib.file_test(path, GLib.FileTest.IS_REGULAR)) {
    switch (id) {
    case 'notes':
        return exists('/usr/bin/python3') ? null : 'Python 3';
    case 'cpu':
        return find('ps') ? null : 'procps (ps)';
    case 'logs':
        return find('journalctl') ? null : 'systemd (journalctl)';
    case 'network':
        return find('ss') || find('ip') ? null : 'iproute2 (ss or ip)';
    case 'ports':
        return find('ss') ? null : 'iproute2 (ss)';
    case 'ssh':
        return find('ss') || find('who') || find('ssh') || find('ssh-keygen') ? null : 'OpenSSH, ss or who';
    case 'docker':
        return find('docker') ? null : 'Docker CLI';
    case 'kubernetes':
        return find('kubectl') ? null : 'kubectl';
    case 'flatpak':
        return find('flatpak') ? null : 'Flatpak';
    case 'apt':
        if (!find('apt'))
            return 'APT';
        // Debian and Ubuntu ship this module with apt_pkg in python3-apt.
        return exists('/usr/bin/python3') && exists('/usr/lib/python3/dist-packages/apt/__init__.py')
            ? null : 'Python 3 and python3-apt';
    default:
        return null;
    }
}
