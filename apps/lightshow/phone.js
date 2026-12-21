'use strict';
/**
 * phone.js - phone access: a small web server on the car's Wi-Fi that serves the pattern page (phone_page.js).
 * The Custom page turns it on and shows its address as a QR code, with a new random token after the #.
 *
 * - Listens only on Wi-Fi addresses, never on the car's internal networks, on port 8471 (mgu-store's phone
 *   page uses 8470): the car's own Wi-Fi (172.16.222.97, the one wireless CarPlay / Android Auto join) and,
 *   when the head unit has joined a phone's hotspot, its address on that hotspot. The QR code shows the
 *   hotspot address first, as the phone can't reach 172.16.222.97 from its own hotspot.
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
var UPLINK_STATUS = '/run/mgu-uplink/status.json';   // mgu-store's uplink: wifi.ip is the head unit's address on the phone's hotspot
var IDLE_MS = 15 * 60 * 1000;
var FAIL_MAX = 10, FAIL_WINDOW_MS = 60 * 1000;
var BODY_MAX = 2048;

/** The head unit's address on a phone's hotspot, from mgu-store's uplink status; '' if none or unreadable. */
function uplinkAddress(fs, file) {
    try {
        var st = JSON.parse(fs.readFileSync(file || UPLINK_STATUS, 'utf8')), ip = st && st.wifi && st.wifi.ip;
        return typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : '';
    } catch (e) { return ''; }
}

/**
 * The Wi-Fi addresses to listen on, the one for the QR code first: the head unit's address on a phone's
 * hotspot (mgu-store's uplink status, or any other Wi-Fi-named interface's IPv4), then 172.16.222.97.
 * Only addresses the unit really has; [] if none.
 */
function wifiAddresses(env) {
    env = env || {};
    if (process.env.LIGHTSHOW_PHONE_HOST) return [process.env.LIGHTSHOW_PHONE_HOST];    // testing off the car
    var ifs = env.ifs || os.networkInterfaces(), local = {}, wifi = [];
    Object.keys(ifs).forEach(function (name) {
        (ifs[name] || []).forEach(function (a) {
            if (a.family !== 'IPv4' && a.family !== 4) return;
            local[a.address] = true;
            if (a.address !== WIFI_ADDR && !a.internal && /^(wlan|uap|wl|ap)\d/i.test(name)) wifi.push(a.address);
        });
    });
    var up = uplinkAddress(env.fs || require('fs'), env.statusFile), out = [];
    if (up && local[up] && up !== WIFI_ADDR) out.push(up);
    wifi.forEach(function (a) { if (out.indexOf(a) < 0) out.push(a); });
    if (local[WIFI_ADDR]) out.push(WIFI_ADDR);
    return out;
}
function wifiAddress() { return wifiAddresses()[0] || null; }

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
    this._servers = [];
    this.hosts = [];
    this._token = '';
    this._fails = {};
    this._idle = null;
}

PhoneAccess.prototype.start = function () {
    var self = this, o = this.opts;
    if (this.on || this._servers.length) return;
    this.error = '';
    var hosts = wifiAddresses();
    if (!hosts.length) { this.error = 'No Wi-Fi found: turn on the car\'s Wi-Fi, or join your phone\'s hotspot'; o.onChange(); return; }
    this._token = crypto.randomBytes(12).toString('hex');
    this._fails = {};
    var pending = hosts.length, up = [], errs = [], token = this._token;
    function settled() {
        if (--pending > 0) return;
        if (self._token !== token) return;        // turned off (or on again) while starting: stop() closed these
        if (!up.length) {
            var e = errs[0] || {};
            self.error = e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is in use' : 'Could not listen on ' + hosts.join(', ') + ' (' + (e.code || e.message || e) + ')';
            self.stop(); o.onChange(); return;
        }
        up.sort(function (a, b) { return hosts.indexOf(a) - hosts.indexOf(b); });
        self.on = true;
        self.hosts = up;
        self.host = up[0];
        self.url = 'http://' + up[0] + ':' + PORT + '/#' + self._token;
        self.lastUse = Date.now();
        o.log.info('phone access on at ' + up.map(function (h) { return 'http://' + h + ':' + PORT + '/'; }).join(' and '));
        o.onChange();
    }
    hosts.forEach(function (host) {
        var server = http.createServer(function (req, res) { self._handle(req, res); }), done = false;
        server.on('error', function (e) {
            o.log.warn('phone access on ' + host + ': ' + (e && e.message || e));
            if (done) return;
            done = true; errs.push(e);
            self._servers = self._servers.filter(function (s) { return s !== server; });
            settled();
        });
        server.listen(PORT, host, function () {
            done = true;
            if (self._token !== token) { try { server.close(); } catch (e) { /* closed */ } return; }    // turned off meanwhile
            up.push(host); settled();
        });
        self._servers.push(server);
    });
    this._idle = setInterval(function () {
        if (self.on && Date.now() - self.lastUse > IDLE_MS) { o.log.info('phone access off: 15 min unused'); self.stop(); }
    }, 30000);
};

PhoneAccess.prototype.stop = function () {
    var was = this.on || this._servers.length;
    this._servers.forEach(function (s) { try { s.close(); } catch (e) { /* closed */ } });
    this._servers = [];
    this.hosts = [];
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

module.exports = { PhoneAccess: PhoneAccess, wifiAddress: wifiAddress, wifiAddresses: wifiAddresses, uplinkAddress: uplinkAddress, PORT: PORT, WIFI_ADDR: WIFI_ADDR };
