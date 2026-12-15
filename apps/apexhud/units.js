'use strict';
/**
 * units.js - the values the HUD can show, turned into text in the units the settings chose.
 *
 * Everything inside the app is metric (°C, bar, km, km/h, L/h, Nm); only the text changes.
 *   field(key, snap, settings) -> { label, value, unit }   ('--' when the car hasn't said)
 *   PRESETS.us / .metric / .uk -> the per-quantity settings "Units" sets in one go
 */
const V = require('./values');

const KM_PER_MI = 1.609344;
const L_PER_GAL = 3.785411784, L_PER_GAL_UK = 4.54609;
const PSI_PER_BAR = 14.5037738;
const LBFT_PER_NM = 0.737562149;
const HP_PER_KW = 1.34102209, PS_PER_KW = 1.35962162;

const PRESETS = {
    us: { tempUnit: 'f', pressUnit: 'psi', distUnit: 'mi', fuelUnit: 'mpg', torqueUnit: 'lbft', powerUnit: 'hp', clock: '12' },
    metric: { tempUnit: 'c', pressUnit: 'bar', distUnit: 'km', fuelUnit: 'l100', torqueUnit: 'nm', powerUnit: 'kw', clock: '24' },
    uk: { tempUnit: 'c', pressUnit: 'psi', distUnit: 'mi', fuelUnit: 'mpguk', torqueUnit: 'lbft', powerUnit: 'hp', clock: '24' },
};

const isNum = (v) => typeof v === 'number' && isFinite(v);
const NONE = '--';
const fixed = (v, d) => (isNum(v) ? v.toFixed(d) : NONE);
const round = (v) => (isNum(v) ? String(Math.round(v)) : NONE);
const group3 = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function temp(c, S) {
    const f = S.get('tempUnit') === 'f';
    return { value: round(isNum(c) ? (f ? c * 1.8 + 32 : c) : null), unit: f ? '°F' : '°C' };
}
function pressure(bar, S) {
    const u = S.get('pressUnit');
    if (u === 'kpa') return { value: round(isNum(bar) ? bar * 100 : null), unit: 'kPa' };
    if (u === 'bar') return { value: fixed(bar, 2), unit: 'bar' };
    return { value: fixed(isNum(bar) ? bar * PSI_PER_BAR : null, 1), unit: 'psi' };
}
function distance(km, S) {
    const mi = S.get('distUnit') === 'mi';
    const v = isNum(km) ? (mi ? km / KM_PER_MI : km) : null;
    return { value: isNum(v) ? group3(String(Math.round(v))) : NONE, unit: mi ? 'mi' : 'km' };
}
/** Fuel use from litres per 100 km; null = no reading (standing still, engine off). */
function economy(l100, S) {
    const u = S.get('fuelUnit'), ok = isNum(l100) && l100 > 0.3 && l100 < 99;
    if (u === 'l100') return { value: ok ? l100.toFixed(1) : NONE, unit: 'L/100' };
    if (u === 'kml') return { value: ok ? (100 / l100).toFixed(1) : NONE, unit: 'km/L' };
    const k = u === 'mpguk' ? 282.480936 : 235.214583;
    return { value: ok ? Math.min(99.9, k / l100).toFixed(1) : NONE, unit: u === 'mpguk' ? 'MPG UK' : 'MPG' };
}
function torque(nm, S) {
    const lb = S.get('torqueUnit') === 'lbft';
    return { value: round(isNum(nm) ? (lb ? nm * LBFT_PER_NM : nm) : null), unit: lb ? 'lb-ft' : 'Nm' };
}
function power(kw, S) {
    const u = S.get('powerUnit');
    const v = isNum(kw) ? (u === 'hp' ? kw * HP_PER_KW : u === 'ps' ? kw * PS_PER_KW : kw) : null;
    return { value: round(v), unit: u === 'hp' ? 'hp' : u === 'ps' ? 'PS' : 'kW' };
}
/** The time of day: the head unit's clock, or a fixed GMT offset (setting "tz"). */
function clock(nowMs, S) {
    const tz = S.get('tz');
    let h, m;
    if (tz === 'hu' || tz === undefined || tz === null) { const d = new Date(nowMs); h = d.getHours(); m = d.getMinutes(); }
    else { const d = new Date(nowMs + Number(tz) * 3600000); h = d.getUTCHours(); m = d.getUTCMinutes(); }
    const mm = (m < 10 ? '0' : '') + m;
    if (S.get('clock') === '24') return { value: (h < 10 ? '0' : '') + h + ':' + mm, unit: '' };
    return { value: ((h + 11) % 12 + 1) + ':' + mm, unit: h < 12 ? 'AM' : 'PM' };
}

const FIELDS = {
    oil: { label: 'OIL', get: (s, S) => temp(s.oil, S) },
    coolant: { label: 'COOLANT', get: (s, S) => temp(s.coolant, S) },
    boost: { label: 'BOOST', get: (s, S) => pressure(s.boost, S) },
    glat: { label: 'SIDEWAYS', get: (s) => ({ value: fixed(isNum(s.gLat) ? Math.abs(s.gLat) : null, 2), unit: 'g' }) },
    glong: { label: 'FORWARD', get: (s) => ({ value: fixed(s.gLong, 2), unit: 'g' }) },
    torque: { label: 'TORQUE', get: (s, S) => torque(s.torque, S) },
    power: { label: 'POWER', get: (s, S) => power(isNum(s.torque) && isNum(s.rpm) ? s.torque * s.rpm / 9549.3 : null, S) },
    rpm: { label: 'RPM', get: (s) => ({ value: isNum(s.rpm) ? group3(String(Math.round(s.rpm / 10) * 10)) : NONE, unit: '' }) },
    fuelnow: { label: 'NOW', get: (s, S) => economy(s.l100Now, S) },
    tripavg: { label: 'TRIP AVG', get: (s, S) => economy(s.l100Trip, S) },
    range: { label: 'RANGE', get: (s, S) => distance(s.rangeKm, S) },
    outside: { label: 'OUTSIDE', get: (s, S) => temp(s.outside, S) },
    time: { label: 'TIME', get: (s, S) => clock(s.now, S) },
};

/**
 * A value from values.js (Live Data's signals and engine values) in the units the settings chose.
 * v = { n, u } / { text } / { bad } / { none } / null; d = decimals for a number left in its own unit.
 */
function generic(v, d, S) {
    if (!v || v.bad) return { value: NONE, unit: '' };
    if (v.none) return { value: 'n/a', unit: '' };
    if (v.text !== undefined) return { value: String(v.text), unit: '' };
    if (!isNum(v.n)) return { value: NONE, unit: '' };
    const n = v.n, u = typeof v.u === 'string' ? v.u : '';
    const gal = S.get('fuelUnit') === 'mpg' ? L_PER_GAL : S.get('fuelUnit') === 'mpguk' ? L_PER_GAL_UK : 0;
    switch (u) {
    case '°C': return temp(n, S);
    case 'bar': return pressure(n, S);
    case 'hPa': return pressure(n / 1000, S);
    case 'kPa': return pressure(n / 100, S);
    case 'km': return distance(n, S);
    case 'km/h': { const mi = S.get('distUnit') === 'mi'; return { value: round(mi ? n / KM_PER_MI : n), unit: mi ? 'mph' : 'km/h' }; }
    case 'l': return gal ? { value: fixed(n / gal, 1), unit: 'gal' } : { value: fixed(n, d == null ? 1 : d), unit: 'L' };
    case 'l/h': return gal ? { value: fixed(n / gal, 2), unit: 'gal/h' } : { value: fixed(n, 1), unit: 'L/h' };
    case 'l/100km': case 'l/100 km': return economy(n, S);
    case 'Nm': return torque(n, S);
    case 'kW': return power(n, S);
    default: {
        const s = n.toFixed(d == null ? 1 : d);
        return { value: /^-0(\.0+)?$/.test(s) ? s.slice(1) : s, unit: u };
    }
    }
}

/** { key, label, value, unit } for a field key, or null for 'off' / an unknown key. */
function field(key, snap, S) {
    const f = FIELDS[key];
    if (f) { const v = f.get(snap, S); return { key, label: f.label, value: v.value, unit: v.unit }; }
    const x = V.BY_KEY[key];
    if (!x) return null;
    const v = generic(snap.get ? snap.get(key) : null, x.it.d, S);
    return { key, label: V.label(x), value: v.value, unit: v.unit };
}

// the values Settings lists for each slot (the HMI's settings have room for about 40 per slot); every other
// value is in the list a tap on the slot opens on the HUD tab
const COMMON = ['dme.oil-pressure', 'dme.engine-oil-in-the-sump', 'dme.oil-level-above-minimum', 'dme.intake-air',
    'dme.charge-air-before-throttle', 'dme.gearbox', 'dme.exhaust-after-catalyst-model', 'dme.boost', 'dme.boost-target-absolute',
    'dme.high-pressure-fuel-rail', 'dme.low-pressure-fuel', 'dme.ethanol-in-the-fuel', 'dme.lambda', 'dme.knock-control-retard-mean',
    'dme.ignition-angle', 'dme.throttle', 'dme.engine-load', 'dme.air-mass-flow', 'dme.wastegate-position-0-closed',
    'dme.fuel-quality-adapted', 'dme.battery-voltage', 'sig.pedal', 'sig.tank', 'sig.steer', 'sig.yaw', 'sig.avgCons1',
    'sig.pFL', 'sig.pFR', 'sig.pRL', 'sig.pRR'];
/** What Settings lists for a slot: Apex HUD's own, the common values, "Nothing". */
function commonOptions() {
    const all = options(), own = all.filter((o) => FIELDS[o[0]]);
    return own.concat(COMMON.map((k) => all.find((o) => o[0] === k)).filter(Boolean), [['off', 'Nothing']]);
}
/** Every value: exactly Settings' list first ("Nothing" included: the HMI's rows keep their values), then the rest. */
function allOptions() {
    const c = commonOptions();
    return c.concat(options().filter((o) => !c.some((x) => x[0] === o[0])));
}

/** Every value a slot can show: [[key, label]] - Apex HUD's own, then Live Data's by group ("Off" last). */
function options() {
    const own = [['oil', 'Oil temp'], ['coolant', 'Coolant temp'], ['boost', 'Boost'], ['glat', 'Sideways g'], ['glong', 'Forward g'],
        ['torque', 'Torque'], ['power', 'Power'], ['rpm', 'rpm'], ['fuelnow', 'Fuel use now'], ['tripavg', 'Trip average'],
        ['range', 'Range'], ['outside', 'Outside temp'], ['time', 'Time']];
    return own.concat(V.LIST.map((x) => [x.key, x.group + ' · ' + x.name]), [['off', 'Nothing']]);
}

module.exports = { PRESETS, FIELDS, COMMON, field, generic, options, commonOptions, allOptions, temp, pressure, distance, economy, torque, power, clock, KM_PER_MI, PSI_PER_BAR };
