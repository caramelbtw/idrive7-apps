'use strict';
/**
 * link.js - the head unit's diagnostic link (kit/diag.js) narrowed to TWO requests on the head unit's own service
 * history:
 *
 *   to 0x63 (the head unit)   31 01 A0 81 <record>   RoutineControl, start routine A081: add one record
 *                             31 01 A0 80            start routine A080: ERASE the whole list (dealer entries too)
 *
 * Nothing else can leave the head unit: the Diag underneath is private to this module (a WeakMap the app can't
 * reach), and every request passes check() before it is queued. Any other routine, A080 with data, reset (11),
 * write (2E) and every other service are refused.
 *
 * The record (record()) is checked byte by byte too, so only a well-formed one goes out:
 *
 *   0      day (1-31)                 9      workshop: 0 = independent (the only one this app writes)
 *   1      month (1-12)               10-16  workshop ID, 7 ASCII characters (space padded)
 *   2-3    year, big-endian           17     status: 1 = on time
 *   4      correction counter (0)     18     number of items (1-12)
 *   5-8    mileage in km, big-endian  19+8i  item: code, status (1 = on time), 6 bytes 0 (distance / time left)
 *
 * The routine numbers and the layout come from BMW HU Service History Manager (SHM.exe), the tool that adds records
 * on an MGU: it erases with 31 01 A0 80, then sends each record as 31 01 A0 81 + record, then resets the head unit
 * (11 01). The field meanings match BMW's own NBT EVO description (STEUERN_SERVICEHISTORY_ADD).
 */
const { Diag } = require('./kit/diag');

const HU = 0x63;
const ADD = Object.freeze([0x01, 0xA0, 0x81]);           // start routine A081: add one record
const ERASE = Object.freeze([0x01, 0xA0, 0x80]);         // start routine A080: erase the whole list
const HEAD = 19, ITEM = 8, MAX_ITEMS = 12, ID_LEN = 7;
/** The service items this app offers: BMW's code -> name (SHM's list; dealer-only items left out). */
const ITEMS = Object.freeze([
    [1, 'Engine oil'], [2, 'Front brakes'], [6, 'Rear brakes'], [3, 'Brake fluid'],
    [4, 'Micro-filter'], [5, 'Recirculating air filter'], [11, 'Air filter element'], [10, 'Spark plugs'],
    [12, 'Fuel filter'], [100, 'Vehicle check'], [32, 'Statutory vehicle inspection'], [33, 'Statutory emissions test'],
].map(([code, name]) => Object.freeze({ code, name })));
const CODES = Object.freeze(ITEMS.map((i) => i.code));
const MAX_KM = 0xFFFFFF;                                 // the cluster's odometer range (16777215 = no value)
const LINKS = new WeakMap();

const byte = (b) => Number.isInteger(b) && b >= 0 && b <= 0xFF;
const hx = (n) => (Number.isInteger(n) ? n.toString(16).toUpperCase().padStart(2, '0') : String(n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The record bytes for one service: date = { day, month, year }, km (whole km), codes = item codes (ITEMS), id = the
 * workshop ID (up to 7 printable ASCII characters). Throws on anything out of range.
 */
function record(date, km, codes, id) {
    const { day, month, year } = date || {};
    if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('bad day');
    if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error('bad month');
    if (!Number.isInteger(year) || year < 2000 || year > 2099) throw new Error('bad year');
    if (!Number.isInteger(km) || km < 1 || km >= MAX_KM) throw new Error('bad mileage');
    const list = Array.isArray(codes) ? codes : [];
    if (!list.length || list.length > MAX_ITEMS) throw new Error('pick 1 to ' + MAX_ITEMS + ' services');
    if (list.some((c) => CODES.indexOf(c) < 0) || new Set(list).size !== list.length) throw new Error('bad service list');
    const name = String(id || '');
    if (!/^[\x20-\x7E]{1,7}$/.test(name)) throw new Error('bad workshop ID');
    const out = [day, month, (year >> 8) & 0xFF, year & 0xFF, 0, (km >>> 24) & 0xFF, (km >> 16) & 0xFF, (km >> 8) & 0xFF, km & 0xFF, 0];
    for (let i = 0; i < ID_LEN; i++) out.push(i < name.length ? name.charCodeAt(i) : 0x20);
    out.push(1, list.length);
    list.forEach((c) => out.push(c, 1, 0, 0, 0, 0, 0, 0));
    return out;
}

/** Throws unless (target, sid, data) is 31 01 A0 80 alone or 31 01 A0 81 + a well-formed record to the head unit. */
function check(target, sid, data) {
    if (!Array.isArray(data) || !data.every(byte)) throw new Error('add-only: bad request bytes');
    if (target !== HU) throw new Error('add-only: unit ' + hx(target) + ' is not allowed (only the head unit, 63)');
    if (sid !== 0x31) throw new Error('add-only: service ' + hx(sid) + ' is not allowed (only 31 01 A0 81 / A0 80)');
    if (data.length === ERASE.length && ERASE.every((b, i) => data[i] === b)) return;          // erase: no data
    if (data[0] !== 0x01 || data[1] !== 0xA0 || data[2] !== 0x81) {
        throw new Error('add-only: routine ' + data.slice(0, 3).map(hx).join(' ') + ' is not allowed (only 01 A0 81, or 01 A0 80 alone)');
    }
    const r = data.slice(3), n = r[18];
    if (r.length < HEAD + ITEM || r.length !== HEAD + ITEM * n) throw new Error('add-only: bad record length');
    const year = (r[2] << 8) | r[3], km = ((r[5] << 24) | (r[6] << 16) | (r[7] << 8) | r[8]) >>> 0;
    if (r[0] < 1 || r[0] > 31 || r[1] < 1 || r[1] > 12 || year < 2000 || year > 2099) throw new Error('add-only: bad date');
    if (r[4] !== 0) throw new Error('add-only: corrections are not allowed');
    if (km < 1 || km >= MAX_KM) throw new Error('add-only: bad mileage');
    if (r[9] !== 0) throw new Error('add-only: only independent workshop records');
    if (!r.slice(10, 17).every((b) => b >= 0x20 && b <= 0x7E)) throw new Error('add-only: bad workshop ID');
    if (r[17] !== 1) throw new Error('add-only: bad status');
    if (n < 1 || n > MAX_ITEMS) throw new Error('add-only: bad item count');
    const seen = new Set();
    for (let i = 0; i < n; i++) {
        const it = r.slice(HEAD + i * ITEM, HEAD + (i + 1) * ITEM);
        if (CODES.indexOf(it[0]) < 0 || seen.has(it[0])) throw new Error('add-only: bad service item ' + hx(it[0]));
        seen.add(it[0]);
        if (it[1] !== 1 || it.slice(2).some((b) => b !== 0)) throw new Error('add-only: bad service item fields');
    }
}

/** The head unit's answer to routine A0 <rid>: positive 71 01 A0 <rid> [status], or a refusal of service 31. */
const accepts = (rid) => (u) => (u[0] === 0x71 && u[1] === 0x01 && u[2] === 0xA0 && u[3] === rid) || (u[0] === 0x7F && u[1] === 0x31);
// the job's result codes (STAT_SH_..._WERT), when the head unit gives one after the echo
const RESULT = { 0x01: 'OK', 0x02: 'out of memory', 0x03: 'data inconsistent', 0x04: 'no write permission', 0x05: 'unknown error' };
const NRC = { 0x10: 'rejected', 0x11: 'not supported', 0x12: 'not supported', 0x13: 'wrong length', 0x21: 'busy',
    0x22: 'conditions not correct', 0x24: 'request out of sequence', 0x31: 'routine not available', 0x33: 'security access denied',
    0x72: 'write failed', 0x7E: 'not in this session', 0x7F: 'not in this session' };

/**
 * What an answer means: { ok, text }. erase: the answer to A080.
 * The result table (01 OK .. 05) is the NBT EVO's; the MGU answers 00 after a write that works (confirmed on a car:
 * the list in iDrive changes). So 00 and 01 both mean done, unless a byte after a 00 is one of the error codes.
 */
function verdict(u, erase) {
    if (!u) return { ok: false, text: 'The head unit did not answer' };
    if (u[0] === 0x7F) return { ok: false, text: 'The head unit refused (' + (NRC[u[2]] || 'NRC ' + hx(u[2])) + ')' };
    let st = u[4];
    if (st === 0x00 && u[5] !== undefined && RESULT[u[5]]) st = u[5];
    if (st === undefined || st === 0x00 || st === 0x01) return { ok: true, text: erase ? 'The car\'s service history was erased' : 'Added to the service history' };
    return { ok: false, text: 'The head unit did not ' + (erase ? 'erase it' : 'add it') + ' (' + (RESULT[st] || 'result ' + hx(st)) + ')' };
}

class HistoryLink {
    constructor(signals, log, opts) {
        const diag = new Diag(signals, log);
        diag.busyMs = 300;
        LINKS.set(this, diag);
        this.log = log;
        this.timeoutMs = (opts && opts.timeoutMs) || 6000;
        this.stats = { sent: 0, blocked: 0 };
        this.chain = Promise.resolve();
    }

    async init() { await LINKS.get(this).init(); return this; }
    get available() { return LINKS.get(this).available; }
    get ready() { return !!LINKS.get(this).p; }
    get failed() { return LINKS.get(this).error; }

    /** Add one record (record()) to the head unit's service history: { ok, text, reply }. One at a time. */
    add(rec) { return this.routine(ADD.concat(Array.isArray(rec) ? rec : []), false); }
    /** Erase the head unit's whole service history (routine A080): { ok, text, reply }. */
    erase() { return this.routine(ERASE.slice(), true); }

    routine(data, erase) {
        try { check(HU, 0x31, data); } catch (e) {
            this.stats.blocked++;
            this.log.error('blocked a diagnostic request: ' + e.message);
            return Promise.reject(e);
        }
        const run = async () => {
            this.stats.sent++;
            this.log.info('service history: ' + (erase ? 'ERASE ' : 'add ') + data.map(hx).join(' '));
            let reply = null;
            try { reply = await LINKS.get(this).physical(HU, 0x31, data, this.timeoutMs, accepts(data[2])); } catch (e) {
                return { ok: false, text: 'The diagnostic link refused it (' + e.message + ')', reply: null };
            }
            this.log.info('service history: reply ' + (reply ? reply.map(hx).join(' ') : 'none'));
            await sleep(100);
            return Object.assign(verdict(reply, erase), { reply });
        };
        const p = this.chain.then(run, run);
        this.chain = p.catch(() => {});
        return p;
    }
}

module.exports = { HistoryLink, record, check, verdict, ITEMS, CODES, HU, MAX_ITEMS, ERASE };
