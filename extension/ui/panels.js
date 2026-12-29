// SPDX-License-Identifier: MIT

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Optional Dash to Panel bridge. No extension UUID, imports or settings are
// required. The rest of OpsDeck only sees monitor indices and GNOME panels.
export function watchPanels(changed) {
    let provider;
    let signal;
    function detach() {
        if (signal) {
            try {
                provider.disconnect(signal);
            } catch {
                // A panel rebuild may already have disposed the old provider.
            }
            signal = null;
        }
        provider = null;
    }

    function sync() {
        if (provider !== global.dashToPanel) {
            detach();
            provider = global.dashToPanel;
            if (typeof provider?.connect === 'function' && typeof provider.disconnect === 'function') {
                try {
                    signal = provider.connect('panels-created', sync);
                } catch {
                    // Older or incompatible implementations may lack the signal.
                }
            }
        }
        const panels = new Map();
        if (Array.isArray(provider?.panels)) {
            for (const entry of provider.panels) {
                if (Number.isInteger(entry?.monitor?.index) && typeof entry.panel?.addToStatusArea === 'function')
                    panels.set(entry.monitor.index, entry.panel);
            }
        }
        changed(panels);
    }

    const monitors = Main.layoutManager.connect('monitors-changed', sync);
    const extensions = Main.extensionManager.connect('extension-state-changed', () => {
        if (provider !== global.dashToPanel)
            sync();
    });
    sync();
    return () => {
        Main.layoutManager.disconnect(monitors);
        Main.extensionManager.disconnect(extensions);
        detach();
    };
}
