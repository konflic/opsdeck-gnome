// SPDX-License-Identifier: MIT

export const BLOCKS = {clock: 'Clock & calendar', apps: 'Taskbar', deck: 'OpsDeck', tray: 'Status icons',
    language: 'Keyboard language', system: 'Quick Settings'};
export const ZONES = ['Left', 'Center', 'Right', 'Hidden'];
export const REQUIRED = ['deck', 'system'];
export const MARKERS = ['Dot', 'Dash', 'Underline', 'None'];
export const HOVER_MODES = ['Window preview', 'App name', 'Off'];
export const ICON_STYLES = ['Full color', 'Symbolic'];
export const TASKBAR_RANGES = {size: [14, 42], iconGap: [0, 24], iconPadding: [0, 16], hoverDelay: [0, 2000]};
const TASKBAR_DEFAULTS = {
    iconGap: 0, iconPadding: 2, runningMarker: 'Dot', activeMarker: 'Dot', focusedMarker: 'Dash',
    runningColor: '#f3f3f3', activeColor: '#f3f3f3', focusedColor: '#ff8b4e', focusHighlight: true,
    hoverMode: 'Window preview', hoverDelay: 400, hoverHighlight: true,
};

export function defaults() {
    return {enabled: false, groups: [['clock'], ['apps'], ['deck', 'tray', 'language', 'system'], []],
        edge: 'Bottom', height: 32, size: 22, padding: 3, idle: 0, active: 80, background: '#151219',
        icons: 'Full color', deck: 'Compact', secondary: true, overrides: {}, ...TASKBAR_DEFAULTS};
}

export function taskState(windows, focus, workspace) {
    if (!windows.length)
        return null;
    if (windows.includes(focus))
        return 'focused';
    return windows.some(win => !win.minimized && win.located_on_workspace(workspace)) ? 'active' : 'running';
}

export function validateProfile(data) {
    const p = defaults();
    if (!data || !Array.isArray(data.groups) || data.groups.length !== 4 ||
        !data.groups.every(g => Array.isArray(g) && g.every(k => typeof k === 'string' && Object.hasOwn(BLOCKS, k))) ||
        data.groups.flat().sort().join() !== Object.keys(BLOCKS).sort().join() ||
        REQUIRED.some(key => data.groups[3].includes(key)))
        throw new Error('Invalid panel layout');
    p.groups = data.groups.map(g => [...g]);
    for (const [k, [min, max]] of Object.entries({height: [26, 48], padding: [0, 12],
        idle: [0, 100], active: [0, 100], ...TASKBAR_RANGES})) {
        if (!Number.isInteger(data[k]) || data[k] < min || data[k] > max)
            throw new Error('Invalid panel dimensions');
        p[k] = data[k];
    }
    for (const [k, options] of Object.entries({edge: ['Top', 'Bottom'], icons: ICON_STYLES,
        deck: ['Compact', 'Counters', 'Grid'], runningMarker: MARKERS, activeMarker: MARKERS,
        focusedMarker: MARKERS, hoverMode: HOVER_MODES})) {
        if (!options.includes(data[k]))
            throw new Error('Invalid panel appearance');
        p[k] = data[k];
    }
    for (const k of ['enabled', 'secondary', 'focusHighlight', 'hoverHighlight']) {
        if (typeof data[k] !== 'boolean')
            throw new Error('Invalid panel settings');
        p[k] = data[k];
    }
    for (const k of ['background', 'runningColor', 'activeColor', 'focusedColor']) {
        if (typeof data[k] !== 'string' || !/^#[0-9a-f]{6}$/iu.test(data[k]))
            throw new Error('Invalid panel color');
        p[k] = data[k];
    }
    for (const [id, icon] of Object.entries(data.overrides ?? {})) {
        if (!/^[a-zA-Z0-9._+-]{1,240}\.desktop$/u.test(id) || typeof icon !== 'string' ||
            !/^[a-zA-Z0-9._+-]{1,240}$/u.test(icon))
            throw new Error('Invalid favorite icon');
        p.overrides[id] = icon;
    }
    p.size = Math.min(p.size, p.height - 6);
    return p;
}

const RETIRED = ['grid', 'overview', 'desktop'];

export function serializeProfile(profile, legacyShell = false) {
    // Shell may still be running the previous taskbar code until sign-out.
    profile = {...profile, marker: profile.focusedMarker === 'None' ? 'Dash' : profile.focusedMarker,
        previews: profile.hoverMode === 'Window preview'};
    if (!legacyShell)
        return JSON.stringify(profile);
    // An older Shell stays in memory until sign-out. It requires the obsolete
    // IDs in its wire format, so keep them invisible for that session only.
    const zone = profile.groups.findIndex(group => group.includes('language'));
    const index = profile.groups[zone].indexOf('language');
    const groups = profile.groups.map(group => group.filter(key => key !== 'language'));
    groups[3].push(...RETIRED);
    return JSON.stringify({...profile, groups, languagePosition: [zone, index]});
}

function loadProfile(raw) {
    const data = JSON.parse(raw);
    const {groups, languagePosition} = data;
    if (!groups.flat().includes('language')) {
        // Old profiles treated the keyboard as part of Status icons, even when hidden.
        const tray = groups.findIndex(group => group.includes('tray'));
        if (tray < 0)
            throw new Error('Missing status icons');
        const [zone, index] = languagePosition ?? [tray, groups[tray].indexOf('tray') + 1];
        if (!Number.isInteger(zone) || !Array.isArray(groups[zone]) ||
            !Number.isInteger(index) || index < 0 || index > groups[zone].length)
            throw new Error('Invalid keyboard language position');
        groups[zone].splice(index, 0, 'language');
    }
    // Interpret the saved keyboard index before removing old shortcuts.
    data.groups = groups.map(group => group.filter(key => !RETIRED.includes(key)));
    if (!Object.hasOwn(data, 'focusedMarker'))
        data.focusedMarker = data.marker;
    if (!Object.hasOwn(data, 'hoverMode')) {
        if (typeof data.previews !== 'boolean')
            throw new Error('Invalid panel previews');
        data.hoverMode = data.previews ? 'Window preview' : 'App name';
    }
    return validateProfile({...TASKBAR_DEFAULTS, ...data});
}

export function readProfile(settings) {
    const raw = settings.get_string('panel-profile');
    const p = raw ? loadProfile(raw) : defaults();
    if (settings.get_boolean('custom-status-spacing'))
        p.padding = settings.get_int('status-padding');
    if (settings.get_boolean('show-panel-counters'))
        p.deck = 'Counters';
    else if (p.deck === 'Counters')
        p.deck = 'Compact';
    return p;
}

export function moveBlock(profile, key, zone, index) {
    const groups = profile.groups.map(g => g.filter(item => item !== key));
    groups[zone].splice(index ?? groups[zone].length, 0, key);
    return validateProfile({...profile, groups});
}
