'use strict';
/**
 * Service History - add a service you did to the car's own Service history (the head unit's list).
 *
 * The page: today's date and time (the head unit's clock) and the mileage (the instrument cluster's odometer), shown
 * and never typed in. Pick the services done (tiles), then Add to service history (pressed twice: the second press
 * within 5 s confirms). One record goes to the head unit: that date, that mileage, an independent workshop with the
 * name from Settings, each service "on time".
 *
 * Settings (the gear, top right): who did the work (a shop name, DIY or a dealer code: up to 7 characters, what the
 * car's list shows), km or miles, the colour theme. Saved with the app's settings, so they survive a restart.
 *
 * Every request goes through link.js, which refuses anything but RoutineControl 31 01 A0 81 + one well-formed record
 * (add) or 31 01 A0 80 alone (erase the whole list), to the head unit (63). Nothing else can be changed or reset.
 * Nothing is asked of the car but the odometer signal until an add or an erase is confirmed.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const { fitText } = require('./kit/text-layout');
const themes = require('./kit/themes');
const { HistoryLink, record, ITEMS, MAX_ITEMS } = require('./link');

const W = 1600, H = 520;
const GO = '#2fd27a';
const CONFIRM_MS = 5000, TAPS_MS = 1200;
const DEMO_KM = 48213, KM_PER_MI = 1.609344;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const COLS = 4;
const GEAR = { x: 1528, y: 52, s: 44 };
const KEYS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL-', 'ZXCVBNM./&'];
const PAD = ['123', '456', '789'];
const NAME_MAX = 7, KM_DIGITS = 7;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, '0');
const group = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const isNum = (x) => typeof x === 'number' && isFinite(x);
const dateOf = (d) => ({ day: d.getDate(), month: d.getMonth() + 1, year: d.getFullYear() });
const dateText = (x) => x.day + ' ' + MONTHS[x.month - 1] + ' ' + x.year;
const dayNo = (x) => x.year * 10000 + x.month * 100 + x.day;
const daysIn = (m, y) => new Date(y, m, 0).getDate();
const cleanName = (s) => String(s || '').toUpperCase().replace(/[^\x20-\x7E]/g, '').slice(0, NAME_MAX);

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const link = new HistoryLink(ctx.signals, log);
        link.init().catch((e) => log.warn('diagnostic link: ' + e));
        const demo = () => settings.get('demo') === 'on' || (settings.get('demo') !== 'off' && !link.available);

        /* ---------- state ---------- */
        let odo = null;                   // km, from the instrument cluster
        const picked = new Set();         // item codes for today's entry
        const pastPicked = new Set();     // ... and for a past one
        let past = null;                  // a past entry being made: { date, km (in km, or null) }
        let cursor = -1;                  // the tile the bar's Select acts on (HMI's own screen)
        let view = 'entry';               // entry | settings | records | past
        let open = false;                 // the Records tab is there
        let kb = null;                    // keyboard: { field: 'name' | 'km', text }
        let wipe = false;                 // the erase dialog is open
        let version = 0, armed = '', armedAt = 0, sending = false, gearTaps = [];
        let note = null;                  // { text, ok } after an add (today's page) or on Records
        const demoAdded = [];
        const FILE = path.join(ctx.dataDir || '.', 'added.json');
        let added = [];
        try { added = JSON.parse(fs.readFileSync(FILE, 'utf8')) || []; } catch (e) { added = []; }
        const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(added)); } catch (e) { log.warn('added.json: ' + e); } };
        const changed = () => { version++; if (loop) loop.kick(); };

        // the odometer: KombiIF statusRangeTankStatus.mileageKilometre (16777215 = no value)
        if (ctx.signals && ctx.signals.watch) {
            Promise.resolve(ctx.signals.watch('de.bmw.infotainment.KombiIF', '1', {
                statusRangeTankStatus: (x) => {
                    const km = x && x.mileageKilometre;
                    if (isNum(km) && km > 0 && km < 16777215 && km !== odo) { odo = km; changed(); }
                },
            }, log)).catch((e) => log.warn('odometer: ' + (e && e.message || e)));
        }

        const km = () => (demo() ? DEMO_KM : odo);
        const workshop = () => cleanName(settings.get('workshop')) || 'DIY';
        const miles = () => settings.get('units') === 'mph';
        const distText = (k) => (miles() ? group(k / KM_PER_MI) + ' mi' : group(k) + ' km');
        const list = () => (demo() ? demoAdded : added);
        const isArmed = (k) => armed === k && Date.now() - armedAt < CONFIRM_MS;
        /** a press that must be confirmed: true on the second press within 5 s */
        const confirm = (k) => {
            if (isArmed(k)) { armed = ''; return true; }
            armed = k; armedAt = Date.now(); changed(); setTimeout(changed, CONFIRM_MS + 50);
            return false;
        };
        const sorted = () => list().slice().sort((a, b) => dayNo(b.date) - dayNo(a.date) || b.km - a.km);

        /** why the page's add can't go yet ('' = it can) */
        function blocker(isPast) {
            if (sending) return 'Adding...';
            if (!isNum(km())) return 'Waiting for the mileage from the car';
            if (!isPast) return picked.size ? '' : 'Pick the services you did';
            const today = dateOf(new Date());
            if (dayNo(past.date) > dayNo(today)) return 'The date is after today';
            if (!isNum(past.km)) return 'Enter the mileage on that day';
            if (past.km > km()) return 'More than the car\'s ' + distText(km()) + ' today';
            // the same order as the records already added: an earlier day, not more; a later day, not less
            const clash = list().find((e) => (dayNo(e.date) < dayNo(past.date) && e.km > past.km) || (dayNo(e.date) > dayNo(past.date) && e.km < past.km));
            if (clash) return 'Doesn\'t fit ' + dateText(clash.date) + ' at ' + distText(clash.km);
            return pastPicked.size ? '' : 'Pick the services you did';
        }

        /* ---------- actions ---------- */
        function toggle(set, code) {
            if (sending) return;
            if (set.has(code)) set.delete(code); else if (set.size < MAX_ITEMS) set.add(code);
            armed = ''; note = null; changed();
        }
        async function add(isPast) {
            if (blocker(isPast) || !confirm(isPast ? 'addPast' : 'add')) return;
            const set = isPast ? pastPicked : picked, now = new Date();
            const when = isPast ? past.date : dateOf(now), k = isPast ? past.km : km();
            const codes = ITEMS.map((i) => i.code).filter((c) => set.has(c));
            let rec;
            try { rec = record(when, k, codes, workshop()); } catch (e) { note = { ok: false, text: 'Not added: ' + e.message }; changed(); return; }
            sending = true; changed();
            let res;
            try {
                if (demo()) { await sleep(700); res = { ok: true, text: 'Added (demo: nothing was sent to the car)' }; }
                else res = await link.add(rec);
            } catch (e) { res = { ok: false, text: 'Not added: ' + e.message }; }
            sending = false;
            note = res;
            if (res.ok) {
                const entry = { at: now.getTime(), date: when, km: k, codes, by: workshop(), past: !!isPast };
                if (demo()) demoAdded.push(entry); else { added.push(entry); save(); }
                set.clear(); cursor = -1;
                if (isPast) { past = null; view = 'records'; }
            }
            changed();
        }
        function remove(e) {
            if (!confirm('rm' + e.at)) return;
            const l = list(), i = l.indexOf(e);
            if (i >= 0) l.splice(i, 1);
            if (!demo()) save();
            note = { ok: true, text: 'Removed ' + dateText(e.date) + ' from this list' };
            changed();
        }
        function go(v) { view = v; kb = null; wipe = false; armed = ''; note = null; changed(); }
        /** erase the car's whole service history (A080), from the dialog: the second press within 5 s */
        async function erase() {
            if (sending || !confirm('wipe')) return;
            sending = true; changed();
            let res;
            try {
                if (demo()) { await sleep(700); res = { ok: true, text: 'Erased (demo: nothing was sent to the car)' }; }
                else res = await link.erase();
            } catch (e) { res = { ok: false, text: 'Not erased: ' + e.message }; }
            sending = false; wipe = false; note = res;
            if (res.ok) { list().length = 0; if (!demo()) save(); }
            changed();
        }
        function startPast() {
            const d = dateOf(new Date());
            past = { date: d, km: null };
            pastPicked.clear();
            go('past');
        }
        function gear() {
            const now = Date.now();
            gearTaps = gearTaps.filter((x) => now - x < TAPS_MS).concat([now]);
            if (gearTaps.length >= 3) {
                gearTaps = [];
                open = !open;
                go(open ? 'records' : 'entry');
                return;
            }
            go(view === 'settings' ? 'entry' : 'settings');
        }
        function stepDate(part, d) {
            const x = past.date, was = Object.assign({}, x);
            if (part === 'year') x.year = Math.max(2000, Math.min(dateOf(new Date()).year, x.year + d));
            if (part === 'month') x.month = ((x.month - 1 + d + 12) % 12) + 1;
            if (part === 'day') x.day = ((x.day - 1 + d + daysIn(x.month, x.year)) % daysIn(x.month, x.year)) + 1;
            x.day = Math.min(x.day, daysIn(x.month, x.year));
            if (dayNo(x) > dayNo(dateOf(new Date()))) Object.assign(x, was);       // never after today
            armed = ''; changed();
        }
        function typeKey(k) {
            if (!kb) return;
            const max = kb.field === 'km' ? KM_DIGITS : NAME_MAX;
            if (k === 'back') kb.text = kb.text.slice(0, -1);
            else if (kb.text.length < max) kb.text += k;
            changed();
        }
        function kbDone() {
            if (kb.field === 'name') { const v = cleanName(kb.text).trim(); if (v) settings.set('workshop', v); }
            else { const n = parseInt(kb.text, 10); past.km = n > 0 ? Math.round(miles() ? n * KM_PER_MI : n) : null; }
            kb = null; armed = ''; changed();
        }

        /* ---------- drawing ---------- */
        // a press target where the kit runs the screen (tap or controller); the HMI's screen has the bar instead
        const target = (cv, x, y, w, h, run, key) => { if (cv.own && cv.target) cv.target(x, y, w, h, run, key); };
        // style: primary | ghost | sel (a picked option) | warn (armed) | off
        function btn(cv, t, x, y, w, h, text, style, size, run, key) {
            const A = t.sel || t.accent;
            const fill = style === 'primary' ? withAlpha(A, 0.9) : style === 'warn' ? withAlpha(t.warn, 0.9) : style === 'danger' ? withAlpha(t.crit, 0.9) : style === 'sel' ? withAlpha(A, 0.22)
                : style === 'off' ? withAlpha(t.text, 0.04) : withAlpha(t.text, 0.08);
            cv.roundRect(x, y, w, h, Math.min(12, h / 2), fill);
            if (style === 'sel') cv.strokeRoundRect(x, y, w, h, Math.min(12, h / 2), 2, A);
            const tc = style === 'warn' ? t.bg : style === 'primary' || style === 'danger' ? '#ffffff' : style === 'risky' ? t.crit : style === 'off' ? t.dim : t.text;
            cv.text(text, x + w / 2, y + h / 2 + size * 0.36, size, tc, { align: 'center', font: 'bold', spacing: 1 });
            if (run && style !== 'off') target(cv, x, y, w, h, run, key || text);
        }
        function wrap(cv, text, size, width, opts) {
            const out = [];
            let line = '';
            String(text).split(' ').forEach((w) => {
                const next = line ? line + ' ' + w : w;
                if (line && cv.textWidth(next, size, opts) > width) { out.push(line); line = w; } else line = next;
            });
            if (line) out.push(line);
            return out;
        }
        function label(cv, t, s, x, y) { cv.text(s, x, y, 16, t.dim, { font: 'bold', spacing: 1.8 }); }
        function lock(cv, t, x, y) {
            cv.strokeRoundRect(x + 3, y - 15, 10, 11, 5, 2, t.dim);
            cv.roundRect(x, y - 8, 16, 12, 3, t.dim);
        }
        function tick(cv, cx, cy, s, c) {
            cv.line(cx - 6 * s, cy + s, cx - 2 * s, cy + 5 * s, 3 * s, c);
            cv.line(cx - 2 * s, cy + 5 * s, cx + 6 * s, cy - 4 * s, 3 * s, c);
        }
        /** a status line: green tick or red mark, right-aligned at xr */
        function status(cv, t, n, xr, y, maxW) {
            const c = n.ok ? GO : t.crit, s = fitText(cv, n.text, 20, maxW), sw = cv.textWidth(s, 20);
            cv.circle(xr - sw - 22, y - 7, 11, c);
            if (n.ok) tick(cv, xr - sw - 22, y - 7, 0.75, t.bg); else cv.fillRect(xr - sw - 23.5, y - 14, 3, 10, t.bg);
            cv.text(s, xr, y, 20, c, { align: 'right' });
        }
        /** the big add button at the bottom of the left panel */
        function addButton(cv, t, p, isPast) {
            const bx = 48, by = p.y + p.h - 78, bw = 452, bh = 56, why = blocker(isPast), key = isPast ? 'addPast' : 'add';
            const on = !why, conf = on && isArmed(key);
            const txt = sending ? 'ADDING...' : conf ? 'PRESS AGAIN TO CONFIRM' : isPast ? 'ADD PAST SERVICE' : 'ADD TO SERVICE HISTORY';
            btn(cv, t, bx, by, bw, bh, txt, !on ? 'off' : conf ? 'warn' : 'primary', 20, () => add(isPast), key);
            if (!on) cv.strokeRoundRect(bx, by, bw, bh, 12, 1.5, withAlpha(t.text, 0.15));
            if (why && !sending && isPast) cv.text(fitText(cv, why, 18, bw), bx, by - 14, 18, isPast && past && (isNum(past.km) || why.indexOf('date') >= 0) ? t.warn : t.dim);
        }

        function drawFacts(cv, t) {
            const p = G.panel(cv, t, 24, 44, 500, 468, 'This service'), x = 48, now = new Date(), d = dateOf(now), k = km();
            label(cv, t, 'DATE', x, 118);
            cv.text(dateText(d), x, 162, 40, t.text, { font: 'bold' });
            cv.text(DAYS[now.getDay()] + ' · ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()), x, 196, 22, t.dim);
            label(cv, t, 'MILEAGE', x, 250);
            cv.text(isNum(k) ? distText(k) : '-- km', x, 296, 40, isNum(k) ? t.text : t.dim, { font: 'bold' });
            lock(cv, t, x, 330);
            cv.text(isNum(k) ? 'Date and mileage come from the car' : 'Waiting for the instrument cluster...', x + 26, 330, 18, t.dim);
            label(cv, t, 'DONE BY', x, 372);
            cv.text(workshop(), x, 402, 24, t.text, { font: 'bold' });
            addButton(cv, t, p, false);
        }

        function drawPastFacts(cv, t) {
            const p = G.panel(cv, t, 24, 44, 500, 468, 'Past service'), x = 48, dt = past.date;
            label(cv, t, 'DATE', x, 112);
            // day, month, year: a - and a + round each (3 x 146 + 2 x 7 = the panel's 452)
            [['day', String(dt.day)], ['month', MONTHS[dt.month - 1]], ['year', String(dt.year)]].forEach(([part, val], i) => {
                const gx = x + i * 153;
                cv.roundRect(gx, 126, 146, 52, 12, withAlpha(t.text, 0.05));
                btn(cv, t, gx, 126, 38, 52, '-', 'ghost', 26, () => stepDate(part, -1), part + '-');
                cv.text(val, gx + 73, 162, 26, t.text, { font: 'bold', align: 'center' });
                btn(cv, t, gx + 108, 126, 38, 52, '+', 'ghost', 26, () => stepDate(part, 1), part + '+');
            });
            label(cv, t, 'MILEAGE ON THAT DAY', x, 226);
            const has = isNum(past.km);
            cv.roundRect(x, 238, 452, 60, 12, withAlpha(t.text, 0.07));
            cv.strokeRoundRect(x, 238, 452, 60, 12, 1.5, withAlpha(t.text, 0.2));
            cv.text(has ? distText(past.km) : 'Tap to enter', x + 20, 279, has ? 32 : 24, has ? t.text : t.dim, { font: has ? 'bold' : 'normal' });
            cv.text('EDIT', x + 432, 276, 16, t.accent2 || t.accent, { font: 'bold', align: 'right', spacing: 1.5 });
            target(cv, x, 238, 452, 60, () => { kb = { field: 'km', text: '' }; changed(); }, 'km');
            cv.text(isNum(km()) ? 'Up to the car\'s ' + distText(km()) + ' today' : 'Waiting for the instrument cluster...', x, 324, 18, t.dim);
            label(cv, t, 'DONE BY', x, 366);
            cv.text(workshop(), x, 394, 24, t.text, { font: 'bold' });
            btn(cv, t, x + 330, 366, 122, 40, 'CANCEL', 'ghost', 16, () => { past = null; go('records'); }, 'cancelPast');
            addButton(cv, t, p, true);
        }

        function drawItems(cv, t, set, title) {
            const p = G.panel(cv, t, 540, 44, 1036, 468, title), A = t.sel || t.accent, xr = GEAR.x - 16;
            if (note && view === 'entry') status(cv, t, note, xr, 86, 640);
            else cv.text(set.size ? set.size + ' selected' : 'Tap each one you did', xr, 86, 20, set.size ? t.text : t.dim, { align: 'right' });
            const gx = 564, gy = 110, gap = 14, rows = Math.ceil(ITEMS.length / COLS);
            const tw = (1552 - gx - gap * (COLS - 1)) / COLS, th = Math.min(118, (p.y + p.h - 24 - gy - gap * (rows - 1)) / rows);
            ITEMS.forEach((it, i) => {
                const x = gx + (i % COLS) * (tw + gap), y = gy + Math.floor(i / COLS) * (th + gap), on = set.has(it.code);
                cv.roundRect(x, y, tw, th, 12, on ? withAlpha(A, 0.2) : withAlpha(t.text, 0.05));
                cv.strokeRoundRect(x, y, tw, th, 12, on ? 2 : 1, on ? A : withAlpha(t.text, 0.12));
                if (i === cursor && !cv.own && set === picked) cv.strokeRoundRect(x - 4, y - 4, tw + 8, th + 8, 15, 3, t.accent2 || t.accent);
                const cx = x + 32, cy = y + 34;
                if (on) { cv.circle(cx, cy, 15, A); tick(cv, cx, cy, 1, '#ffffff'); } else cv.arc(cx, cy, 13, 15, 0, 360, withAlpha(t.text, 0.35));
                const lines = wrap(cv, it.name, 22, tw - 36, { font: 'bold' }).slice(0, 2);
                lines.forEach((l, k) => cv.text(fitText(cv, l, 22, tw - 36, { font: 'bold' }), x + 18, y + th - 18 - (lines.length - 1 - k) * 27, 22,
                    on ? t.text : withAlpha(t.text, 0.85), { font: 'bold' }));
                target(cv, x, y, tw, th, () => toggle(set, it.code), 'item' + it.code);
            });
        }

        function drawSettings(cv, t) {
            G.panel(cv, t, 24, 44, 1552, 468, 'Settings');
            const x = 48, cur = settings.get('theme') || 'm_tricolour';
            label(cv, t, 'WHO DID THE WORK', x, 128);
            cv.roundRect(x, 142, 520, 64, 12, withAlpha(t.text, 0.07));
            cv.strokeRoundRect(x, 142, 520, 64, 12, 1.5, withAlpha(t.text, 0.2));
            cv.text(workshop(), x + 22, 186, 32, t.text, { font: 'bold', spacing: 2 });
            cv.text('EDIT', x + 500, 182, 16, t.accent2 || t.accent, { font: 'bold', align: 'right', spacing: 1.5 });
            target(cv, x, 142, 520, 64, () => { kb = { field: 'name', text: workshop() === 'DIY' && !settings.get('workshop') ? '' : workshop() }; changed(); }, 'name');
            btn(cv, t, x + 540, 150, 120, 48, 'DIY', workshop() === 'DIY' ? 'sel' : 'ghost', 18, () => { settings.set('workshop', 'DIY'); changed(); }, 'diy');
            cv.text('A shop name, DIY or a dealer code: up to 7 characters, as the car\'s list shows it', x, 236, 18, t.dim);

            label(cv, t, 'DISTANCE', x, 300);
            [['kmh', 'Kilometres'], ['mph', 'Miles']].forEach(([id, name], i) => {
                btn(cv, t, x + i * 222, 314, 210, 56, name, (settings.get('units') || 'kmh') === id ? 'sel' : 'ghost', 20, () => { settings.set('units', id); changed(); }, 'u' + id);
            });

            label(cv, t, 'THEME', 820, 300);
            themes.ids().forEach((id, i) => {
                btn(cv, t, 820 + (i % 2) * 362, 314 + Math.floor(i / 2) * 68, 350, 56, themes.THEMES[id].name, cur === id ? 'sel' : 'ghost', 20,
                    () => { settings.set('theme', id); changed(); }, 'th' + id);
            });
            btn(cv, t, 1336, 452, 216, 48, 'DONE', 'primary', 20, () => go('entry'), 'done');
        }

        function drawRecords(cv, t) {
            const p = G.panel(cv, t, 24, 44, 1552, 468, 'Records'), rows = sorted(), xr = GEAR.x - 16;
            if (note) status(cv, t, note, xr, 86, 720);
            else cv.text(demo() ? 'Demo: these are not on the car' : 'Added from this app, newest first', xr, 86, 18, t.dim, { align: 'right' });
            btn(cv, t, 48, 106, 300, 52, '+  ADD A PAST SERVICE', 'primary', 18, startPast, 'past');
            btn(cv, t, 362, 106, 300, 52, 'ERASE CAR\'S HISTORY', 'risky', 18, () => { wipe = true; armed = ''; changed(); }, 'wipeOpen');
            cv.strokeRoundRect(362, 106, 300, 52, 12, 1.5, withAlpha(t.crit, 0.7));
            cv.text(fitText(cv, 'Remove takes an entry off this list only: the car keeps it.', 18, 860), 686, 138, 18, t.dim);
            if (!rows.length) {
                cv.text('Nothing added yet', 800, 300, 30, t.dim, { font: 'bold', align: 'center' });
                return;
            }
            const rh = 70, top = 176, per = Math.floor((p.y + p.h - 16 - top) / rh);
            rows.slice(0, per).forEach((e, i) => {
                const y = top + i * rh, names = e.codes.map((c) => (ITEMS.find((it) => it.code === c) || { name: 'Item ' + c }).name), k = 'rm' + e.at;
                cv.roundRect(40, y, 1520, rh - 10, 10, withAlpha(t.text, 0.05));
                cv.text(dateText(e.date), 64, y + 28, 24, t.text, { font: 'bold' });
                cv.text(distText(e.km) + ' · ' + e.by + (e.past ? ' · entered later' : ''), 64, y + 51, 17, t.dim);
                cv.text(fitText(cv, names.join(', '), 20, 840), 450, y + 38, 20, t.text);
                const conf = isArmed(k);
                btn(cv, t, 1340, y + 8, 204, 44, conf ? 'CONFIRM' : 'REMOVE', conf ? 'warn' : 'ghost', 16, () => remove(e), k);
            });
            if (rows.length > per) cv.text('+' + (rows.length - per) + ' earlier', 1552, p.y + p.h - 18, 18, t.dim, { align: 'right' });
        }

        function drawKeyboard(cv, t) {
            const num = kb.field === 'km';
            cv.fillRect(0, 36, W, H - 36, t.bg);
            G.panel(cv, t, 24, 44, 1552, 468, num ? 'Mileage on that day (' + (miles() ? 'miles' : 'km') + ')' : 'Who did the work');
            cv.roundRect(48, 104, num ? 600 : 760, 64, 12, withAlpha(t.text, 0.08));
            cv.strokeRoundRect(48, 104, num ? 600 : 760, 64, 12, 2, t.sel || t.accent);
            const tx = kb.text || '';
            cv.text(tx, 70, 149, 34, t.text, { font: 'bold', spacing: 2 });
            cv.fillRect(70 + cv.textWidth(tx, 34, { font: 'bold', spacing: 2 }) + 4, 116, 3, 40, t.accent2 || t.accent);
            cv.text((num ? KM_DIGITS : NAME_MAX) - tx.length + ' left', num ? 628 : 788, 146, 18, t.dim, { align: 'right' });
            btn(cv, t, 1120, 108, 200, 56, 'CANCEL', 'ghost', 18, () => { kb = null; changed(); }, 'kbCancel');
            btn(cv, t, 1336, 108, 216, 56, 'SAVE', 'primary', 18, kbDone, 'kbSave');
            if (num) {
                PAD.concat(['0']).forEach((row, r) => row.split('').forEach((c, i) => {
                    const x = r === 3 ? 48 + 136 : 48 + i * 136;
                    btn(cv, t, x, 188 + r * 78, 124, 66, c, 'ghost', 30, () => typeKey(c), 'k' + c);
                }));
                btn(cv, t, 48 + 2 * 136, 188 + 3 * 78, 124, 66, 'DEL', 'ghost', 20, () => typeKey('back'), 'kback');
                return;
            }
            const kw = 140, kh = 54, gx = 48, gy = 184, step = kh + 10;
            KEYS.forEach((row, r) => row.split('').forEach((c, i) => {
                btn(cv, t, gx + i * (kw + 11), gy + r * step, kw, kh, c, 'ghost', 24, () => typeKey(c), 'k' + c);
            }));
            btn(cv, t, gx, gy + 4 * step, kw * 3 + 22, 52, 'SPACE', 'ghost', 18, () => typeKey(' '), 'kspace');
            btn(cv, t, gx + 3 * (kw + 11), gy + 4 * step, kw * 2 + 11, 52, 'DELETE', 'ghost', 18, () => typeKey('back'), 'kback');
        }

        function drawWipe(cv, t) {
            cv.fillRect(0, 36, W, H - 36, t.bg);
            G.panel(cv, t, 24, 44, 1552, 468, 'Erase the car\'s service history?');
            cv.circle(84, 160, 30, withAlpha(t.crit, 0.9));
            cv.fillRect(81, 140, 6, 26, '#ffffff'); cv.circle(84, 176, 4, '#ffffff');
            [['Every entry in the car\'s Service history is deleted, BMW dealer entries too.', t.text],
                ['It can\'t be undone: this app can\'t read the old entries back to restore them.', t.text],
                ['The records listed on this page are cleared as well.', t.dim]].forEach(([l, c], i) => cv.text(l, 140, 150 + i * 40, 24, c));
            const conf = isArmed('wipe');
            btn(cv, t, 140, 300, 300, 64, 'CANCEL', 'ghost', 20, () => { wipe = false; armed = ''; changed(); }, 'wipeCancel');
            btn(cv, t, 460, 300, 440, 64, sending ? 'ERASING...' : conf ? 'PRESS AGAIN TO ERASE' : 'ERASE EVERYTHING', sending ? 'off' : conf ? 'warn' : 'danger', 20, erase, 'wipe');
            cv.text(conf ? 'Press again within 5 seconds to erase.' : 'You will be asked to press it twice.', 140, 410, 20, conf ? t.warn : t.dim);
        }

        function drawGear(cv, t) {
            const g = GEAR, on = view === 'settings', A = t.accent2 || t.accent, cx = g.x + g.s / 2, cy = g.y + g.s / 2, r = 14;
            cv.roundRect(g.x, g.y, g.s, g.s, 10, on ? withAlpha(A, 0.22) : withAlpha(t.text, 0.09));
            if (on) cv.strokeRoundRect(g.x, g.y, g.s, g.s, 10, 2, A);
            const c = on ? A : t.text;
            for (let k = 0; k < 8; k++) {
                const a = k * Math.PI / 4, dx = Math.cos(a), dy = Math.sin(a), px = -dy, py = dx;
                const ri = r * 0.62, ro = r, wi = r * 0.24, wo = r * 0.17;
                cv.quad([[cx + dx * ri + px * wi, cy + dy * ri + py * wi], [cx + dx * ro + px * wo, cy + dy * ro + py * wo],
                    [cx + dx * ro - px * wo, cy + dy * ro - py * wo], [cx + dx * ri - px * wi, cy + dy * ri - py * wi]], c);
            }
            cv.arc(cx, cy, r * 0.3, r * 0.74, 0, 360, c);
            target(cv, g.x - 6, g.y - 6, g.s + 12, g.s + 12, gear, 'gear');
        }

        const tabs = () => (open ? ['New entry', 'Records'] : ['Service history']);
        const tabSel = () => (view === 'entry' ? 0 : view === 'records' || view === 'past' ? 1 : -1);
        let drawn = -1;
        async function render(force) {
            if (!force && drawn === version) return;
            drawn = version;
            const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg);
            if (view === 'settings') drawSettings(cv, t);
            else if (view === 'records') drawRecords(cv, t);
            else if (view === 'past') { drawPastFacts(cv, t); drawItems(cv, t, pastPicked, 'Services done that day'); }
            else { drawFacts(cv, t); drawItems(cv, t, picked, 'Services done'); }
            if (kb) drawKeyboard(cv, t); else if (wipe) drawWipe(cv, t); else drawGear(cv, t);
            G.frame(cv, t, tabs(), tabSel(), [demo() && { text: 'DEMO' }, sending && { text: 'ADDING', color: 'accent2' }]);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- input ---------- */
        // the HMI's own screen: the bar steps through the tiles; where the kit runs the screen they're on the page
        ['BTN_NEXT', 'BTN_SELECT', 'BTN_ADD'].forEach((id) => { if (ctx.hideButton) ctx.hideButton(id); });
        ui.onClick('BTN_NEXT', () => { go('entry'); cursor = (cursor + 1) % ITEMS.length; changed(); });
        ui.onClick('BTN_SELECT', () => { if (view !== 'entry') go('entry'); if (cursor < 0) cursor = 0; toggle(picked, ITEMS[cursor].code); });
        ui.onClick('BTN_ADD', () => { if (view !== 'entry') go('entry'); add(false); });
        ctx.onTab((i) => { if (kb || sending) return; if (i === 0) go('entry'); else if (open && i === 1) go('records'); });
        ctx.onLayout(changed);
        settings.onChange(() => { armed = ''; changed(); });
        setInterval(() => { if (ui.isVisible('MAIN')) changed(); }, 5000);          // the clock on the page

        var loop = ctx.loop('MAIN', 2, () => render(false));
        const redraw = () => { changed(); setTimeout(changed, 600); };
        ui.onVisible((name, on) => { if (name === 'MAIN') { armed = ''; if (!sending) wipe = false; if (on) redraw(); } });
        if (ui.onFocus) ui.onFocus((name, on) => { if (name === 'MAIN' && on) redraw(); });
        render(true).then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
