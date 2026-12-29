// SPDX-License-Identifier: MIT

// GSettings stores logical pixels. Leave space for the shell's menu border,
// arrow, shadows and the gap between the panel and the popup.
export function fitSize([width, height], area, scale) {
    const fit = (value, min, available) => Math.min(Math.max(1, Math.floor(available / scale) - 48),
        Math.max(min, Math.round(value)));
    return [fit(width, 530, area.width), fit(height, 320, area.height)];
}

// A panel menu is centered on its indicator until one edge reaches the
// monitor boundary. A free edge then moves by the full change in size.
export function dragExtent(size, delta, nearEdge) {
    const far = Math.max(size / 2, size - nearEdge) + delta;
    return Math.min(2 * far, far + nearEdge);
}
