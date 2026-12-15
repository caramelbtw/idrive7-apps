'use strict';
/**
 * picker.js - the value of one HUD slot, picked in two steps on the head unit: the groups (Apex HUD's own,
 * Live Data's car signals, the engine unit's values ...), then that group's values with what each reads now.
 * Adapted from Live Data's picker.js (its value sheet) in this repo's history.
 *
 *   ctx.sheet(valueSheet({ title, groups(), current, choose(key) }))
 *     groups() -> [{ name, items: [{ key, name, text() -> string }] }]
 *
 * A finger drags the list, the knob moves the choice, press takes it, push left goes up a step or closes.
 */
const { list, pill, TOP } = require('./kit/sheet');

const W = 1600;

function valueSheet(o) {
    const groups = o.groups();
    let gi = -1, ii = -1;
    groups.forEach((g, i) => g.items.forEach((it, j) => { if (it.key === o.current) { gi = i; ii = j; } }));
    return {
        title: o.title,
        open: null,
        focus: gi >= 0 ? gi : 0,
        sub: 0,
        controller: false,
        rows() {
            if (this.open) return this.open.items.map((it) => ({ label: it.name, value: it.text(), kind: 'radio', on: it.key === o.current }));
            return groups.map((g, i) => ({ label: g.name, value: i === gi ? 'now: ' + g.items[ii].name : String(g.items.length), kind: 'more' }));
        },
        key() { return this.open ? 'apex:' + this.open.name : 'apex:groups'; },
        draw(r, t) {
            r.clear(t.bg);
            r.text(this.open ? this.open.name : o.title, 44, TOP + 40, 32, t.text, { font: 'bold' });
            const targets = [], bw = 150, bx = W - 40 - bw, by = TOP + 8;
            pill(r, t, bx, by, bw, 46, this.open ? 'Back' : 'Close', this.controller && this.at() === -1);
            targets.push({ x: bx - 10, y: by - 6, w: bw + 20, h: 58, act: () => this.back() });
            list(r, t, this.key(), this.rows(), this.at(), TOP + 74, this.controller).forEach((q) => targets.push(Object.assign(q, {
                act: () => { if (this.open) this.sub = q.i; else this.focus = q.i; return this.take(); },
            })));
            return targets;
        },
        at() { return this.open ? this.sub : this.focus; },
        top() { return this.at() === -1; },
        scroll(dy) { const st = list.scroll && list.scroll[this.key()]; if (st) { st.y += dy; st.drag = true; } },
        release() { const st = list.scroll && list.scroll[this.key()]; if (st) st.drag = false; },
        move(d) {
            this.controller = true;
            const n = this.rows().length;
            if (this.open) this.sub = Math.max(-1, Math.min(n - 1, this.sub + d));
            else this.focus = Math.max(-1, Math.min(n - 1, this.focus + d));
        },
        press() { this.controller = true; return this.at() === -1 ? this.back() : this.take(); },
        take() {
            if (this.open) {
                const it = this.open.items[this.sub];
                if (!it) return null;
                o.choose(it.key);
                return 'close';
            }
            const g = groups[this.focus];
            if (!g) return null;
            this.open = g;
            this.sub = Math.max(0, g.items.findIndex((it) => it.key === o.current));
            return null;
        },
        back() { if (this.open) { this.open = null; return null; } return 'close'; },
    };
}

module.exports = { valueSheet };
