'use strict';
/**
 * strobe.js - light show engine for the BDC (0x40).
 *
 * Patterns flash the car's own lamp functions with LEUCHTEN_FUNKTION (2E D542 00 <fn> <time in 10 ms>): the BDC
 * switches the lamp off by itself after the time, so every flash stays short whatever the transport does
 * (it takes one request at a time, ~200 ms each). Manual mode drives the digital outputs with
 * 2F <4501 | E3B5> 03 <element> <state> and hands them back with 2F <did> 00 <element> 00.
 *
 * A pattern can also flash those outputs (lamps 'o0B' etc., code.js): the output is switched on, held for the
 * flash time and handed back. Unlike a light function it does not go out by itself, so the strobe hands every
 * output back before it waits, holds for the brake pedal or stops; if the app itself dies, the BDC hands the
 * outputs back when the extended session times out (no TesterPresent for about 5 s).
 */

var Code = require('./code');

var BDC = 0x40;

var BDC_VARIANTS = {
    '0F19C0': { name: 'BDC',      ioDid: '4501', statusDid: '4500' },
    '0F2050': { name: 'BDC_G11',  ioDid: '4501', statusDid: '4500' },
    '0F2680': { name: 'BDC_G05',  ioDid: 'E3B5', statusDid: 'E3B9' },
};

// digital outputs in status order (AL_L AL_R TFL_L TFL_R SML_L SML_R FL_L FL_R ...); the rest are unnamed
var ELEM_NAMES = {
    0x01: 'Low L',      0x02: 'Low R',
    0x03: 'DRL L',      0x04: 'DRL R',
    0x05: 'Side Mkr L', 0x06: 'Side Mkr R',
    0x07: 'High L',     0x08: 'High R',
};
var EXTERIOR_MAX = 0x14;
var MAX_OUTPUTS = 0x40;

function isInterior(elem) { return elem > EXTERIOR_MAX; }
function elemLabel(elem) { return ELEM_NAMES[elem] || ('Output ' + elem.toString(16).toUpperCase().padStart(2, '0')); }

// the BDC's lamp functions (TAB_LAMPEN_FUNKTION, the same numbers on BDC, BDC_G11 and BDC_G05)
var FN = {
    parkL: 0x10, indL: 0x06, cornL: 0x09, high: 0x05, fog: 0x08,
    cornR: 0x0A, indR: 0x07, parkR: 0x11, brake: 0x0C, reverse: 0x0F, rearFog: 0x0E,
};
// display order: front, left to right, then the rear
var LAMPS = ['parkL', 'indL', 'cornL', 'high', 'fog', 'cornR', 'indR', 'parkR', 'brake', 'reverse', 'rearFog'];
var LAMP_LABEL = {
    parkL: 'PARK L', indL: 'TURN L', cornL: 'CORNER L', high: 'HIGH', fog: 'FOG',
    cornR: 'CORNER R', indR: 'TURN R', parkR: 'PARK R', brake: 'BRAKE', reverse: 'REVERSE', rearFog: 'REAR FOG',
};

// on/step in ms at 1x; null in seq is a dark step, an array lights its lamps together (see PAIR_LEAD_MS).
// on and step stay <= 250 so the slowest speed (2x) is <= 500 ms.
var PATTERNS = [
    { id: 'whiteout',    name: 'Whiteout',    description: 'Fog, brake, corners - twice', on: 100, step: 180,
        seq: ['fog', 'fog', 'brake', 'brake', ['cornL', 'cornR'], ['cornL', 'cornR']] },
    { id: 'pursuit',     name: 'Pursuit',     description: 'High beam x4, then the rear', on: 60,  step: 120,
        seq: ['high', 'high', 'high', 'high', 'brake', 'reverse', 'rearFog', null] },
    { id: 'crossfire',   name: 'Crossfire',   description: 'Corner lights left / right',  on: 100, step: 180, seq: ['cornL', 'cornR'] },
    { id: 'pingpong',    name: 'Ping-Pong',   description: 'Turn signals left / right',   on: 120, step: 200, seq: ['indL', 'indR'] },
    { id: 'thunder',     name: 'Thunder',     description: 'High beam, then fog lights',  on: 80,  step: 160, seq: ['high', 'fog'] },
    { id: 'afterburner', name: 'Afterburner', description: 'Brake, reverse, rear fog',    on: 100, step: 180, seq: ['brake', 'reverse', 'rearFog'] },
    { id: 'orbit',       name: 'Orbit',       description: 'Every lamp around the car',   on: 120, step: 160,
        seq: ['parkL', 'indL', 'cornL', 'high', 'fog', 'cornR', 'indR', 'parkR', 'reverse', 'brake', 'rearFog'] },
    { id: 'chaos',       name: 'Chaos',       description: 'A random lamp every step',    on: 90,  step: 160, seq: 'random' },
];

var SPEEDS = [
    { label: '2x', value: 0.5 },
    { label: '1.5x', value: 0.67 },
    { label: '1x', value: 1.0 },
    { label: '0.75x', value: 1.33 },
    { label: '0.5x', value: 2.0 },
];

var MAX_MS = 500, MIN_ON_MS = 40;

/* Your own patterns come as codes (code.js), typed on the Custom page: each takes the place of one
 * built-in pattern until it is removed. */
var BUILTIN = PATTERNS.slice();
/** A decoded code (code.js decode, ok) -> the pattern it plays. */
function patternOfCode(d) {
    var base = BUILTIN.filter(function (p) { return p.id === d.slot; })[0];
    var lamps = [].concat.apply([], d.seq.filter(Boolean)).filter(function (l, i, a) { return a.indexOf(l) === i; });
    return {
        id: base.id, name: ('My ' + base.name).length <= 14 ? 'My ' + base.name : base.name,
        description: d.seq.length + (d.seq.length === 1 ? ' step, ' : ' steps, ') + lamps.length + (lamps.length === 1 ? ' lamp' : ' lamps'),
        on: d.on, step: d.step, seq: d.seq, mine: true, code: d.code, base: base.name,
    };
}
/** Puts a pattern in its slot (by id), or the built-in one back with null; returns the slot's index. */
function setSlot(id, pattern) {
    var i = BUILTIN.map(function (p) { return p.id; }).indexOf(id);
    if (i >= 0) PATTERNS[i] = pattern || BUILTIN[i];
    return i;
}

/** A pattern's flash length and step length at speed k (a time multiplier), both capped at MAX_MS. */
function timing(p, k) {
    var step = Math.min(MAX_MS, Math.round(p.step * k));
    var on = Math.round(p.on * k / 10) * 10;
    on = Math.max(MIN_ON_MS, Math.min(on, MAX_MS, step - 20));
    return { on: on, step: step, ticks: Math.round(on / 10) };
}

/** The lamps a pattern uses: light functions in LAMPS order, then outputs by number. */
function lampsOf(p) {
    if (p.seq === 'random') return LAMPS.slice();
    var all = [].concat.apply([], p.seq.filter(Boolean));
    var outs = all.filter(function (l, i) { return Code.outputOf(l) && all.indexOf(l) === i; })
        .sort(function (a, b) { return Code.outputOf(a) - Code.outputOf(b); });
    return LAMPS.filter(function (l) { return all.indexOf(l) >= 0; }).concat(outs);
}
/** A lamp's name on screen: LAMP_LABEL for a light function; for an output, nameOf(number) or "OUT 0B". */
function lampLabel(l, nameOf) {
    var n = Code.outputOf(l);
    if (!n) return LAMP_LABEL[l] || String(l);
    return (nameOf && nameOf(n)) || 'OUT ' + l.slice(1);
}

/* A step that lights several lamps together: the car takes one command at a time (~200 ms each),
 * so each lamp sent before the last one is lit that much longer (the slowest answer), and they go out about together. */
var PAIR_LEAD_MS = 250;
/** [lamp, on ms] for each lamp of a step (one, several or none), the first ones lit longer. */
function flashesOf(step, on) {
    if (!step) return [];
    var lamps = Array.isArray(step) ? step : [step];
    return lamps.map(function (l, k) { return [l, Math.min(MAX_MS, on + (lamps.length - 1 - k) * PAIR_LEAD_MS)]; });
}

function stepAt(p, i, prev) {
    if (p.seq !== 'random') return p.seq[i % p.seq.length];
    var pick;
    do { pick = LAMPS[Math.floor(Math.random() * LAMPS.length)]; } while (pick === prev);
    return pick;
}

var noop = function () {};

/* The driver's brake pedal, from the DSC over SOME/IP (no diagnostic traffic): while it is pressed
 * the strobe holds, so the car's own brake lights show. */
var BRAKE_SIGNAL = { iface: 'de.bmw.chassis.VehicleStabilizationManagement', field: 'StabilizationManagement', member: 'statusBrakingDriver' };
/** statusBrakingDriver, as an enum name or wire number -> true (braking) / false / null (no value). */
function brakeOf(raw) {
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw === 1 || raw === 2 ? true : raw === 0 ? false : null;
    var s = String(raw == null ? '' : raw).toUpperCase();
    if (!s || /UNGUELTIG|INVALID|SIGNAL|NICHT_VERFUEGBAR/.test(s)) return null;
    if (/KEIN|NICHT|NO_?BRAK|NONE|INAKTIV|INACTIVE|NOT/.test(s)) return false;
    if (/BREMS|BRAK|AKTIV|ACTIVE/.test(s)) return true;
    return /^\d+$/.test(s) ? brakeOf(Number(s)) : null;
}

/** Plays a pattern until stop(), maxRunMs or the BDC refusing. onFlash(lamp, ms), onEnd(why | null). */
function Strober(link, log) {
    this.link = link;
    this.log = log;
    this.pattern = PATTERNS[0];
    this.speed = 1;
    this.running = false;
    this.maxRunMs = 0;
    this.onFlash = null;
    this.onEnd = null;
    this._gen = 0;
    this._loop = Promise.resolve();
    this._wake = null;
    this.hold = false;              // brake pedal pressed: no flashes, the car's brake lights show
    this.ioDid = '4501';            // the BDC variant's output control DID (E3B5 on BDC_G05)
    this._outsOn = {};              // outputs this run switched on and has not handed back yet
}

/** Hands back the outputs in nums (all still on if omitted); one retry each, the rest go when the session ends. */
Strober.prototype._returnOutputs = async function (nums) {
    var self = this, L = this.link;
    nums = nums || Object.keys(this._outsOn).map(Number);
    for (var i = 0; i < nums.length; i++) {
        var n = nums[i];
        if (!this._outsOn[n]) continue;
        var ok = await L.ioReturn(BDC, this.ioDid, n).catch(function () { return false; });
        if (!ok) ok = await L.ioReturn(BDC, this.ioDid, n).catch(function () { return false; });
        if (ok) delete this._outsOn[n];
        else self.log.warn('strobe: output ' + n.toString(16).toUpperCase() + ' not handed back yet');
    }
};

/** Hold (brake pressed) or resume; the loop reacts at once. */
Strober.prototype.setHold = function (on) {
    on = !!on;
    if (this.hold === on) return;
    this.hold = on;
    if (this._wake) this._wake();
};

Strober.prototype.start = function (pattern, speed) {
    this.pattern = pattern;
    this.speed = speed || 1;
    if (this.running) return;
    this.running = true;
    var gen = ++this._gen, self = this;
    // a run still giving its lamp back finishes first; the new one then opens its own session
    this._loop = this._loop.then(function () { return self._run(gen); });
};

Strober.prototype.stop = function () {
    if (!this.running) return;
    this.running = false;
    this._gen++;
    if (this._wake) this._wake();
};

Strober.prototype._sleep = function (ms) {
    var self = this;
    return new Promise(function (resolve) {
        var t = setTimeout(done, ms);
        function done() { clearTimeout(t); if (self._wake === done) self._wake = null; resolve(); }
        self._wake = done;
    });
};

Strober.prototype._run = async function (gen) {
    var self = this, L = this.link;
    var live = function () { return gen === self._gen; };
    var t0 = Date.now(), i = 0, last = null, misses = 0, why = null, opened = false, lastTp = 0, litNow = [];
    try {
        if (!live()) return;
        L.wake(BDC);
        var s = await L.ask(BDC, 0x10, [0x03]);
        if (!s || s[0] !== 0x50) { why = s ? 'BDC refused the session' : 'BDC did not answer'; return; }
        opened = true;
        while (live()) {
            if (this.maxRunMs && Date.now() - t0 >= this.maxRunMs) { why = 'max run time reached'; break; }
            if (this.hold) {
                // nothing is sent but TesterPresent (keeps the session through a long stop); the last
                // flash goes out by itself within its on time (<= 500 ms), so the brake function is
                // never written while the pedal is down
                if (Date.now() - lastTp >= 2000) { lastTp = Date.now(); await L.ask(BDC, 0x3E, [0x00]).catch(noop); }
                if (live() && this.hold) await this._sleep(250);
                continue;
            }
            var p = this.pattern, tm = timing(p, this.speed), at = Date.now();
            var step = stepAt(p, i++, last), fl = flashesOf(step, tm.on), failed = false, outs = [], offAt = 0;
            if (step) { last = step; litNow = []; }
            for (var k = 0; k < fl.length && live() && !this.hold; k++) {
                var lamp = fl[k][0], out = Code.outputOf(lamp), r;
                if (out) {
                    // an output: on now, handed back below once the step's last lamp has had its flash time
                    this._outsOn[out] = true;
                    var ok = await L.ioControl(BDC, this.ioDid, out, true).catch(function () { return null; });
                    r = ok ? true : ok === false ? 'output ' + lamp.slice(1) : null;
                    if (r === true) { outs.push(out); offAt = Date.now() + tm.on; }
                } else {
                    r = await L.lightFn(BDC, FN[lamp], Math.round(fl[k][1] / 10));
                    if (r === true) litNow.push(lamp);
                }
                if (r === true) {
                    misses = 0; lastTp = Date.now();
                    if (live() && this.onFlash) this.onFlash(lamp, out ? tm.on : fl[k][1]);
                } else if (r !== null || ++misses >= 3) {
                    why = r === null ? 'BDC stopped answering' : out ? 'BDC refused ' + r : 'BDC refused the light function (' + r + ')';
                    failed = true;
                    break;
                }
            }
            if (outs.length) {
                var hold = offAt - Date.now();
                if (hold > 0 && live() && !this.hold && !failed) await this._sleep(hold);
                await this._returnOutputs(outs);
            }
            if (failed) break;
            var left = tm.step - (Date.now() - at);
            if (left > 0 && live() && !this.hold) await this._sleep(left);
        }
    } catch (e) {
        why = String(e && e.message || e);
    } finally {
        // only the last step's lamps can still be lit: cut them, hand back any output, then the session goes
        for (var c = 0; c < litNow.length; c++) await L.lightFn(BDC, FN[litNow[c]], 0).catch(noop);
        await this._returnOutputs().catch(noop);
        if (opened) await L.ask(BDC, 0x10, [0x01]).catch(noop);
        var current = live();
        if (current) this.running = false;
        if (why) this.log.warn('strobe: ' + why);
        if (current && this.onEnd) this.onEnd(why);
    }
};

/** Manual control of the BDC's digital outputs, held in an extended session with 3E 00 every 2 s. */
function Outputs(link, log) {
    this.link = link;
    this.log = log;
    this.ioDid = '4501';
    this.on = {};
    this.session = false;
    this._tp = null;
}

Outputs.prototype.isOn = function (elem) { return !!this.on[elem]; };
Outputs.prototype.active = function () { return Object.keys(this.on).map(Number); };

Outputs.prototype._open = async function () {
    if (this.session) return true;
    this.link.wake(BDC);
    var s = await this.link.ask(BDC, 0x10, [0x03]);
    if (!s || s[0] !== 0x50) return false;
    this.session = true;
    var self = this;
    this._tp = setInterval(function () { self.link.ask(BDC, 0x3E, [0x00]).catch(noop); }, 2000);
    return true;
};

Outputs.prototype.set = async function (elem, on) {
    if (!(await this._open())) return 'BDC refused the session';
    if (on) this.on[elem] = true; else delete this.on[elem];
    var ok = await this.link.ioControl(BDC, this.ioDid, elem, on);
    if (!ok) { delete this.on[elem]; return 'output ' + elem.toString(16).toUpperCase() + ' refused'; }
    return true;
};

Outputs.prototype.restore = async function () {
    var els = this.active();
    this.on = {};
    if (this._tp) { clearInterval(this._tp); this._tp = null; }
    if (!this.session) return;
    this.session = false;
    for (var i = 0; i < els.length; i++) await this.link.ioReturn(BDC, this.ioDid, els[i]).catch(noop);
    await this.link.ask(BDC, 0x10, [0x01]).catch(noop);
};

module.exports = {
    BDC: BDC,
    BDC_VARIANTS: BDC_VARIANTS,
    ELEM_NAMES: ELEM_NAMES,
    EXTERIOR_MAX: EXTERIOR_MAX,
    MAX_OUTPUTS: MAX_OUTPUTS,
    FN: FN,
    LAMPS: LAMPS,
    LAMP_LABEL: LAMP_LABEL,
    PATTERNS: PATTERNS,
    SPEEDS: SPEEDS,
    MAX_MS: MAX_MS,
    isInterior: isInterior,
    elemLabel: elemLabel,
    timing: timing,
    lampsOf: lampsOf,
    lampLabel: lampLabel,
    stepAt: stepAt,
    Strober: Strober,
    BRAKE_SIGNAL: BRAKE_SIGNAL,
    flashesOf: flashesOf,
    brakeOf: brakeOf,
    BUILTIN: BUILTIN,
    patternOfCode: patternOfCode,
    setSlot: setSlot,
    Outputs: Outputs,
};
