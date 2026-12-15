'use strict';
/**
 * data.js - everything the HUD shows, in one snapshot, metric inside (units.js makes the text).
 *
 *   const data = new Data(ctx, log);
 *   data.want(keys)  the values the HUD shows now (values.js keys): the engine unit's are read only then
 *   data.snap()  -> { now, demo, mode, rpm, speed, gear, stage, gLat, gLong, oil, coolant, torque, boost,
 *                     rangeKm, outside, lph, l100Now, l100Trip, get(key) }   (null / undefined = not known)
 *
 * Sources
 *   signals (kit/car.js): rpm, speed, gear, g, oil and coolant temperature, torque
 *   FES statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience: the drive mode
 *   FES statusSwitchDriveDynamicSport2.displayBoostPressure: boost (0.01 bar, 255 = no value)
 *   KombiIF statusRangeTankStatus.range: range (km; 4095 = no value)
 *   EnvironmentalInformation.ExteriorTemperature: outside temperature (else OBD 01 46)
 *   every other car signal Live Data knows (values.js), for the slots that show them
 *   read-only diagnostics to the engine unit (kit/readonly-diag.js, reading only):
 *     fuel rate: the engine unit's own (22 5656), else OBD 01 5E, else air flow (01 10) at 14.7:1, about once a second
 *     the engine-unit values the HUD shows now (values.js), one request at a time
 * Nothing here writes to the car.
 */
const Car = require('./kit/car');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { DidReader } = require('./kit/dids');
const V = require('./values');

const isNum = (v) => typeof v === 'number' && isFinite(v);

/** Drive mode from FES actualValueModeDrivingExperience: names or wire numbers -> 'sport' | 'comfort' | 'eco' | null. */
function driveModeOf(x) {
    if (typeof x === 'string' && /^\d+$/.test(x)) x = Number(x);
    if (typeof x === 'number') return x >= 1 && x <= 3 ? 'sport' : x >= 4 && x <= 6 ? 'comfort' : x >= 7 && x <= 9 ? 'eco' : x === 10 ? 'comfort' : null;
    if (typeof x !== 'string') return null;
    const s = x.toUpperCase();
    if (s.indexOf('SPORT') === 0) return 'sport';
    if (s.indexOf('ECO') === 0) return 'eco';
    if (s.indexOf('COMFORT') === 0 || s.indexOf('ADAPTIVE') === 0) return 'comfort';
    return null;
}

// litres of petrol per gram of air at 14.7:1, 745 g/L: L/h = (g/s) * 3600 / 14.7 / 745
const L_PER_G_AIR = 1 / 14.7 / 745;
const PIDS = {
    fuel: [
        { did: '5656', bytes: 2, factor: 0.00119209 * 3.6, min: 0, max: 150 },        // the engine unit's ml/s -> L/h
        { obd: '5E', bytes: 2, factor: 0.05, min: 0, max: 150 },                     // L/h
        { obd: '10', bytes: 2, factor: 0.01 * 3600 * L_PER_G_AIR, min: 0, max: 150 }, // air g/s -> L/h
    ],
    ambient: [{ obd: '46', bytes: 1, offset: -40, min: -40, max: 60 }],
};
const ENV = 'de.bmw.infrastructure.EnvironmentalInformation';

class Data {
    constructor(ctx, log) {
        this.ctx = ctx; this.log = log; this.S = ctx.settings;
        this.mode = null; this.boost = null; this.rangeKm = null; this.outside = null; this.tOutsideSig = 0; this.lph = null;
        this.tBoost = 0; this.tFuel = 0; this.keys = [];
        this.trip = { km: 0, l: 0, last: 0, stillSince: 0 };

        const sigFields = V.SignalStore.fields();
        const extra = {};
        const fes = 'de.bmw.infotainment.drivingexcitement.FES', kombi = 'de.bmw.infotainment.KombiIF';
        // the interfaces car.js watches get the other signals' fields on its watch (one proxy per interface)
        Object.keys(V.CAR_FIELDS).concat([fes, kombi]).forEach((i) => {
            (sigFields[i] || []).forEach((f) => { (extra[i] = extra[i] || {})[f] = (v) => this.sigs.feed(i, f, v); });
        });
        const both = (i, f, own) => { const s = (v) => this.sigs.feed(i, f, v); (extra[i] = extra[i] || {})[f] = (v) => { own(v); s(v); }; };
        both(fes, 'statusFESVehicleDynamicSwitchHMI', (v) => {
            const m = driveModeOf(v && v.actualValueModeDrivingExperience);
            if (m !== this.mode) { this.mode = m; log.info('drive mode ' + JSON.stringify(v && v.actualValueModeDrivingExperience) + ' -> ' + m); }
        });
        both(fes, 'statusSwitchDriveDynamicSport2', (v) => {
            const raw = v && v.displayBoostPressure;
            if (isNum(raw) && raw !== 255) { this.boost = raw * 0.01; this.tBoost = Date.now(); }
        });
        both(kombi, 'statusRangeTankStatus', (v) => {
            const r = v && v.range;
            if (isNum(r) && r >= 0 && r < 4095) this.rangeKm = r;
        });
        this.car = new Car(ctx, ['rpm', 'speed', 'accel', 'temps', 'gear', 'torque'], extra);
        this.sigs = new V.SignalStore(this.car);
        this.car.setRedline(this.S.get('redline') || 7000);
        this.S.onChange((k) => { if (k === 'redline') this.car.setRedline(this.S.get('redline') || 7000); });

        // the other interfaces: watched here
        Object.keys(sigFields).filter((i) => !extra[i]).forEach((i) => {
            const h = {};
            sigFields[i].forEach((f) => {
                h[f] = (v) => {
                    this.sigs.feed(i, f, v);
                    if (i === ENV && f === 'ExteriorTemperature') {
                        const raw = v && v.temperatureExterior;
                        if (isNum(raw) && raw !== 255) { this.outside = raw * 0.5 - 40; this.tOutsideSig = Date.now(); }
                    }
                };
            });
            ctx.signals.watch(i, '1', h, log, i === 'de.bmw.infotainment.vehicle.TPMS' ? { pollMs: 10000 } : undefined)
                .then((s) => log.info('signal ' + i.split('.').pop() + (s.error ? ' error: ' + s.error : ' subscribed')));
        });
        setInterval(() => { const d = this.car.data(); if (d.demo) this.sigs.demoTick(this.car.simData, Date.now()); }, 200);

        this.diag = null; this.rd = null; this.eng = null; this.diagState = 'off';
        this.ecu = (ctx.spec.config && ctx.spec.config.dme) || V.DME;
        setInterval(() => this._tripTick(), 1000);
        this._poll();
    }

    /** The values (keys) the HUD shows now. */
    want(keys) { this.keys = keys || []; }

    /** Diagnostics: only reads, one request at a time, while the car answers and the setting is on. */
    async _poll() {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        let lastAmbient = 0, lastFuel = 0, lastWake = 0;
        for (;;) {
            const d = this.car.data();
            if (!this.S.get('diag') || d.demo || !this.car.carPresent()) { this.diagState = this.S.get('diag') ? 'waiting for the car' : 'off'; await wait(2000); continue; }
            try {
                if (!this.diag) {
                    this.diagState = 'connecting';
                    this.diag = await new ReadOnlyDiag(this.ctx.signals, this.log).init();
                    this.rd = new DidReader(this.diag, { ecu: this.ecu });
                    this.eng = new V.EngineReader(this.diag, this.log);
                }
                const now = Date.now();
                if (now - lastWake > 30000) { lastWake = now; this.diag.wake(this.ecu); }      // the engine unit asleep a while ago
                let did = false;
                if (d.rpm > 0 && now - lastFuel >= 1000) {
                    lastFuel = now; did = true;
                    const lph = await this.rd.value('fuel', PIDS.fuel);
                    this.lph = lph; this.tFuel = Date.now();
                    this.diagState = lph === null ? 'no fuel reading' : 'reading';
                }
                if (d.rpm > 0 && Date.now() - this.tOutsideSig > 60000 && now - lastAmbient > 30000) {
                    lastAmbient = now; did = true;
                    const a = await this.rd.value('ambient', PIDS.ambient);
                    if (a !== null) this.outside = a;
                }
                const entries = this.keys.map((k) => V.BY_KEY[k]).filter((x) => x && x.kind === 'dme');
                if (entries.length && await this.eng.poll(entries)) { did = true; if (!(d.rpm > 0)) this.diagState = 'reading (engine off)'; }
                if (!did) { this.diagState = d.rpm > 0 ? this.diagState : 'nothing to read'; await wait(500); }
            } catch (e) {
                this.diagState = 'error: ' + (e && e.message || e);
                this.log.warn('diagnostics: ' + (e && e.message || e));
                await wait(10000);
            }
            await wait(50);
        }
    }

    /** Trip average: fuel and distance added up each second; a new trip after 10 minutes standing with the engine off. */
    _tripTick() {
        const s = this.snapRaw(), now = Date.now(), t = this.trip;
        const dt = t.last ? Math.min(5, (now - t.last) / 1000) : 0;
        t.last = now;
        if (!(s.rpm > 0) && !(s.speed > 1)) {
            if (!t.stillSince) t.stillSince = now;
            else if (now - t.stillSince > 600000 && (t.km || t.l)) { t.km = 0; t.l = 0; this.log.info('new trip'); }
            return;
        }
        t.stillSince = 0;
        if (isNum(s.speed)) t.km += s.speed * dt / 3600;
        if (isNum(s.lph)) t.l += s.lph * dt / 3600;
    }

    snapRaw() {
        const d = this.car.data(), now = Date.now();
        const s = {
            now, demo: !!d.demo, mode: this.mode, rpm: d.rpm, speed: d.speed, gear: d.gear, stage: d.stage,
            gLat: d.gLat, gLong: d.gLong, oil: d.oil, coolant: d.coolant, torque: d.torque,
            boost: now - this.tBoost < 3000 ? this.boost : null,
            rangeKm: this.rangeKm, outside: this.outside,
            lph: now - this.tFuel < 5000 ? this.lph : null,
        };
        if (s.demo) demoFill(s, now);
        return s;
    }

    snap() {
        const s = this.snapRaw();
        s.l100Now = isNum(s.lph) && s.speed > 5 ? s.lph / s.speed * 100 : null;
        const t = this.trip;
        s.l100Trip = s.demo ? 8.1 : (t.km > 0.5 ? t.l / t.km * 100 : null);
        /** a values.js value: { n, u } / { text } / { bad } / { none } / null */
        s.get = (key) => {
            const x = V.BY_KEY[key];
            if (!x) return null;
            if (x.kind === 'sig') return this.sigs.value(x.it);
            if (s.demo) return V.demoValue(x, s);
            return this.eng ? this.eng.value(x) : null;
        };
        return s;
    }
}

/** Demo: the kit's simulated drive plus believable values for what it doesn't simulate. */
function demoFill(s, now) {
    const rpm = s.rpm || 800, pull = Math.max(0, s.gLong || 0);
    s.boost = Math.min(1.5, Math.max(0, (rpm - 1500) / 4000) * Math.min(1, pull * 3 + 0.05));
    s.rangeKm = 662 - ((now / 60000) % 30);
    s.outside = 6;
    s.lph = 1.2 + rpm / 7000 * (pull > 0.05 ? 28 : 4);
    if (!isNum(s.torque)) s.torque = pull > 0.05 ? 380 + pull * 80 : 60;
}

module.exports = { Data, driveModeOf, PIDS };
