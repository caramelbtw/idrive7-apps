'use strict';
/**
 * phone.js - phone access: a small web server on the car's Wi-Fi that serves the pattern page (phone_page.js).
 * The Custom page turns it on and shows its address as a QR code, with a new random token after the #.
 *
 * - Listens only on the car's Wi-Fi address (172.16.222.97, the one wireless CarPlay / Android Auto join),
 *   never on the car's internal networks, on port 8471 (mgu-store's phone page uses 8470).
 * - Every /api request needs "Authorization: Bearer <token>"; 10 wrong tokens a minute from one address
 *   and it gets 429 for the rest of that minute.
 * - Three things only: read the slots, put a pattern code in a slot, put the built-in back. The phone
 *   can't switch any lamp or the strobe.
 * - Turns itself off after 15 minutes without a request.
 */
var http = require('http');
var os = require('os');
var crypto = require('crypto');

var PORT = 8471;
var WIFI_ADDR = '172.16.222.97';
var IDLE_MS = 15 * 60 * 1000;
var FAIL_MAX = 10, FAIL_WINDOW_MS = 60 * 1000;
var BODY_MAX = 2048;

/** The car's Wi-Fi address: 172.16.222.97 if the unit has it, else a Wi-Fi-named interface's IPv4; null if none. */
function wifiAddress() {
    if (process.env.LIGHTSHOW_PHONE_HOST) return process.env.LIGHTSHOW_PHONE_HOST;    // testing off the car
    var ifs = os.networkInterfaces(), named = null;
    Object.keys(ifs).forEach(function (name) {
        (ifs[name] || []).forEach(function (a) {
            if (a.family !== 'IPv4' && a.family !== 4) return;
            if (a.address === WIFI_ADDR) named = named === WIFI_ADDR ? named : WIFI_ADDR;
            else if (!named && !a.internal && /^(wlan|uap|wl|ap)\d/i.test(name)) named = a.address;
        });
    });
    return named;
}

/**
 * opts: { log, page() -> html, state() -> {slots}, apply(code) -> {ok, ...}, remove(slot) -> {ok, ...}, onChange() }
 */
function PhoneAccess(opts) {
    this.opts = opts;
    this.on = false;
    this.url = '';
    this.host = '';
    this.error = '';
    this.lastUse = 0;
    this._server = null;
    this._token = '';
    this._fails = {};
    this._idle = null;
}

PhoneAccess.prototype.start = function () {
    var self = this, o = this.opts;
    if (this.on) return;
    this.error = '';
    var host = wifiAddress();
    if (!host) { this.error = 'Car Wi-Fi not found: turn on the car\'s Wi-Fi hotspot'; o.onChange(); return; }
    this._token = crypto.randomBytes(12).toString('hex');
    this._fails = {};
    var server = http.createServer(function (req, res) { self._handle(req, res); });
    server.on('error', function (e) {
        o.log.warn('phone access: ' + (e && e.message || e));
        self.error = e && e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is in use' : 'Could not listen on ' + host + ' (' + (e && e.code || e) + ')';
        self.stop();
    });
    server.listen(PORT, host, function () {
        self.on = true;
        self.host = host;
        self.url = 'http://' + host + ':' + PORT + '/#' + self._token;
        self.lastUse = Date.now();
        o.log.info('phone access on at http://' + host + ':' + PORT + '/');
        o.onChange();
    });
    this._server = server;
    this._idle = setInterval(function () {
        if (self.on && Date.now() - self.lastUse > IDLE_MS) { o.log.info('phone access off: 15 min unused'); self.stop(); }
    }, 30000);
};

PhoneAccess.prototype.stop = function () {
    var was = this.on || this._server;
    if (this._server) { try { this._server.close(); } catch (e) { /* closed */ } this._server = null; }
    if (this._idle) { clearInterval(this._idle); this._idle = null; }
    this.on = false;
    this.url = '';
    this._token = '';
    if (was) this.opts.onChange();
};

PhoneAccess.prototype._authorized = function (req) {
    var ip = req.socket.remoteAddress || '?', now = Date.now(), f = this._fails[ip];
    if (f && now - f.since > FAIL_WINDOW_MS) f = this._fails[ip] = null;
    if (f && f.n >= FAIL_MAX) return 429;
    var m = /^Bearer ([0-9a-f]{1,64})$/.exec(req.headers.authorization || '');
    var ok = false;
    if (m && this._token) {
        var a = crypto.createHash('sha256').update(m[1]).digest(), b = crypto.createHash('sha256').update(this._token).digest();
        ok = crypto.timingSafeEqual(a, b);
    }
    if (ok) return 200;
    if (!f) f = this._fails[ip] = { since: now, n: 0 };
    f.n++;
    return 401;
};

PhoneAccess.prototype._handle = function (req, res) {
    var self = this, o = this.opts, url = (req.url || '/').split('?')[0];
    function send(code, type, body) {
        res.writeHead(code, {
            'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        });
        res.end(body);
    }
    function json(code, v) { send(code, 'application/json', JSON.stringify(v)); }

    if (req.method === 'GET' && (url === '/' || url === '/index.html')) return send(200, 'text/html; charset=utf-8', o.page());
    var api = /^\/api\/(state|apply|remove)$/.exec(url);
    if (!api) return json(404, { ok: false, error: 'not found' });
    var auth = this._authorized(req);
    if (auth !== 200) return json(auth, { ok: false, error: auth === 429 ? 'too many tries' : 'scan the QR code on the car' });
    this.lastUse = Date.now();
    if (api[1] === 'state') {
        if (req.method !== 'GET') return json(405, { ok: false, error: 'GET only' });
        return json(200, o.state());
    }
    if (req.method !== 'POST') return json(405, { ok: false, error: 'POST only' });
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return json(415, { ok: false, error: 'JSON only' });
    var chunks = [], size = 0, done = false;
    req.on('data', function (c) {
        size += c.length;
        if (size > BODY_MAX && !done) { done = true; json(413, { ok: false, error: 'too big' }); req.destroy(); }
        else chunks.push(c);
    });
    req.on('end', function () {
        if (done) return;
        var body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return json(400, { ok: false, error: 'bad JSON' }); }
        var r = api[1] === 'apply' ? o.apply(String(body && body.code || '')) : o.remove(String(body && body.slot || ''));
        json(r.ok ? 200 : 400, r);
    });
};

module.exports = { PhoneAccess: PhoneAccess, wifiAddress: wifiAddress, PORT: PORT, WIFI_ADDR: WIFI_ADDR };
