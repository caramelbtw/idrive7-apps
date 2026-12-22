'use strict';
/**
 * phone.js - phone access through the LightShow relay (relay/lightshow, a Cloudflare Worker).
 *
 * The head unit's firewall lets nothing connect in to an app, so the car never serves the phone itself
 * (as idv7lol's online store does it): the QR code opens the relay's page, https://<relay>/#<box>, on the
 * phone's own internet, and the car fetches what the phone sent from the relay, over mgu-store's uplink
 * (net.js). <box> is 26 random characters (130 bits), new each time phone access is turned on.
 *
 * While on, the car posts to /box/<box>/car: its slots and outputs (what the phone page shows) and the
 * results of what it did since; the answer is what the phone sent since (apply a code, put a built-in
 * back), done here through the same applyCode / removeCode as ENTER CODE.
 * - Every 3 s while the phone page is open (the relay says so), every 15 s while it isn't.
 * - Nothing else: the phone can't switch a lamp or the strobe.
 * - Off after 15 minutes with nothing from the phone; turning it off tells the relay at once.
 *
 * The relay's host name is NOT in the repository: it comes from relay_host.local.js next to this file,
 * which .gitignore keeps out of git (relay/lightshow/README.md):
 *     module.exports = 'lightshow-relay.<your-subdomain>.workers.dev';
 * Without that file phone access says the relay isn't set up (ENTER CODE still works).
 */
var crypto = require('crypto');
var net = require('./net');

var RELAY_HOST = (function () {
    try { var h = require('./relay_host.local'); return typeof h === 'string' && /^[a-z0-9.-]+$/i.test(h) ? h : ''; } catch (e) { return ''; }
})();
var FAST_MS = 3000, SLOW_MS = 15000;
var IDLE_MS = 15 * 60 * 1000;
var BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
var NO_INTERNET = 'No internet: needs mgu-uplink from the MGU Store, on your phone\'s hotspot';

/** 26 characters of a-z and 2-7 from 130 random bits. */
function newBox() {
    var b = crypto.randomBytes(17), out = '', bits = 0, v = 0;
    for (var i = 0; i < b.length && out.length < 26; i++) {
        v = ((v << 8) | b[i]) & 0xffff; bits += 8;
        while (bits >= 5 && out.length < 26) { bits -= 5; out += BASE32[(v >> bits) & 31]; }
    }
    return out;
}

/**
 * opts: { log, dataDir, state() -> {slots, outputs}, apply(code) -> {ok, ...}, remove(slot) -> {ok, ...},
 *         onChange(), host?, request?, fastMs?, slowMs? (tests) }
 */
function PhoneAccess(opts) {
    this.opts = opts;
    this.host = opts.host != null ? opts.host : RELAY_HOST;
    this.on = false;
    this.url = '';
    this.error = '';         // why it can't turn on, or why the car isn't reaching the relay
    this.online = false;     // the last post to the relay went through
    this.phoneOpen = false;  // the relay saw the phone page lately
    this.lastUse = 0;
    this._box = '';
    this._done = [];         // results not yet posted: [{ id, ok, slot, name, error }]
    this._busy = false;
    this._timer = null;
    this._request = opts.request || net.request;
    this._fast = opts.fastMs || FAST_MS;
    this._slow = opts.slowMs || SLOW_MS;
}

PhoneAccess.prototype.start = function () {
    var o = this.opts;
    if (this.on) return;
    this.error = '';
    if (!this.host) { this.error = 'Phone access needs the LightShow relay set up: see relay/lightshow in the repo'; o.onChange(); return; }
    if (!net.readLease(o.dataDir)) { this.error = NO_INTERNET; o.onChange(); return; }
    this._box = newBox();
    this._done = [];
    this.on = true;
    this.online = false;
    this.phoneOpen = false;
    this.url = 'https://' + this.host + '/#' + this._box;
    this.lastUse = Date.now();
    o.log.info('phone access on');
    this._tick();
    o.onChange();
};

PhoneAccess.prototype.stop = function () {
    var was = this.on, box = this._box, lease = net.readLease(this.opts.dataDir);
    clearTimeout(this._timer); this._timer = null;
    this.on = false;
    this.online = false;
    this.phoneOpen = false;
    this.url = '';
    this._box = '';
    // tell the relay, so the phone page shows the car as off now rather than after its timeout
    if (was && box && lease) this._request({ host: this.host, path: '/box/' + box + '/car', method: 'POST', body: { off: true }, lease: lease }, function () {});
    if (was) this.opts.onChange();
};

PhoneAccess.prototype._next = function (ms) {
    var self = this;
    clearTimeout(this._timer);
    if (this.on) this._timer = setTimeout(function () { self._tick(); }, ms);
};

PhoneAccess.prototype._tick = function () {
    var self = this, o = this.opts;
    if (!this.on || this._busy) return;
    if (Date.now() - this.lastUse > IDLE_MS) { o.log.info('phone access off: 15 min unused'); return this.stop(); }
    var lease = net.readLease(o.dataDir);
    if (!lease) { this._status(false, NO_INTERNET); return this._next(this._slow); }
    var st = o.state(), done = this._done, box = this._box;
    this._done = [];
    this._busy = true;
    this._request({ host: this.host, path: '/box/' + box + '/car', method: 'POST', lease: lease,
        body: { slots: st.slots, outputs: st.outputs, done: done } }, function (err, status, j) {
        self._busy = false;
        if (box !== self._box) return;                       // turned off (or on again) meanwhile
        if (err || status !== 200 || !j || !j.ok) {
            self._done = done.concat(self._done);              // post those results again next time
            self._status(false, 'Relay: ' + (err ? err.message : (j && j.error) || 'answer ' + status));
            return self._next(self._slow);
        }
        self.phoneOpen = !!j.phone;
        self._status(true, '');
        var inbox = Array.isArray(j.inbox) ? j.inbox.slice(0, 20) : [];
        inbox.forEach(function (m) {
            if (!m || typeof m.id !== 'string') return;
            var r = m.op === 'apply' ? o.apply(String(m.code || '')) : m.op === 'remove' ? o.remove(String(m.slot || '')) : { ok: false, error: 'unknown request' };
            self._done.push({ id: m.id.slice(0, 16), ok: !!r.ok, slot: r.slot || null, name: r.name || null, error: r.ok ? null : String(r.error || 'refused') });
            self.lastUse = Date.now();
        });
        // results go back at once; then fast while the phone page is open, slow while it isn't
        self._next(self._done.length ? 0 : self.phoneOpen ? self._fast : self._slow);
    });
};

PhoneAccess.prototype._status = function (online, error) {
    if (online !== this.online || error !== this.error) {
        if (error && error !== this.error) this.opts.log.warn('phone access: ' + error);
        this.online = online; this.error = error;
        this.opts.onChange();
    }
};

module.exports = { PhoneAccess: PhoneAccess, RELAY_HOST: RELAY_HOST, newBox: newBox };
