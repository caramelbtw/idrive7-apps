'use strict';
/**
 * link.js — diagnostic link for Blackout.
 *
 * Targets:
 *   0x40  BDC body (exterior + interior light outputs)
 *   0x56  FZD roof (sunroof motor control)
 *   0x60  KOMBI cluster (dashboard backlight)
 *
 * Services:
 *   0x10  DiagnosticSessionControl (01 default, 03 extended)
 *   0x22  ReadDataByIdentifier
 *   0x2F  InputOutputControlByIdentifier
 *   0x3E  TesterPresent
 */
var Diag = require('./kit/diag').Diag;
var replyTo = require('./kit/diag').replyTo;

var TARGETS = Object.freeze({
    0x40: 'BDC body',
    0x56: 'FZD roof',
    0x60: 'KOMBI cluster',
});

var READ_DIDS = Object.freeze({
    0x40: ['4500', 'E3B9'],
    0x56: ['0401', '0405', '040B'],
    0x60: ['D019', 'D01A'],
});

var IO_DIDS = Object.freeze({
    0x40: ['4501', 'E3B5'],
    0x56: ['0401'],
    0x60: ['D019'],
});

var LINKS = new WeakMap();
var byte = function (b) { return Number.isInteger(b) && b >= 0 && b <= 0xFF; };
var hx = function (n) { return Number.isInteger(n) ? n.toString(16).toUpperCase().padStart(2, '0') : String(n); };

function check(target, sid, data) {
    if (!Array.isArray(data) || !data.every(byte)) throw new Error('bad request bytes');
    if (!TARGETS[target]) throw new Error('unit ' + hx(target) + ' is not allowed');

    if (sid === 0x10) {
        if (data.length !== 1 || (data[0] !== 0x01 && data[0] !== 0x03))
            throw new Error('10 ' + data.map(hx).join(' ') + ' not allowed');
        return;
    }
    if (sid === 0x3E) {
        if (data.length !== 1 || data[0] !== 0x00)
            throw new Error('3E only allows 00');
        return;
    }
    if (sid === 0x22) {
        if (data.length < 2) throw new Error('22 needs at least 2 bytes');
        if (data[0] === 0xF1 && data[1] === 0x50) return;
        if (data[0] === 0xF1 && data[1] === 0x86) return;
        var did = hx(data[0]) + hx(data[1]);
        var allowed = READ_DIDS[target] || [];
        if (allowed.indexOf(did) < 0) throw new Error('22 ' + did + ' not allowed for ' + hx(target));
        return;
    }
    if (sid === 0x2F) {
        if (data.length < 3) throw new Error('2F needs DID + control param');
        var did3 = hx(data[0]) + hx(data[1]);
        var ioDids = IO_DIDS[target] || [];
        if (ioDids.indexOf(did3) < 0) throw new Error('2F ' + did3 + ' not allowed for ' + hx(target));
        var cp = data[2];
        if (cp !== 0x00 && cp !== 0x03) throw new Error('2F control param ' + hx(cp) + ' not allowed');
        return;
    }
    throw new Error('service ' + hx(sid) + ' is not allowed');
}

var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

function BlackoutLink(signals, log, opts) {
    var diag = new Diag(signals, log);
    diag.quiet = true;
    diag.busyMs = 200;
    diag.busyLog = false;
    LINKS.set(this, diag);
    this.log = log;
    this.gapMs = (opts && opts.gapMs) || 10;
    this.timeoutMs = (opts && opts.timeoutMs) || 4000;
    this.silentAfter = (opts && opts.silentAfter) || 3;
    this.misses = {};
    this.stats = { sent: 0, replies: 0, missed: 0, blocked: 0, io: 0 };
    this.chain = Promise.resolve();
    this.next = 0;
}

BlackoutLink.prototype.init = async function () { await LINKS.get(this).init(); return this; };
Object.defineProperty(BlackoutLink.prototype, 'available', { get: function () { return LINKS.get(this).available; } });
Object.defineProperty(BlackoutLink.prototype, 'ready', { get: function () { return !!LINKS.get(this).p; } });
Object.defineProperty(BlackoutLink.prototype, 'failed', { get: function () { return LINKS.get(this).error; } });
BlackoutLink.prototype.silent = function (target) { return (this.misses[target] || 0) >= this.silentAfter; };
BlackoutLink.prototype.wake = function (target) { if (target === undefined) this.misses = {}; else delete this.misses[target]; };

BlackoutLink.prototype.ask = function (target, sid, data, opts) {
    var d = Array.isArray(data) ? data.slice() : [];
    try { check(target, sid, d); } catch (e) {
        this.stats.blocked++;
        this.log.error('blocked: ' + e.message);
        return Promise.reject(e);
    }
    if (this.silent(target)) return Promise.resolve(null);
    var self = this;
    var run = async function () {
        var wait = Math.max(0, self.next - Date.now());
        if (wait) await sleep(wait);
        try {
            self.stats.sent++;
            if (sid === 0x2F) self.stats.io++;
            var timeout = opts && opts.timeoutMs ? opts.timeoutMs
                : sid === 0x2F ? 2000
                : sid === 0x3E ? 1500
                : self.timeoutMs;
            var uds = await LINKS.get(self).physical(
                target, sid, d, timeout, replyTo(sid, d), { retryBaseMs: 20, maxRetries: 6 }
            );
            if (!uds) { self.stats.missed++; self.misses[target] = (self.misses[target] || 0) + 1; return null; }
            self.misses[target] = 0;
            self.stats.replies++;
            if (uds[0] === 0x7F && uds[2] === 0x21) self.next = Math.max(self.next, Date.now() + 1000);
            return uds;
        } finally { self.next = Math.max(self.next, Date.now() + self.gapMs); }
    };
    return this.queue(run);
};

BlackoutLink.prototype.readDid = async function (ecu, did) {
    var d1 = parseInt(did.slice(0, 2), 16), d2 = parseInt(did.slice(2, 4), 16);
    var r = await this.ask(ecu, 0x22, [d1, d2]);
    if (!r || r[0] !== 0x62 || r[1] !== d1 || r[2] !== d2) return null;
    return Array.prototype.slice.call(r, 3);
};

BlackoutLink.prototype.ioControl = async function (ecu, did, element, on) {
    var d1 = parseInt(did.slice(0, 2), 16), d2 = parseInt(did.slice(2, 4), 16);
    var r = await this.ask(ecu, 0x2F, [d1, d2, 0x03, element, on ? 0x01 : 0x00]);
    return r && r[0] === 0x6F;
};

BlackoutLink.prototype.ioReturn = async function (ecu, did, element) {
    var d1 = parseInt(did.slice(0, 2), 16), d2 = parseInt(did.slice(2, 4), 16);
    var r = await this.ask(ecu, 0x2F, [d1, d2, 0x00, element, 0x00]);
    return r && r[0] === 0x6F;
};

BlackoutLink.prototype.identify = async function (ecu) {
    var r = await this.ask(ecu, 0x22, [0xF1, 0x50]);
    if (!r || r[0] !== 0x62 || r.length < 6) return '';
    return ((r[3] << 16) | (r[4] << 8) | r[5]).toString(16).toUpperCase().padStart(6, '0');
};

BlackoutLink.prototype.queue = function (run) {
    var p = this.chain.then(run, run);
    this.chain = p.catch(function () {});
    return p;
};

module.exports = { BlackoutLink: BlackoutLink, check: check, TARGETS: TARGETS, READ_DIDS: READ_DIDS, IO_DIDS: IO_DIDS };
