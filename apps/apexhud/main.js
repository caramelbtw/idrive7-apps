'use strict';
/**
 * Apex HUD - your own head-up display, per drive mode.
 *
 *   Sport    rev bar with shift light, gear, four values you pick (oil, boost, coolant, g by default)
 *   Comfort  three lines in the top right (time, range, outside temperature by default)
 *   Eco Pro  a large value and two small ones (range, fuel use now, trip average by default)
 * plus a hot-engine banner and a cold-engine note in every screen. US units by default; "Units" switches all
 * of them at once and "Units, one by one" each.
 *
 * The HUD layer stays out of the bottom row (BMW's speed and the navigation's turn arrow, Waze included)
 * and draws nothing on the instrument cluster, so Waze's cluster map is left alone.
 *
 * The head unit's page shows the same frame (HUD tab) and every value with its units (Values tab).
 * Read-only: signals, and standard OBD-II reads from the engine unit. Nothing is written to the car.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { Canvas, withAlpha } = require('./kit/canvas');
const units = require('./units');
const hud = require('./hud');
const { Data } = require('./data');
const { HudOut } = require('./hud_out');
const V = require('./values');
const { valueSheet } = require('./picker');

const W = 1600;
const TABS = ['HUD', 'Values'];
const PREVIEWS = ['auto', 'sport', 'comfort', 'eco'];
const MODE_NAMES = { sport: 'Sport', comfort: 'Comfort', eco: 'Eco Pro', off: 'Nothing', grid: 'Calibration grid' };
const MIRROR = { k: 1.5, ox: 40, oy: 66 };   // where the HUD tab shows the frame
const HUD_MS = 100;                 // the HUD frame is looked at 10 times a second; sent only when it changed

mgu.run({
    async start(ctx) {
        const ui = ctx.ui, log = ctx.log, S = ctx.settings;
        let page = 0, version = 0, drawn = -1, preview = 'auto', lastKey = '', lastModel = null, lastSnap = null;
        const changed = () => { version++; };

        // "Units" sets every unit at once; each can then be changed on its own
        S.onChange((key) => {
            if (key === 'units') {
                const p = units.PRESETS[S.get('units')];
                if (p) Object.keys(p).forEach((k) => { if (S.get(k) !== p[k]) S.set(k, p[k]); });
            }
            lastKey = '';
            changed();
        });

        // Settings (app.json) lists the common values per slot: its own sheet gets every other one after them
        // (the HMI's drop-down keeps the common rows, in the same order); a tap on a slot on the HUD tab lists all
        const ALL = units.allOptions();
        ['sportL1', 'sportL2', 'sportR1', 'sportR2', 'comfort1', 'comfort2', 'comfort3', 'ecoBig', 'eco1', 'eco2'].forEach((k) => {
            const it = S.item && S.item(k);
            if (it && it.options && it.options.length < ALL.length) it.options = ALL;
        });

        const data = new Data(ctx, log);
        const out = new HudOut(ctx, log, hud.W, hud.H);
        const area = (ctx.spec.config && ctx.spec.config.hudArea) || [124, 100, hud.W, hud.H];
        let placed = '';
        const frame = new Canvas(hud.W, hud.H);

        function hudTick() {
            const snap = data.snap();
            // a preview is for a parked car: driving off goes back to the drive mode
            if (preview !== 'auto' && !snap.demo && snap.speed > 10) { preview = 'auto'; changed(); }
            const m = hud.model(snap, S, { preview, mode: snap.mode || (snap.demo ? 'sport' : null) });
            lastSnap = snap;
            // the engine unit's values are read only while a slot on the HUD shows them
            data.want(m.els.filter((e) => e.slot).map((e) => S.get(e.slot)));
            const where = (area[0] + (S.get('hudX') || 0)) + ',' + (area[1] + (S.get('hudY') || 0));
            if (where !== placed) { placed = where; const p = where.split(',').map(Number); out.place(p[0], p[1]); }
            out.show(m.screen !== 'off' && !out.othersHolding(ctx.spec.id));
            if (m.key === lastKey) return;
            lastKey = m.key; lastModel = m;
            frame.clear([0, 0, 0, 0]);
            if (m.screen !== 'off') hud.paint(hud.surface(frame, 1, 0, 0), m, hud.themeOf(S.get('hudTheme')));
            out.push(frame.d);
            changed();
        }
        setInterval(() => { try { hudTick(); } catch (e) { log.warn('hud: ' + (e && e.stack || e)); } }, HUD_MS);
        // the head unit's page also changes with what isn't on the HUD (status, values): a slow refresh
        setInterval(changed, 1000);

        /* ---------- the head unit's page ---------- */
        function drawHud(cv, t) {
            const k = MIRROR.k, ox = MIRROR.ox, oy = MIRROR.oy, w = hud.W * k, h = hud.H * k;
            cv.roundRect(ox - 8, oy - 8, w + 16, h + 16, 12, '#0b0d10');
            cv.fillRect(ox, oy + hud.KEEP_FREE_Y * k, w, h - hud.KEEP_FREE_Y * k, withAlpha('#ff9f43', 0.10));
            cv.text('BMW speed · nav arrow (Waze) · kept free', ox + w / 2, oy + h - 16, 18, '#ff9f43', { align: 'center' });
            if (lastModel && lastModel.screen !== 'off') hud.paint(hud.surface(cv, k, ox, oy), lastModel, hud.themeOf(S.get('hudTheme')));
            else cv.text('HUD off: BMW\'s own', ox + w / 2, oy + h / 2, 30, t.dim, { align: 'center' });

            const x = 920;
            const s = lastSnap || {};
            const live = s.demo ? 'demo data' : 'live';
            const rows = [
                ['Drive mode', (s.mode ? MODE_NAMES[s.mode] : 'not known') + ' (' + live + ')'],
                ['Showing', lastModel ? MODE_NAMES[lastModel.screen] || lastModel.screen : '-'],
                ['Preview mode', preview === 'auto' ? 'Auto (follows the drive mode)' : MODE_NAMES[preview] + ' (until you drive off)'],
                ['Units', S.display('units')],
                ['HUD', out.status + (out.state ? ', layer ' + out.state : '')],
                ['Sent', Math.round(out.sentBytes / 1024) + ' KB in ' + out.frames + ' updates'],
                ['Diagnostics', data.diagState],
                ['Change a value', 'Tap it on the left, or Settings'],
            ];
            G.panel(cv, t, x, 62, 640, 440, 'Status');
            rows.forEach((r, i) => {
                cv.text(r[0], x + 28, 136 + i * 46, 20, t.dim);
                cv.text(fitTo(cv, String(r[1]), 22, 400), x + 220, 136 + i * 46, 22, t.text);
            });
        }
        function drawValues(cv, t) {
            const s = lastSnap || {};
            G.panel(cv, t, 40, 62, 1520, 440, 'Values' + (s.demo ? ' (demo data)' : ''));
            Object.keys(units.FIELDS).forEach((key, i) => {
                const f = units.field(key, s, S);
                const col = i < 7 ? 0 : 1, row = i % 7, x = 80 + col * 760, y = 140 + row * 50;
                cv.text(f.label, x, y, 20, t.dim);
                cv.text(f.value + (f.unit ? ' ' + f.unit : ''), x + 260, y, 26, t.text, { font: 'bold' });
            });
        }
        function fitTo(cv, s, size, w) {
            if (cv.textWidth(s, size) <= w) return s;
            while (s.length > 1 && cv.textWidth(s + '...', size) > w) s = s.slice(0, -1);
            return s + '...';
        }

        async function render(force) {
            if (!force && drawn === version) return;
            drawn = version;
            const t = ctx.theme(), cv = ctx.canvas(W, 520).clear(t.bg);
            if (page === 0) drawHud(cv, t); else drawValues(cv, t);
            G.frame(cv, t, TABS, page, []);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- a tap on a value in the HUD tab: pick what that slot shows ---------- */
        const SLOT_NAMES = { sportL1: 'Sport, left top', sportL2: 'Sport, left bottom', sportR1: 'Sport, right top', sportR2: 'Sport, right bottom',
            comfort1: 'Comfort, line 1', comfort2: 'Comfort, line 2', comfort3: 'Comfort, line 3', ecoBig: 'Eco Pro, large value', eco1: 'Eco Pro, right top', eco2: 'Eco Pro, right bottom' };
        function pickGroups() {
            const text = (key) => () => { const f = units.field(key, lastSnap || { now: Date.now() }, S); return f ? f.value + (f.unit ? ' ' + f.unit : '') : ''; };
            const own = units.options().filter((o) => units.FIELDS[o[0]]).map((o) => ({ key: o[0], name: o[1], text: text(o[0]) }));
            const groups = [{ name: 'Apex HUD', items: own }];
            V.LIST.forEach((x) => {
                let g = groups.find((q) => q.name === x.group);
                if (!g) groups.push(g = { name: x.group, items: [] });
                g.items.push({ key: x.key, name: x.name, text: text(x.key) });
            });
            groups.push({ name: 'Nothing', items: [{ key: 'off', name: 'Leave this place empty', text: () => '' }] });
            return groups;
        }
        function openPicker(slot) {
            const sheet = valueSheet({
                title: SLOT_NAMES[slot] || slot, groups: pickGroups, current: S.get(slot),
                choose: (key) => { log.info(slot + ' -> ' + key); S.set(slot, key); },
            });
            if (!ctx.sheet || !ctx.sheet(sheet)) log.info('picker: no sheets here (software renderer): Settings has the same choice');
        }
        ctx.onTap((x, y) => {
            if (page !== 0 || !lastModel) return;
            const hx = (x - MIRROR.ox) / MIRROR.k, hy = (y - MIRROR.oy) / MIRROR.k;
            const e = lastModel.els.find((q) => q.slot && hx >= q.r.x && hx < q.r.x + q.r.w && hy >= q.r.y && hy < q.r.y + q.r.h);
            if (e) openPicker(e.slot);
        });

        ctx.onTab((i) => { page = i; changed(); });
        ui.onClick('BTN_MODE', () => {
            preview = PREVIEWS[(PREVIEWS.indexOf(preview) + 1) % PREVIEWS.length];
            log.info('preview ' + preview);
            lastKey = ''; changed();
        });
        ctx.onLayout(changed);

        hudTick();
        ctx.loop('MAIN', 4, () => render(false));
        render(true).then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
