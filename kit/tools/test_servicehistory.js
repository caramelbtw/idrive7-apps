'use strict';
// Service History: the record bytes, the add-only guard, and the whole app against a fake head unit whose transport
// records every request that reaches it. No SDK or vehicle needed:
//   node kit/tools/test_servicehistory.js                  (PREVIEW=<dir> also saves each page as a PNG)

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const EventEmitter = require('events');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime'), APP = path.join(ROOT, 'apps', 'servicehistory');
const load = Module._load;
let mguApp = null;
Module._load = function (req, parent, isMain) {
    if (req === './kit/mgu') return { run(a) { mguApp = a; } };
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
const { HistoryLink, record, check, verdict, ITEMS } = require(path.join(APP, 'link'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const ADD = [0x01, 0xA0, 0x81];

/* ---------- the record ---------- */
test('record bytes: date, mileage, workshop, items', () => {
    const r = record({ day: 14, month: 12, year: 2026 }, 48213, [1, 3], 'DIY');
    assert.deepStrictEqual(r, [
        14, 12, 0x07, 0xEA,             // 14.12.2026
        0,                              // correction counter
        0x00, 0x00, 0xBC, 0x55,         // 48213 km
        0,                              // independent
        0x44, 0x49, 0x59, 0x20, 0x20, 0x20, 0x20,   // 'DIY    '
        1, 2,                           // on time, 2 items
        1, 1, 0, 0, 0, 0, 0, 0,         // engine oil, on time
        3, 1, 0, 0, 0, 0, 0, 0,         // brake fluid, on time
    ]);
    assert.strictEqual(record({ day: 1, month: 1, year: 2030 }, 1, ITEMS.map((i) => i.code), 'GARAGE').length, 19 + 8 * ITEMS.length);
});

test('record refuses anything out of range', () => {
    const d = { day: 14, month: 12, year: 2026 };
    record(d, 48213, [1], 'DIY');
    [
        () => record({ day: 0, month: 12, year: 2026 }, 48213, [1], 'DIY'),
        () => record({ day: 32, month: 12, year: 2026 }, 48213, [1], 'DIY'),
        () => record({ day: 1, month: 13, year: 2026 }, 48213, [1], 'DIY'),
        () => record({ day: 1, month: 1, year: 1999 }, 48213, [1], 'DIY'),
        () => record(d, 0, [1], 'DIY'),
        () => record(d, 16777215, [1], 'DIY'),
        () => record(d, 1.5, [1], 'DIY'),
        () => record(d, 48213, [], 'DIY'),
        () => record(d, 48213, [1, 1], 'DIY'),
        () => record(d, 48213, [7], 'DIY'),
        () => record(d, 48213, [20], 'DIY'),            // pre-delivery inspection: a dealer's, not offered
        () => record(d, 48213, [1], ''),
        () => record(d, 48213, [1], 'TOOLONGID'),
        () => record(d, 48213, [1], 'DÏY'),
    ].forEach((f, i) => assert.throws(f, undefined, 'case ' + i));
});

/* ---------- the guard ---------- */
test('guard allows only 31 01 A0 81 + a well-formed record, or 31 01 A0 80 alone, to the head unit', () => {
    const rec = record({ day: 14, month: 12, year: 2026 }, 48213, [1, 3], 'DIY');
    check(0x63, 0x31, ADD.concat(rec));
    check(0x63, 0x31, [0x01, 0xA0, 0x80]);                     // erase the whole list
    const bad = [
        [0x63, 0x31, [0x01, 0xA0, 0x80].concat(rec)],              // erase with data
        [0x63, 0x31, [0x01, 0xA0, 0x80, 0x00]],
        [0x60, 0x31, [0x01, 0xA0, 0x80]],                          // erase on another unit
        [0xDF, 0x31, [0x01, 0xA0, 0x80]],
        [0x63, 0x31, [0x03, 0xA0, 0x80]],
        [0x63, 0x31, [0x01, 0xA0, 0x4A]],                          // NBT EVO's erase
        [0x63, 0x31, [0x03, 0xA0, 0x81].concat(rec)],              // results, not start
        [0x63, 0x31, [0x02, 0xA0, 0x81].concat(rec)],              // stop
        [0x63, 0x11, [0x01]],                                      // reset
        [0x63, 0x2E, [0x10, 0x01, 0x01]],                          // write
        [0x63, 0x22, [0xF1, 0x90]],                                // even a read
        [0x60, 0x31, ADD.concat(rec)],                             // another unit
        [0xDF, 0x31, ADD.concat(rec)],                             // all units
        [0x63, 0x31, ADD.concat(rec.slice(0, -1))],                // short
        [0x63, 0x31, ADD.concat(rec, [0])],                        // long
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i === 4 ? 1 : b)))],     // a correction
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i === 9 ? 1 : b)))],     // BMW dealer
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i === 17 ? 3 : b)))],    // incomplete
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i === 19 ? 99 : b)))],   // unknown item
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i === 27 ? 1 : b)))],    // the same item twice
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i === 22 ? 5 : b)))],    // distance left set
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i === 10 ? 0 : b)))],    // workshop ID not text
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i < 4 ? 0 : b)))],       // no date
        [0x63, 0x31, ADD.concat(rec.map((b, i) => (i >= 5 && i <= 8 ? 0xFF : b)))],   // no mileage
        [0x63, 0x31, ADD.concat([256])],
    ];
    bad.forEach(([a, s, d]) => assert.throws(() => check(a, s, d), /add-only/, 'not refused: ' + [a, s, d.slice(0, 6)].join(' ')));
});

test('verdict reads the head unit\'s answer', () => {
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x81]).ok, true);
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x81, 0x01]).ok, true);
    assert.match(verdict([0x71, 0x01, 0xA0, 0x81, 0x04]).text, /no write permission/);
    assert.match(verdict([0x7F, 0x31, 0x31]).text, /routine not available/);
    assert.match(verdict(null).text, /did not answer/);
    // the MGU's answer to a write that works: 00, maybe with a byte after it
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x81, 0x00]).ok, true);
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x81, 0x00, 0x01]).ok, true);
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x80, 0x00], true).ok, true);
    assert.match(verdict([0x71, 0x01, 0xA0, 0x80, 0x00], true).text, /erased/);
    assert.match(verdict([0x71, 0x01, 0xA0, 0x81, 0x00, 0x02]).text, /out of memory/);
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x81, 0x00, 0x02]).ok, false);
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x81, 0x00, 0x77]).ok, true);
    assert.strictEqual(verdict([0x71, 0x01, 0xA0, 0x81, 0x06]).ok, false);
});

test('app: the MGU answers 00: the add is saved, the erase clears the list', async () => {
    const sent = [];
    const app = await runApp(vals(), sent, (a, sid, d) => [0x71, 0x01, 0xA0, d[2], 0x00], 61234, true);
    await wait(20);
    await press(app, 'item1'); await press(app, 'add'); await press(app, 'add');
    await wait(300);
    await app.shot('x');
    assert.match(app.texts(), /Added to the service history/);
    const saved = () => JSON.parse(fs.readFileSync(path.join(app.ctx.dataDir, 'added.json'), 'utf8'));
    assert.strictEqual(saved().length, 1);
    let rec = await app.shot('x');
    const g = () => rec.targets.find((x) => x.key === 'gear').run();
    g(); rec = await app.shot('x'); g(); rec = await app.shot('x'); g();
    await press(app, 'wipeOpen'); await press(app, 'wipe'); await press(app, 'wipe');
    await wait(300);
    await app.shot('x');
    assert.match(app.texts(), /service history was erased/);
    assert.deepStrictEqual(saved(), []);
});

/* ---------- a fake head unit: every request recorded ---------- */
function fakeSignals(sent, answer, odo) {
    const bus = new EventEmitter();
    return {
        async proxy() { return { id: 'tasu' }; },
        async on(p, ev, fn) { bus.on(ev, fn); },
        async onAvailable(p, fn) { fn(true); },
        async watch(iface, inst, handlers) { if (odo !== undefined) setTimeout(() => handlers.statusRangeTankStatus({ mileageKilometre: odo }), 5); return {}; },
        async call(p, method, req) {
            assert.strictEqual(method, 'sendTasuRequest');
            const data = Array.from(req.udsData);
            sent.push([req.targetAddress, req.serviceID, data]);
            setTimeout(() => {
                const uds = (answer || (() => [0x71, 0x01, 0xA0, 0x81, 0x01]))(req.targetAddress, req.serviceID, data);
                if (uds) bus.emit('sendTasuResponse', { udsResponse: Buffer.from([0, 0, 0, 0, 0, 0, req.targetAddress, 0, 0].concat(uds)), errorCode: 'NO_ERROR' });
            }, 2);
            return 'NO_ERROR';
        },
    };
}
const quietLog = { info() {}, warn() {}, error() {} };

test('a blocked request never reaches the transport; an add sends one request', async () => {
    const sent = [], link = await new HistoryLink(fakeSignals(sent), quietLog).init();
    await assert.rejects(() => link.add([1, 2, 3]), /add-only/);
    assert.strictEqual(sent.length, 0);
    const rec = record({ day: 14, month: 12, year: 2026 }, 48213, [1], 'DIY');
    const res = await link.add(rec);
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(sent, [[0x63, 0x31, ADD.concat(rec)]]);
    assert.strictEqual(link.stats.blocked, 1);
});

/* ---------- the whole app on the fake head unit ---------- */
async function runApp(vals, sent, answer, odo, own) {
    const { Recorder, play } = require(path.join(KIT, 'record'));
    const { Canvas } = require(path.join(KIT, 'canvas'));
    const themes = require(path.join(KIT, 'themes'));
    const clicks = {}, frames = [];
    let tab = null, kick = null;
    mguApp = null;
    delete require.cache[require.resolve(path.join(APP, 'main'))];
    require(path.join(APP, 'main'));
    const ctx = {
        log: quietLog, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-')),
        signals: fakeSignals(sent, answer, odo),
        settings: { get: (k) => vals[k], set: (k, v) => { vals[k] = v; }, onChange() {} },
        theme: () => themes.theme(vals.theme),
        canvas: (w, h) => {
            const r = new Recorder(w, h), text = r.text.bind(r);
            r.own = own;
            r.said = [];
            r.text = (str, ...a) => { r.said.push(String(str)); return text(str, ...a); };
            return r;
        },
        ui: {
            onClick(id, fn) { clicks[id] = fn; }, text() {}, isVisible: () => true, onVisible() {}, onFocus() {},
            async image(id, cv) { frames.push(cv); },
        },
        onTab(fn) { tab = fn; }, onLayout() {}, hideButton() {},
        loop(name, fps, fn) { kick = fn; return { kick() {} }; },
    };
    await mguApp.start(ctx);
    const last = () => frames[frames.length - 1];
    const shot = async (name) => {
        await kick();
        if (process.env.PREVIEW) {
            const c = new Canvas(last().w, last().h);
            play(last().words(), c);
            fs.mkdirSync(process.env.PREVIEW, { recursive: true });
            fs.writeFileSync(path.join(process.env.PREVIEW, name + '.png'), c.png());
        }
        return last();
    };
    const texts = () => (last() && last().said ? last().said.join(' | ') : '');
    return { ctx, clicks, tab: (i) => tab(i), shot, texts, last };
}
const vals = (o) => Object.assign({ theme: 'm_tricolour', units: 'kmh', workshop: 'DIY', demo: 'off' }, o);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('app: picks services with the bar, adds after the confirm press, with the car\'s date and mileage', async () => {
    const sent = [];
    const app = await runApp(vals(), sent, null, 61234, false);
    await wait(50);
    await app.shot('1-new-entry');
    assert.match(app.texts(), /61 234 km/);
    assert.match(app.texts(), /Pick the services|ADD TO SERVICE HISTORY/);
    app.clicks.BTN_ADD();                               // nothing picked: nothing happens
    await wait(20);
    assert.strictEqual(sent.length, 0);
    app.clicks.BTN_SELECT();                            // engine oil
    app.clicks.BTN_NEXT(); app.clicks.BTN_NEXT(); app.clicks.BTN_NEXT();
    app.clicks.BTN_SELECT();                            // brake fluid (4th tile)
    await app.shot('2-picked');
    assert.match(app.texts(), /2 selected/);
    app.clicks.BTN_ADD();                               // armed
    await app.shot('3-confirm');
    assert.match(app.texts(), /PRESS AGAIN TO CONFIRM/);
    assert.strictEqual(sent.length, 0, 'the first press sends nothing');
    app.clicks.BTN_ADD();                               // confirmed
    await wait(300);
    assert.strictEqual(sent.length, 1);
    const [a, s, d] = sent[0], now = new Date();
    check(a, s, d);
    assert.deepStrictEqual(d.slice(0, 3), ADD);
    const r = d.slice(3);
    assert.deepStrictEqual(r.slice(0, 4), [now.getDate(), now.getMonth() + 1, now.getFullYear() >> 8, now.getFullYear() & 0xFF]);
    assert.strictEqual(((r[5] << 24) | (r[6] << 16) | (r[7] << 8) | r[8]) >>> 0, 61234);
    assert.deepStrictEqual([r[18], r[19], r[27]], [2, 1, 3]);
    await app.shot('4-added');
    assert.match(app.texts(), /Added to the service history/);
    const saved = JSON.parse(fs.readFileSync(path.join(app.ctx.dataDir, 'added.json'), 'utf8'));
    assert.strictEqual(saved.length, 1);
    assert.deepStrictEqual(saved[0].codes, [1, 3]);
    assert.doesNotMatch(app.texts(), /RECORDS|Records/i, 'no Records tab until unlocked');
});

test('app: no mileage from the car, no add; a refusal is shown and not saved', async () => {
    const sent = [];
    const app = await runApp(vals(), sent, () => [0x7F, 0x31, 0x22], undefined, false);
    await wait(20);
    app.clicks.BTN_SELECT(); app.clicks.BTN_ADD(); app.clicks.BTN_ADD();
    await wait(50);
    await app.shot('6-no-mileage');
    assert.strictEqual(sent.length, 0);
    assert.match(app.texts(), /Waiting for the instrument cluster/);

    const sent2 = [];
    const app2 = await runApp(vals(), sent2, () => [0x7F, 0x31, 0x22], 1000, false);
    await wait(20);
    app2.clicks.BTN_SELECT(); app2.clicks.BTN_ADD(); app2.clicks.BTN_ADD();
    await wait(300);
    await app2.shot('7-refused');
    assert.strictEqual(sent2.length, 1);
    assert.match(app2.texts(), /refused \(conditions not correct\)/);
    assert.ok(!fs.existsSync(path.join(app2.ctx.dataDir, 'added.json')));
});

test('app: where the kit runs the screen, tiles and Add are page targets', async () => {
    const sent = [];
    const app = await runApp(vals({ units: 'mph' }), sent, null, 80467, true);
    await wait(20);
    let rec = await app.shot('8-gpu');
    assert.match(app.texts(), /50 000 mi/);
    const tgt = (k) => rec.targets.find((q) => q.key === k);
    assert.ok(tgt('item1') && tgt('item10'), 'tiles are targets');
    assert.ok(!tgt('add'), 'no Add target until something is picked');
    tgt('item10').run();
    rec = await app.shot('9-gpu-picked');
    tgt('add') || assert.fail('Add is a target');
    rec.targets.find((q) => q.key === 'add').run();
    rec = await app.shot('10-gpu-confirm');
    rec.targets.find((q) => q.key === 'add').run();
    await wait(300);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0][2][3 + 19], 10, 'spark plugs');
});

test('app: demo adds nothing to the car', async () => {
    const sent = [];
    const app = await runApp(vals({ demo: 'on' }), sent, null, undefined, false);
    await wait(20);
    assert.match(app.texts() || (await app.shot('x'), app.texts()), /48 213 km/);
    app.clicks.BTN_SELECT(); app.clicks.BTN_ADD(); app.clicks.BTN_ADD();
    await wait(900);
    await app.shot('11-demo');
    assert.strictEqual(sent.length, 0);
    assert.match(app.texts(), /demo: nothing was sent/);
});

/** press the target with this key on the frame now shown (tap or controller), then draw the next frame */
async function press(app, key, name) {
    const rec = await app.shot(name || 'x');
    const q = rec.targets.find((x) => x.key === key);
    if (!q) throw new Error('no target ' + key + ' (have ' + rec.targets.map((x) => x.key).join(',') + ')');
    await q.run();
    return app.shot(name || 'x');
}

test('settings: the gear opens them; the name typed is saved; km / miles and the theme', async () => {
    const sent = [], v = vals();
    const app = await runApp(v, sent, null, 61234, true);
    await wait(20);
    await press(app, 'gear', '12-settings');
    assert.match(app.texts(), /Who did the work|WHO DID THE WORK/);
    await press(app, 'name');
    for (const k of ['kback', 'kback', 'kback', 'kB', 'kM', 'kW', 'kspace', 'k1']) await press(app, k);
    await app.shot('13-keyboard');
    await press(app, 'kbSave');
    assert.strictEqual(v.workshop, 'BMW 1', 'saved with the settings');
    await press(app, 'umph');
    assert.strictEqual(v.units, 'mph');
    await press(app, 'thamber', '14-settings-amber');
    assert.strictEqual(v.theme, 'amber');
    await press(app, 'done');
    await press(app, 'item1'); await press(app, 'add'); await press(app, 'add');
    await wait(300);
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(sent[0][2].slice(3 + 10, 3 + 17), [0x42, 0x4D, 0x57, 0x20, 0x31, 0x20, 0x20], "'BMW 1  '");
    assert.strictEqual(sent[0][2][3 + 9], 0, 'still an independent workshop');
});

test('records: remove from the list, a past service', async () => {
    const sent = [], v = vals();
    const app = await runApp(v, sent, null, 61234, true);
    await wait(20);
    await press(app, 'item1'); await press(app, 'add'); await press(app, 'add');
    await wait(300);
    assert.strictEqual(sent.length, 1);
    let rec = await app.shot('x');
    const g = () => rec.targets.find((x) => x.key === 'gear').run();
    g(); rec = await app.shot('x'); g(); rec = await app.shot('x'); g();
    await app.shot('15-records');
    assert.match(app.texts(), /RECORDS/);
    assert.match(app.texts(), /61 234 km/);

    // a past service: yesterday at 60 000 km
    await press(app, 'past');
    await press(app, 'day-');
    await press(app, 'km');
    for (const k of ['k6', 'k0', 'k0', 'k0', 'k0']) await press(app, k);
    await press(app, 'kbSave');
    await press(app, 'item11', '16-past');
    assert.match(app.texts(), /60 000 km/);
    await press(app, 'addPast'); await press(app, 'addPast');
    await wait(300);
    assert.strictEqual(sent.length, 2);
    const r = sent[1][2].slice(3), y = new Date(Date.now() - 86400000);
    check(sent[1][0], sent[1][1], sent[1][2]);
    assert.deepStrictEqual(r.slice(0, 2), [y.getDate(), y.getMonth() + 1]);
    assert.strictEqual(((r[5] << 24) | (r[6] << 16) | (r[7] << 8) | r[8]) >>> 0, 60000);
    await app.shot('17-records-2');
    assert.match(app.texts(), /entered later/);

    // more than the car has today, or out of order with the records: not added
    await press(app, 'past');
    await press(app, 'km');
    for (const k of ['k9', 'k9', 'k9', 'k9', 'k9']) await press(app, k);
    await press(app, 'kbSave');
    await press(app, 'item1', '18-past-too-far');
    assert.match(app.texts(), /More than the car/);
    let rec2 = await app.shot('x');
    assert.ok(!rec2.targets.find((x) => x.key === 'addPast'), 'no Add while the mileage is wrong');
    await press(app, 'km');
    for (const k of ['k5', 'k9', 'k0', 'k0', 'k0']) await press(app, k);
    await press(app, 'kbSave');
    await press(app, 'day+');                                          // stays today: never after it
    assert.ok(!/ 16 Dec /.test(' ' + app.texts()));                     // today, 59 000 < yesterday's 60 000
    assert.match(app.texts(), /Doesn.t fit/);
    await press(app, 'cancelPast');

    // remove: twice (confirm); gone from the list and the file, nothing sent
    const saved = () => JSON.parse(fs.readFileSync(path.join(app.ctx.dataDir, 'added.json'), 'utf8'));
    assert.strictEqual(saved().length, 2);
    rec2 = await app.shot('x');
    const rm = rec2.targets.filter((x) => /^rm/.test(x.key))[0].key;
    await press(app, rm);
    await press(app, rm, '19-removed');
    assert.strictEqual(saved().length, 1);
    assert.strictEqual(sent.length, 2, 'removing sends nothing to the car');
    assert.match(app.texts(), /Removed/);

    // again: the tab goes
    rec = await app.shot('x'); g(); rec = await app.shot('x'); g(); rec = await app.shot('x'); g();
    await app.shot('x');
    assert.doesNotMatch(app.texts(), /RECORDS/);
});

test('erase: a dialog, two presses; Cancel sends nothing', async () => {
    const sent = [];
    const app = await runApp(vals(), sent, (a, sid, d) => [0x71, 0x01, 0xA0, d[2], 0x01], 61234, true);
    await wait(20);
    await press(app, 'item1'); await press(app, 'add'); await press(app, 'add');
    await wait(300);
    assert.strictEqual(sent.length, 1);
    let rec = await app.shot('x');
    const g = () => rec.targets.find((x) => x.key === 'gear').run();
    g(); rec = await app.shot('x'); g(); rec = await app.shot('x'); g();
    await press(app, 'wipeOpen', '20-erase-dialog');
    assert.match(app.texts(), /BMW dealer entries too/);
    await press(app, 'wipeCancel');
    assert.strictEqual(sent.length, 1, 'Cancel sends nothing');
    await press(app, 'wipeOpen');
    await press(app, 'wipe', '21-erase-confirm');
    assert.match(app.texts(), /PRESS AGAIN TO ERASE/);
    assert.strictEqual(sent.length, 1, 'the first press sends nothing');
    await press(app, 'wipe');
    await wait(300);
    assert.deepStrictEqual(sent[1], [0x63, 0x31, [0x01, 0xA0, 0x80]]);
    await app.shot('22-erased');
    assert.match(app.texts(), /service history was erased/);
    assert.match(app.texts(), /Nothing added yet/);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(app.ctx.dataDir, 'added.json'), 'utf8')), []);
});

test('erase refused by the head unit: the list is kept', async () => {
    const sent = [];
    const app = await runApp(vals(), sent, (a, sid, d) => (d[2] === 0x80 ? [0x7F, 0x31, 0x33] : [0x71, 0x01, 0xA0, 0x81]), 61234, true);
    await wait(20);
    await press(app, 'item1'); await press(app, 'add'); await press(app, 'add');
    await wait(300);
    let rec = await app.shot('x');
    const g = () => rec.targets.find((x) => x.key === 'gear').run();
    g(); rec = await app.shot('x'); g(); rec = await app.shot('x'); g();
    await press(app, 'wipeOpen'); await press(app, 'wipe'); await press(app, 'wipe');
    await wait(300);
    await app.shot('x');
    assert.match(app.texts(), /refused \(security access denied\)/);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(app.ctx.dataDir, 'added.json'), 'utf8')).length, 1);
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
    }
    console.log(failed ? failed + ' failed' : 'Service History checks passed.');
    process.exit(failed ? 1 : 0);
})();
