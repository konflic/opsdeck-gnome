// SPDX-License-Identifier: MIT

// Only track deviations, so new parents follow the last bulk action.
export class BranchFolds {
    constructor(folded = true) {
        this.setAll(folded);
    }

    setAll(folded) {
        this._default = folded;
        this.exceptions = new Set();
    }

    has(key) {
        return this._default !== this.exceptions.has(key);
    }

    toggle(key) {
        if (!this.exceptions.delete(key))
            this.exceptions.add(key);
    }
}

// Group already-sorted siblings, then walk iteratively so a deep dependency
// chain cannot overflow the stack. A snapshot can outlive a missing parent.
export function treeRows(data, id, matches, collapsed, searchFolds = new Set()) {
    const byId = new Map(data.map(p => [id(p), p]));
    const included = new Set();
    const searching = Boolean(matches);
    if (searching) {
        for (let p of data) {
            if (!matches(p))
                continue;
            while (p && !included.has(id(p))) {
                included.add(id(p));
                p = byId.get(p.parent);
            }
        }
    }
    const children = new Map();
    const roots = [];
    const sorted = data.filter(p => !searching || included.has(id(p)));
    for (const p of sorted) {
        if (!byId.has(p.parent) || id(p) === p.parent) {
            roots.push(p);
            continue;
        }
        if (!children.has(p.parent))
            children.set(p.parent, []);
        children.get(p.parent).push(p);
    }
    const result = [];
    const seen = new Set();
    const walk = root => {
        const stack = [{p: root, depth: 0, hidden: false}];
        while (stack.length) {
            const {p, depth, hidden} = stack.pop();
            if (seen.has(id(p)))
                continue;
            seen.add(id(p));
            const kids = children.get(id(p)) ?? [];
            const folded = (searching ? searchFolds : collapsed).has(p.key);
            if (!hidden)
                result.push({...p, depth, childCount: kids.length, folded});
            for (let i = kids.length - 1; i >= 0; i--)
                stack.push({p: kids[i], depth: depth + 1, hidden: hidden || folded});
        }
    };
    roots.forEach(walk);
    // PID reuse during a snapshot can leave an apparent cycle.
    for (const p of sorted) {
        if (!seen.has(id(p)))
            walk(p);
    }
    return result;
}
