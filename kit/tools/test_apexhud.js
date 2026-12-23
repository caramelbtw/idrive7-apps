'use strict';
// Apex HUD: units, drive modes, the dirty-rect packing and - pixel by pixel - that no screen draws into the
// bottom row (BMW's speed and the navigation's turn arrow, Waze included) or outside its own boxes.
// No SDK or car needed:
//   node kit/tools/test_apexhud.js            (PREVIEW=<dir> also saves each HUD screen as a PNG)

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime'), APP = path.join(ROOT, 'apps', 'apexhud');
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
const units = require(path.join(APP, 'units'));
const hud = require(path.join(APP, 'hud'));
const { driveModeOf } = require(path.join(APP, 'data'));
const { diff, pack } = require(path.join(APP, 'hud_out'));
const { Canvas } = require(path.join(KIT, 'canvas'));
const V = require(path.join(APP, 'values'));
const OPTS = require('./apexhud_options');

const SPEC = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
function settings(over) {
    const v = {};
    SPEC.settings.forEach((s) => { v[s.key] = s.default; });
    Object.assign(v, over || {});
    return { get: (k) => v[k], set: (k, x) => { v[k] = x; }, onChange() {}, display: (k) => String(v[k]), values: v };
}
const SNAP = { now: Date.UTC(2026, 11, 15, 19, 32), demo: true, mode: 'sport', rpm: 6350, speed: 88, gear: 3, stage: 'D',
    gLat: -0.82, gLong: 0.31, oil: 104, coolant: 92, torque: 400, boost: 1.0, rangeKm: 662, outside: 6, lph: 7.1, l100Now: 8.07, l100Trip: 8.1 };
const FIELD_KEYS = SPEC.settings.find((s) => s.key === 'sportL1').options.map((o) => o[0]);

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/* ---------- units ---------- */
test('US units are the default', () => {
    const S = settings({ tz: '0' });
    const t = (k) => { const f = units.field(k, SNAP, S); return f.value + ' ' + f.unit; };
    assert.strictEqual(t('oil'), '219 °F');
    assert.strictEqual(t('boost'), '14.5 psi');
    assert.strictEqual(t('range'), '411 mi');
    assert.strictEqual(t('tripavg'), '29.0 MPG');
    assert.strictEqual(t('torque'), '295 lb-ft');
    assert.strictEqual(t('power'), '357 hp');
    assert.strictEqual(t('time'), '7:32 PM');   // tz GMT, below
});
test('metric and each unit on its own', () => {
    const S = settings(Object.assign({}, units.PRESETS.metric));
    const t = (k) => { const f = units.field(k, SNAP, S); return f.value + ' ' + f.unit; };
    assert.strictEqual(t('oil'), '104 °C');
    assert.strictEqual(t('boost'), '1.00 bar');
    assert.strictEqual(t('range'), '662 km');
    assert.strictEqual(t('tripavg'), '8.1 L/100');
    assert.strictEqual(t('torque'), '400 Nm');
    assert.strictEqual(t('power'), '266 kW');
    S.set('fuelUnit', 'mpguk'); assert.strictEqual(t('tripavg'), '34.9 MPG UK');
    S.set('fuelUnit', 'kml'); assert.strictEqual(t('tripavg'), '12.3 km/L');
    S.set('pressUnit', 'kpa'); assert.strictEqual(t('boost'), '100 kPa');
    S.set('powerUnit', 'ps'); assert.strictEqual(t('power'), '362 PS');
});
test('no reading shows --', () => {
    const S = settings();
    ['oil', 'boost', 'range', 'fuelnow', 'tripavg', 'outside', 'glat', 'torque', 'power'].forEach((k) =>
        assert.strictEqual(units.field(k, { now: 0 }, S).value, '--', k));
});
test('clock: head unit, GMT offsets, 12 and 24 hour', () => {
    const at = SNAP.now;   // 19:32 GMT
    assert.strictEqual(units.clock(at, settings({ tz: '-5' })).value, '2:32');
    assert.strictEqual(units.clock(at, settings({ tz: '-5' })).unit, 'PM');
    assert.strictEqual(units.clock(at, settings({ tz: '1', clock: '24' })).value, '20:32');
    assert.strictEqual(units.clock(Date.UTC(2026, 0, 1, 0, 5), settings({ tz: '0' })).value, '12:05');
});
test('the presets name every unit setting', () => {
    Object.keys(units.PRESETS).forEach((p) => Object.keys(units.PRESETS[p]).forEach((k) => {
        const s = SPEC.settings.find((x) => x.key === k);
        assert.ok(s, k);
        assert.ok(s.options.some((o) => o[0] === units.PRESETS[p][k]), p + '.' + k);
    }));
    assert.deepStrictEqual(Object.keys(units.PRESETS.us).map((k) => settings().get(k)), Object.keys(units.PRESETS.us).map((k) => units.PRESETS.us[k]));
});

/* ---------- every value (Live Data's signals and engine values) ---------- */
test('Settings lists the common values, as apexhud_options.js writes them; the picker every value', () => {
    assert.strictEqual(units.COMMON.filter((k) => !V.BY_KEY[k]).join(), '', 'common keys exist');
    const all = units.allOptions(), common = units.commonOptions();
    assert.strictEqual(all.length, units.options().length);
    common.forEach((o, i) => assert.deepStrictEqual(all[i], o, 'Settings\' list first, same order (the HMI rows)'));
    const want = JSON.stringify(common);
    OPTS.SLOTS.forEach((k) => assert.strictEqual(JSON.stringify(SPEC.settings.find((s) => s.key === k).options), want, k + ': run node kit/tools/apexhud_options.js'));
    const keys = units.allOptions().map((o) => o[0]);
    assert.strictEqual(new Set(keys).size, keys.length, 'keys unique');
    assert.ok(V.LIST.filter((x) => x.kind === 'sig').length >= 45 && V.LIST.filter((x) => x.kind === 'dme').length >= 120);
    OPTS.SLOTS.forEach((k) => assert.ok(common.some((o) => o[0] === SPEC.settings.find((s) => s.key === k).default), k + ' default'));
});
test('every engine value resolves to the catalog or OBD-II', () => {
    V.LIST.filter((x) => x.kind === 'dme').forEach((x) => {
        const cs = (x.it.c || []).concat(x.it.minus || []);
        assert.ok(cs.length, x.name);
        assert.ok(cs.some((c) => V.resolve(c)), x.name + ': none of ' + cs.join(', '));
    });
});
test('every car signal is declared in app.json', () => {
    const f = V.SignalStore.fields();
    Object.keys(V.CAR_FIELDS).forEach((i) => { f[i] = (f[i] || []).concat(V.CAR_FIELDS[i]); });
    Object.keys(f).forEach((i) => f[i].forEach((x) => assert.ok(SPEC.signals[i] && SPEC.signals[i][x], i + '.' + x)));
});
test('values in US units by default, metric on request', () => {
    const us = settings(), m = settings(units.PRESETS.metric);
    const g = (v, d, S) => { const x = units.generic(v, d, S); return x.value + ' ' + x.unit; };
    assert.strictEqual(g({ n: 3.1, u: 'bar' }, 2, us), '45.0 psi');
    assert.strictEqual(g({ n: 3.1, u: 'bar' }, 2, m), '3.10 bar');
    assert.strictEqual(g({ n: 1013, u: 'hPa' }, 0, us), '14.7 psi');
    assert.strictEqual(g({ n: 41, u: 'l' }, 0, us), '10.8 gal');
    assert.strictEqual(g({ n: 41, u: 'l' }, 0, m), '41 L');
    assert.strictEqual(g({ n: 100, u: 'km/h' }, 0, us), '62 mph');
    assert.strictEqual(g({ n: 23817, u: 'km' }, 0, us), '14,799 mi');
    assert.strictEqual(g({ n: 14.23, u: 'V' }, 2, us), '14.23 V');
    assert.strictEqual(g({ text: 'below minimum' }, 0, us), 'below minimum ');
    assert.strictEqual(g({ none: true }, 0, us), 'n/a ');
    assert.strictEqual(g(null, 0, us), '-- ');
});
test('oil pressure from the engine unit: 4436 minus 4201, in psi', async () => {
    const replies = {
        0x4436: [0x62, 0x44, 0x36, 0x0F, 0xA0],          // 4000 hPa absolute
        0x4201: [0x62, 0x42, 0x01, 0x65, 0x00],          // 25856 x 0.0390625 = 1010 hPa
    };
    const sent = [];
    const link = { read: async (ecu, did) => { sent.push(did); return replies[did] || [0x7F, 0x22, 0x31]; }, physical: async () => [0x7F, 0x01, 0x31] };
    const rd = new V.EngineReader(link, { info() {}, warn() {} });
    const x = V.BY_KEY['dme.oil-pressure'];
    assert.ok(x, 'dme.oil-pressure');
    assert.strictEqual(rd.value(x), null);
    for (let i = 0; i < 4; i++) await rd.poll([x]);
    const v = rd.value(x);
    assert.ok(Math.abs(v.n - 2.99) < 0.01, JSON.stringify(v));
    assert.strictEqual(units.field('dme.oil-pressure', { get: () => v }, settings()).value, '43.4');
    assert.deepStrictEqual(sent.filter((d, i, a) => a.indexOf(d) === i).sort(), [0x4201, 0x4436]);
    // a refused one: "n/a", and asked again only after 30 s
    const y = V.BY_KEY['dme.oil-level'];
    for (let i = 0; i < 3; i++) await rd.poll([y]);
    assert.deepStrictEqual(rd.value(y), { none: true });
    const before = sent.length; await rd.poll([y]); assert.strictEqual(sent.length, before);
});
test('demo values for every value', () => {
    V.LIST.filter((x) => x.kind === 'dme').forEach((x) => { const v = V.demoValue(x, SNAP); assert.ok(v && (typeof v.n === 'number' || typeof v.text === 'string'), x.name); });
});

/* ---------- drive mode ---------- */
test('drive mode from names and wire numbers', () => {
    [[1, 'sport'], [2, 'sport'], [4, 'comfort'], [7, 'eco'], [9, 'eco'], [10, 'comfort'], ['3', 'sport'],
        ['SPORT_PLUS', 'sport'], ['ECO_PRO', 'eco'], ['COMFORT', 'comfort'], ['ADAPTIVE', 'comfort'], [0, null], [15, null], ['X', null], [undefined, null]]
        .forEach((c) => assert.strictEqual(driveModeOf(c[0]), c[1], String(c[0])));
    const S = settings();
    assert.strictEqual(hud.screenFor('sport', S), 'sport');
    assert.strictEqual(hud.screenFor(null, S), 'comfort');
    assert.strictEqual(hud.screenFor('sport', settings({ sportShow: 'eco' })), 'eco');
    assert.strictEqual(hud.screenFor('sport', settings({ hud: 'off' })), 'off');
    assert.strictEqual(hud.screenFor('sport', S, 'eco'), 'eco');
});

/* ---------- dirty rects ---------- */
test('changed tiles packed and put back give the new frame', () => {
    const w = hud.W, h = hud.H, a = new Uint8Array(w * h * 4), b = Uint8Array.from(a);
    assert.deepStrictEqual(diff(a, b, w, h), []);
    for (let i = 0; i < 40; i++) { const x = (i * 37) % w, y = (i * 53) % h; b[(y * w + x) * 4 + 3] = 255; }
    const rects = diff(a, b, w, h), buf = pack(b, w, rects), c = Uint8Array.from(a);
    let o = 0;
    for (const r of rects) for (let j = r.y; j < r.y + r.h; j++) { c.set(buf.subarray(o, o + r.w * 4), (j * w + r.x) * 4); o += r.w * 4; }
    assert.strictEqual(o, buf.length);
    assert.deepStrictEqual(Buffer.from(c), Buffer.from(b));
});

/* ---------- collisions, by pixel ---------- */
function frameOf(m, theme) {
    const cv = new Canvas(hud.W, hud.H).clear([0, 0, 0, 0]);
    hud.paint(hud.surface(cv, 1, 0, 0), m, hud.themeOf(theme || 'm'));
    return cv;
}
/** Every drawn pixel: above the kept-free row, and inside an element's box (2 px for anti-aliasing). */
function checkPixels(m, label) {
    const cv = frameOf(m), d = cv.d, boxes = m.els.map((e) => e.r);
    let below = 0, outside = 0, where = '';
    for (let y = 0; y < hud.H; y++) {
        for (let x = 0; x < hud.W; x++) {
            if (d[(y * hud.W + x) * 4 + 3] < 24) continue;
            if (y >= hud.KEEP_FREE_Y && m.screen !== 'grid') { below++; where = where || x + ',' + y; }
            if (!boxes.some((r) => x >= r.x - 2 && x < r.x + r.w + 2 && y >= r.y - 2 && y < r.y + r.h + 2)) { outside++; where = where || x + ',' + y; }
        }
    }
    assert.strictEqual(below, 0, label + ': ' + below + ' px in the bottom row (first at ' + where + ')');
    assert.strictEqual(outside, 0, label + ': ' + outside + ' px outside its boxes (first at ' + where + ')');
    for (const e of m.els) {
        assert.ok(e.r.x >= 0 && e.r.y >= 0 && e.r.x + e.r.w <= hud.W, label + ': ' + e.id + ' off the layer');
        if (m.screen !== 'grid') assert.ok(e.r.y + e.r.h <= hud.KEEP_FREE_Y, label + ': ' + e.id + ' reaches the bottom row');
        m.els.forEach((o) => { if (o !== e) assert.ok(!hud.hit(e.r, o.r), label + ': ' + e.id + ' overlaps ' + o.id); });
    }
}
const SLOTS = { sport: ['sportL1', 'sportL2', 'sportR1', 'sportR2'], comfort: ['comfort1', 'comfort2', 'comfort3'], eco: ['ecoBig', 'eco1', 'eco2'] };
const WIDE = { rpm: 7000, oil: 151, coolant: 125, torque: 888, boost: 2.48, rangeKm: 1288, outside: -38, gLat: 1.88, gLong: -1.25, l100Now: 0.4, l100Trip: 0.4 };
test('every field in every slot, every unit: no collision, nothing in the bottom row', () => {
    let n = 0;
    const presets = Object.keys(units.PRESETS);
    for (const screen of Object.keys(SLOTS)) {
        for (const slot of SLOTS[screen]) {
            for (const f of FIELD_KEYS) {
                for (const p of presets) {
                    for (const snap of [SNAP, Object.assign({}, SNAP, WIDE)]) {
                        const o = Object.assign({ [slot]: f, warnings: false, pressUnit: 'kpa' }, units.PRESETS[p]);
                        const m = hud.model(snap, settings(o), { mode: screen });
                        checkPixels(m, screen + ' ' + slot + '=' + f + ' ' + p);
                        n++;
                    }
                }
            }
        }
    }
    assert.ok(n > 500);
});
test('every Live Data value in every slot, long texts too: no collision', () => {
    let n = 0;
    const long = { text: 'Comfort individual (very long text)' }, wide = { n: -12345.678, u: 'kg/h' };
    for (const screen of Object.keys(SLOTS)) {
        for (const slot of SLOTS[screen]) {
            for (const x of V.LIST) {
                for (const v of [V.demoValue(x, SNAP), long, wide]) {
                    const snap = Object.assign({}, SNAP, { get: () => v });
                    checkPixels(hud.model(snap, settings({ [slot]: x.key, warnings: false }), { mode: screen }), screen + ' ' + slot + '=' + x.key);
                    n++;
                }
            }
        }
    }
    assert.ok(n > 5000);
});
test('hot banner and cold note: no collision in any screen', () => {
    for (const screen of ['sport', 'comfort', 'eco']) {
        const hot = hud.model(Object.assign({}, SNAP, { oil: 140, coolant: 121 }), settings(), { mode: screen });
        assert.ok(hot.els.some((e) => e.kind === 'banner'), screen + ' banner');
        checkPixels(hot, screen + ' hot');
        const cold = hud.model(Object.assign({}, SNAP, { oil: 31 }), settings(), { mode: screen });
        assert.ok(cold.els.some((e) => e.id === 'cold note'), screen + ' cold');
        checkPixels(cold, screen + ' cold');
        checkPixels(hud.model(Object.assign({}, SNAP, { oil: 31 }), settings({ sportRev: false, sportGear: false }), { mode: screen }), screen + ' cold, no rev bar');
    }
    checkPixels(hud.model(SNAP, settings({ hud: 'grid' }), {}), 'grid');
    assert.strictEqual(hud.model(SNAP, settings({ hud: 'off' }), {}).els.length, 0);
});
test('rev bar: shift light flashes from redline - shift point', () => {
    const S = settings({ redline: 7000, shiftBefore: 300 });
    const rev = (rpm, now) => hud.model(Object.assign({}, SNAP, { rpm, now: now || 0 }), S, { mode: 'sport' }).els.find((e) => e.kind === 'rev');
    assert.strictEqual(rev(6600).flash, false);
    assert.strictEqual(rev(6700).flash, true);
    assert.notStrictEqual(rev(6800, 0).on, rev(6800, 125).on);
    assert.strictEqual(rev(3500).lit, 12);
    assert.strictEqual(rev(3500).warnSeg, 18, 'yellow from 3/4 of the bar');
    assert.strictEqual(rev(3500).shiftSeg, 21, 'red from 7/8 of the bar');
    Object.keys(hud.THEMES).forEach((k) => ['revY', 'revR', 'revYOff', 'revROff'].forEach((c) => assert.ok(hud.THEMES[k][c], k + '.' + c)));
});
test('the frame only changes when what it shows changes', () => {
    const S = settings();
    const a = hud.model(Object.assign({}, SNAP, { now: SNAP.now + 1000 }), S, { mode: 'comfort' });
    const b = hud.model(Object.assign({}, SNAP, { now: SNAP.now + 2000, rpm: 2222 }), S, { mode: 'comfort' });
    assert.strictEqual(a.key, b.key);
});

/* ---------- through the real HUD client, to a fake cluster-render ---------- */
test('frames reach the HUD: whole first, then only changed rects, as the client wants them', async () => {
    const net = require('net'), os = require('os');
    const { HudOut } = require(path.join(APP, 'hud_out'));
    const sock = process.platform === 'win32' ? '\\\\.\\pipe\\apexhud-test-' + process.pid : path.join(os.tmpdir(), 'apexhud-test-' + process.pid + '.sock');
    try { fs.unlinkSync(sock); } catch (e) { /* none */ }
    const W = hud.W, H = hud.H, seen = { layers: [], frames: 0, rectFrames: 0 };
    let image = null, gotFrame = null;
    const server = net.createServer((c) => {
        let buf = Buffer.alloc(0);
        c.on('data', (d) => {
            buf = Buffer.concat([buf, d]);
            while (buf.length >= 5 && buf.length >= 4 + buf.readUInt32LE(0)) {
                const len = buf.readUInt32LE(0), type = buf[4], body = buf.slice(5, 4 + len);
                buf = buf.slice(4 + len);
                if (type === 0x4a) {
                    const m = JSON.parse(body.toString('utf8'));
                    if (m.op === 'hello') {
                        const r = Buffer.from(JSON.stringify({ ev: 'hello', backend: 'fake', targets: 'hud' }));
                        const h = Buffer.alloc(5); h.writeUInt32LE(r.length + 1, 0); h[4] = 0x4a;
                        c.write(Buffer.concat([h, r]));
                    } else if (m.op === 'layer') seen.layers.push(m);
                } else if (type === 0x46) {
                    const n = body.readUInt16LE(12);
                    let off = 14 + n * 8;
                    if (!n) { image = Buffer.from(body.slice(off)); } else {
                        seen.rectFrames++;
                        for (let i = 0; i < n; i++) {
                            const x = body.readUInt16LE(14 + i * 8), y = body.readUInt16LE(16 + i * 8), w = body.readUInt16LE(18 + i * 8), h = body.readUInt16LE(20 + i * 8);
                            for (let j = 0; j < h; j++) { body.copy(image, ((y + j) * W + x) * 4, off, off + w * 4); off += w * 4; }
                        }
                    }
                    seen.frames++;
                    if (gotFrame) gotFrame();
                }
            }
        });
    });
    await new Promise((ok) => server.listen(sock, ok));
    const quiet = { info() {}, warn() {}, error() {} };
    const out = new HudOut({ spec: { id: 'apexhud', config: { socketPath: sock } } }, quiet, W, H);
    const waitFrame = () => new Promise((ok, no) => { const t = setTimeout(() => no(new Error('no frame reached the HUD; status: ' + out.status)), 3000); gotFrame = () => { clearTimeout(t); gotFrame = null; ok(); }; });
    try {
        await new Promise((ok, no) => { const t = setTimeout(() => no(new Error('never connected: ' + out.status)), 3000); out.cr.once('ready', () => { clearTimeout(t); ok(); }); });
        assert.ok(/^Connected/.test(out.status), out.status);
        assert.strictEqual(seen.layers.length, 1);
        assert.strictEqual(seen.layers[0].target, 'hud');
        assert.strictEqual(seen.layers[0].class, 'content');
        const S = settings();
        const a = frameOf(hud.model(SNAP, S, { mode: 'sport' })).d;          // a plain Uint8Array, as the canvas gives it
        assert.ok(!Buffer.isBuffer(a));
        let f = waitFrame(); out.push(a); await f;
        assert.ok(image && image.equals(Buffer.from(a.buffer, a.byteOffset, a.byteLength)), 'whole frame arrives as drawn');
        const b = frameOf(hud.model(Object.assign({}, SNAP, { gear: 4 }), S, { mode: 'sport' })).d;
        f = waitFrame(); out.push(b); await f;
        assert.strictEqual(seen.rectFrames, 1, 'second frame sent as changed rects');
        assert.ok(image.equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength)), 'changed rects put back give the new frame');
        assert.strictEqual(out.frames, 2);
    } finally {
        out.cr.close();
        await new Promise((ok) => server.close(ok));
    }
});

test('status says when cluster-render is not there', () => {
    const { HudOut } = require(path.join(APP, 'hud_out'));
    const quiet = { info() {}, warn() {}, error() {} };
    const out = new HudOut({ spec: { id: 'apexhud', config: { socketPath: path.join(ROOT, 'no-such-dir', 'render.sock') } } }, quiet, hud.W, hud.H);
    out.cr.close();
    assert.strictEqual(out.status, 'cluster-render is not installed or not running');
});

/* ---------- pictures ---------- */
function picture(m, theme, file) {
    const k = 1, cv = new Canvas(800, 480);
    cv.gradientRect(0, 0, 800, 480, ['#1a2230', '#252a31', '#111111']);
    cv.fill([[330, 250], [470, 250], [760, 480], [40, 480]], '#1b1d20');
    cv.strokeRoundRect(124, 100, 552, 280, 0, 1.5, '#3d5a8a');
    cv.fillRect(124, 100 + hud.KEEP_FREE_Y, 552, 280 - hud.KEEP_FREE_Y, [255, 159, 67, 28]);
    // stand-ins for what BMW draws in the bottom row: the limit sign, the speed, Waze's turn arrow
    cv.circle(164, 349, 24, '#ffffff'); cv.arc(164, 349, 19, 24, 0, 360, '#dd0000');
    cv.text('50', 164, 357, 22, '#000000', { font: 'bold', align: 'center', literal: true });
    cv.text('48', 300, 370, 48, '#dddddd', { font: 'light', align: 'center', literal: true });
    cv.fill([[480, 370], [480, 344], [502, 344], [502, 332], [520, 352], [502, 372], [502, 360], [488, 360], [488, 370]], '#dddddd');
    cv.text('0.2 mi', 530, 366, 26, '#dddddd', { font: 'label', literal: true });
    cv.blit(frameOf(m, theme), 124, 100);
    fs.writeFileSync(file, cv.png());
    void k;
}

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message || e)); }
    }
    const out = process.env.PREVIEW;
    if (out) {
        fs.mkdirSync(out, { recursive: true });
        const shots = [
            ['sport', SNAP, {}], ['comfort', SNAP, {}], ['eco', SNAP, {}],
            ['sport-hot', Object.assign({}, SNAP, { oil: 136 }), {}],
            ['comfort-cold', Object.assign({}, SNAP, { oil: 31, rpm: 900 }), {}],
            ['sport-metric', SNAP, units.PRESETS.metric],
            ['grid', SNAP, { hud: 'grid' }],
        ];
        for (const theme of Object.keys(hud.THEMES)) {
            for (const [name, snap, over] of shots) {
                if (theme !== 'm' && name !== 'sport' && name !== 'comfort') continue;
                const mode = name.split('-')[0] === 'grid' ? 'sport' : name.split('-')[0];
                picture(hud.model(snap, settings(over), { mode }), theme, path.join(out, 'apexhud-' + theme + '-' + name + '.png'));
            }
        }
        console.log('pictures in ' + out);
    }
    console.log(failed ? failed + ' failed' : 'all passed');
    process.exit(failed ? 1 : 0);
})();
