'use strict';
/**
 * values.js - every value a HUD slot can show besides Apex HUD's own (units.js FIELDS): Live Data's car signals
 * (ld_signals.js) and its engine-unit values (ld_useful.js, decoded with catalog/DME8FF_R.json or the OBD-II
 * standard, ld_std.js).
 *
 *   LIST                         [{ key, group, name, kind: 'sig' | 'dme', it }]   in the order the pickers show
 *   BY_KEY[key]
 *   new SignalStore(car)         the car signals as they come; value(it) -> { n, u } | { text } | { bad } | null
 *   new EngineReader(link, log)  reads the engine unit's values asked for, one request at a time
 *       .poll(entries)           read what these need now (call in a loop)
 *       .value(entry)            -> { n, u } | { text } | { bad } | { none } | null (not read yet)
 *   demoValue(entry, sim)        a believable value for demo mode
 *
 * Engine-unit identifiers are those of DME8FF_R (B58 / B48 / B38, G series). A car with another engine answers
 * the OBD-II candidates or refuses ("not available"). Nothing here writes to the car: requests go through
 * kit/readonly-diag.js, which lets only reads through.
 */
const path = require('path');
const SIG = require('./ld_signals');
const USEFUL = require('./ld_useful');
const STD = require('./ld_std');
const pack = require('./kit/pack');
const { decode } = require('./kit/sgbd');

const DME = 0x12;
const isNum = (v) => typeof v === 'number' && isFinite(v);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* ---------------- the list ---------------- */
// left out: raw numbers (scaling unknown), Live Data's trip computer, and its learned fuel signal
const skipSig = (it) => it.raw || it.tc || it.flow || it.id === 'instant';
const LIST = [];
SIG.GROUPS.forEach((g) => g.items.forEach((it) => {
    if (!skipSig(it)) LIST.push({ key: 'sig.' + it.id, group: 'Car: ' + g.group, name: it.name, kind: 'sig', it });
}));
USEFUL[DME].forEach((g) => g.items.forEach((it) => {
    let key = 'dme.' + slug(it.name), n = 2;
    while (LIST.some((x) => x.key === key)) key = 'dme.' + slug(it.name) + '-' + n++;
    LIST.push({ key, group: 'Engine: ' + g.group, name: it.name, kind: 'dme', it });
}));
const BY_KEY = {};
LIST.forEach((x) => { BY_KEY[x.key] = x; });

/** The HUD's short label of a value: its name in capitals, "cylinder 3" as "CYL 3". */
function label(x) {
    return String(x.name).replace(/, cylinder (\d)/, ' CYL $1').replace(/ \(sport display\)/, '').toUpperCase();
}

/* ---------------- car signals ---------------- */
// fields kit/car.js already watches (one proxy per interface): those values are taken from car.data()
const FROM_CAR = {
    rpm: (d) => d.rpm, coolant: (d) => d.coolant, oil: (d) => d.oil, speed: (d) => d.speed,
    gLong: (d) => d.gLong, gLat: (d) => d.gLat, torque: (d) => d.torque,
};
const UNIT_OF = { rpm: 'rpm', coolant: '°C', oil: '°C', speed: 'km/h', gLong: 'g', gLat: 'g', torque: 'Nm' };
const CAR_FIELDS = {
    'de.bmw.infotainment.vehicle.CDS': ['statusEngineSpeed2', 'statusEngineTemperature'],
    'de.bmw.infotainment.vehicle.CDS2': ['statusLongitudinalAccelerationMassCenter', 'statusLateralAccelerationMassCenter'],
    'de.bmw.infotainment.vehicle.Vehicle2': ['statusCarSpeed2'],
    'de.bmw.infrastructure.VehicleInformation': ['statusGearboxDrive', 'DataPowerTrain2'],
    'de.bmw.infotainment.drivingexcitement.FES': ['statusActualValueTorque2'],
};

class SignalStore {
    constructor(car) { this.car = car; this.last = {}; this.demoLast = {}; this.demoSt = {}; }
    /** fields to watch, per interface, that car.js doesn't watch: { iface: [field] } */
    static fields() {
        const all = SIG.fields(), out = {};
        Object.keys(all).forEach((i) => {
            const own = CAR_FIELDS[i] || [];
            const f = all[i].filter((x) => own.indexOf(x) < 0);
            if (f.length) out[i] = f;
        });
        return out;
    }
    feed(i, f, v) { if (v && typeof v === 'object') this.last[i + ' ' + f] = { v, t: Date.now() }; }
    demoTick(sim, t) { SIG.demo(sim, t, this.demoSt).forEach((x) => { this.demoLast[x[0] + ' ' + x[1]] = { v: x[2], t }; }); }
    value(it, depth) {
        const d = this.car.data();
        if (FROM_CAR[it.id]) { const n = FROM_CAR[it.id](d); return isNum(n) ? { n: it.id === 'torque' ? Math.max(0, n) : n, u: UNIT_OF[it.id] } : null; }
        if (it.id === 'gear') {
            if (d.stage === 'P' || d.stage === 'R' || d.stage === 'N') return { text: d.stage };
            return isNum(d.gear) && d.gear > 0 ? { text: 'D' + d.gear } : null;
        }
        if (it.calc) {
            return it.calc((id) => {
                const x = (depth || 0) < 3 && SIG.ITEMS[id] ? this.value(SIG.ITEMS[id], (depth || 0) + 1) : null;
                return x && isNum(x.n) ? x : null;
            });
        }
        const store = d.demo ? this.demoLast : this.last;
        let best = null;
        SIG.sourcesOf(it).forEach((s) => { const x = store[s.i + ' ' + s.f]; if (x && (!best || x.t > best.x.t)) best = { s, x }; });
        if (!best || Date.now() - best.x.t > 60000) return null;
        return SIG.value(it, best.s, best.x.v);
    }
}

/* ---------------- the engine unit ---------------- */
let CAT = null, DIDS = null, META = null;
function catalog() {
    if (DIDS) return DIDS;
    CAT = CAT || pack.open(path.join(__dirname, 'catalog'));
    DIDS = CAT.json('DME8FF_R.json') || {};
    META = CAT.json('DME8FF_R.meta.json') || {};
    return DIDS;
}

/** A candidate ('4436', '411A/2', 'OBD 0C', 'OBD 01/1') -> { ck, sid, id, entry, field, enums } or null. */
function resolve(c) {
    const m = /^(OBD [0-9A-F]{2}|[0-9A-F]{4})(?:\/(\d+))?$/.exec(c);
    if (!m) return null;
    const field = m[2] ? Number(m[2]) : 0;
    if (m[1].indexOf('OBD ') === 0) {
        const e = STD.OBD[m[1]];
        return e && e.f[field] ? { ck: m[1], sid: 0x01, id: e.id, entry: e, field, enums: STD.ENUMS } : null;
    }
    const e = catalog()[m[1]];
    return e && e.f[field] ? { ck: m[1], sid: 0x22, id: parseInt(m[1], 16), entry: e, field, enums: (META && META.enums) || {} } : null;
}

function convert(n, from, to) {
    if (!to || !from || from === to) return { n, u: to || from };
    const k = USEFUL.CONVERT[from] && USEFUL.CONVERT[from][to];
    return k ? { n: n * k, u: to } : { n, u: from };
}

const RETRY_MS = 30000;      // a refused identifier is asked again after this

class EngineReader {
    constructor(link, log) { this.link = link; this.log = log; this.res = {}; this.rr = 0; }

    cands(it) { return (it.c || []).map(resolve).filter(Boolean); }
    parts(it) { return it.minus ? it.minus.map(resolve) : null; }

    /** one candidate's value from its last reply: { n, u } / { text } / { bad } / null (no good reply) */
    one(it, r) {
        const x = this.res[r.ck];
        if (!x || !x.vals) return null;
        const v = x.vals[r.field], f = r.entry.f[r.field];
        if (!v || v.why) return null;
        if (it.bad && it.bad.indexOf(v.raw) >= 0) return { bad: true };
        if (it.map && it.map[v.raw] !== undefined) return { text: it.map[v.raw] };
        if (v.text !== undefined && v.text !== '') return { text: String(v.text) };
        if (!isNum(v.value)) return v.value === undefined ? null : { text: String(v.value) };
        const c = convert(v.value, f.u, it.u);
        if (c.u === '°C' && c.n < -45) return { bad: true };             // an unset temperature (-48, -273)
        if (it.lin) c.n = it.lin[0] + it.lin[1] * c.n;
        return c;
    }
    usable(r) { const x = this.res[r.ck]; return !x || !x.until || Date.now() > x.until; }
    /** the candidate an entry reads now: one that answered with a value, else the first not refused lately */
    active(it) {
        const cs = this.cands(it);
        return cs.find((r) => this.usable(r) && this.res[r.ck] && this.res[r.ck].vals && (this.one(it, r) || {}).bad !== true)
            || cs.find((r) => this.usable(r) && !(this.res[r.ck] && this.res[r.ck].vals))
            || cs.find((r) => this.usable(r)) || null;
    }
    value(entry) {
        const it = entry.it, ps = this.parts(it);
        if (ps) {
            if (!ps.every(Boolean)) return { none: true };
            const a = this.one(it, ps[0]), b = this.one(it, ps[1]);
            if (a && b && isNum(a.n) && isNum(b.n)) { const bb = convert(b.n, b.u, a.u); return { n: a.n - bb.n, u: a.u }; }
            return a && a.bad ? a : null;
        }
        const cs = this.cands(it);
        if (!cs.length) return { none: true };
        for (const r of cs) { const v = this.one(it, r); if (v && !v.bad) return v; }
        if (cs.every((r) => this.res[r.ck] && this.res[r.ck].refused)) return { none: true };
        return null;
    }
    /** the requests these entries need now */
    wanted(entries) {
        const out = [];
        entries.forEach((e) => {
            const ps = this.parts(e.it);
            (ps ? ps.filter(Boolean) : [this.active(e.it)].filter(Boolean)).forEach((r) => { if (this.usable(r) && !out.some((o) => o.ck === r.ck)) out.push(r); });
        });
        return out;
    }
    /** read one of what the entries need (round robin); false when there was nothing to read */
    async poll(entries) {
        const w = this.wanted(entries);
        if (!w.length) return false;
        const r = w[this.rr++ % w.length];
        const reply = r.sid === 0x22 ? await this.link.read(DME, r.id, 1500)
            : await this.link.physical(DME, 0x01, [r.id], 1500, (u) => (u[0] === 0x41 && u[1] === r.id) || (u[0] === 0x7F && u[1] === 0x01));
        const x = this.res[r.ck] = this.res[r.ck] || {};
        x.t = Date.now();
        if (!reply) { x.vals = null; return true; }
        if (reply[0] === 0x7F) { x.vals = null; x.refused = true; x.until = Date.now() + RETRY_MS; return true; }
        x.refused = false; x.until = 0;
        x.vals = decode(r.entry, reply, r.enums);
        return true;
    }
}

/* ---------------- demo ---------------- */
function demoValue(entry, s) {
    const it = entry.it, n = String(it.name).toLowerCase(), rpm = s.rpm || 800, wave = Math.sin(Date.now() / 3000);
    if (it.map) { const v = Object.keys(it.map).map((k) => it.map[k]).filter((t) => t && t !== '-'); return { text: v[0] || '-' }; }
    if (/oil pressure/.test(n)) return { n: (/absolute/.test(n) ? 1.0 : 0) + 1.2 + rpm / 7000 * 3.4, u: 'bar' };
    if (/boost|charge pressure/.test(n)) return { n: (/absolute/.test(n) ? 1.0 : 0) + Math.max(0, (rpm - 1500) / 4000) * 1.2, u: 'bar' };
    if (/engine speed/.test(n)) return { n: rpm, u: 'rpm' };
    if (/lambda/.test(n)) return { n: 1 + wave * 0.01 };
    const byUnit = { '°C': 88 + wave * 2, bar: 1.4, '%': 32 + wave * 5, V: 14.2, A: 12, l: 41, km: 23817, 'km/h': s.speed || 0, rpm,
        Nm: s.torque || 120, 'l/h': 2 + rpm / 7000 * 20, mm: 2.4, g: 6, h: 1234, '°': 12.5, 'kg/h': 90, hPa: 1013, s: 900, mg: 650, RON: 97.5 };
    const u = it.u || '';
    return { n: byUnit[u] !== undefined ? byUnit[u] : 0.98, u };
}

module.exports = { LIST, BY_KEY, label, SignalStore, EngineReader, demoValue, resolve, CAR_FIELDS, DME };
