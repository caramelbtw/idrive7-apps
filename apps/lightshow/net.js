'use strict';
/**
 * net.js - HTTPS from the head unit to the phone relay, through mgu-store's mgu-uplink.
 *
 * An app on the unit has no internet of its own. mgu-uplink (robertnisipeanu/mgu-store,
 * native/mgu-uplink/README.md) gives it to the apps on its list, through a phone's hotspot, a
 * USB-tethered phone or an LTE stick; deploy/mgu-app-install.sh puts apps whose app.json says
 * "internet": true on that list (apps.d). While the uplink is online it writes the lease to the
 * app's data folder:
 *
 *   <data>/uplink.json   { interface, ip, prefix, router, dns: [..], leaseSeconds, updated, dnsSource? }
 *
 * - No file: no internet.
 * - The unit's own resolver doesn't reach the internet: names are looked up here, over UDP, at the
 *   lease's dns servers.
 * - Every socket is bound to the lease address ("from <lease address> lookup 110"), so it takes the
 *   uplink even where the car's networks overlap the phone's.
 * - The certificate is checked before anything is sent. The unit's clock can be off, so a certificate
 *   whose only fault is its dates is taken when its host name matches; what comes back is checked
 *   again by the caller (pattern codes carry a check).
 *
 * Node 8: builtins only.
 */
var fs = require('fs');
var path = require('path');
var dgram = require('dgram');
var http = require('http');
var tls = require('tls');
var crypto = require('crypto');

var LEASE_FILE = 'uplink.json';
var DNS_MS = 3000, REQUEST_MS = 15000, BODY_MAX = 64 * 1024;
var DATE_ERRORS = ['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID'];
var IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isIpv4(s) {
    var m = typeof s === 'string' && IPV4.exec(s);
    return !!m && m.slice(1).every(function (n) { return +n <= 255; });
}

/** The uplink's lease from the app's data folder: { ip, dns: [..], bind }, or null while there is no internet. */
function readLease(dataDir) {
    try {
        var l = JSON.parse(fs.readFileSync(path.join(dataDir, LEASE_FILE), 'utf8'));
        var dns = (Array.isArray(l.dns) ? l.dns : []).filter(isIpv4);
        if (!isIpv4(l.ip) || !dns.length) return null;
        return { ip: l.ip, dns: dns, bind: isIpv4(l.dnsSource) ? l.dnsSource : l.ip };
    } catch (e) { return null; }
}

/* ---- DNS: one A query, over UDP, bound to the lease ---- */
function dnsQuery(host, id) {
    var parts = [Buffer.from([id >> 8, id & 255, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0])];
    host.split('.').forEach(function (l) { var b = Buffer.from(l, 'ascii'); parts.push(Buffer.from([b.length]), b); });
    parts.push(Buffer.from([0, 0, 1, 0, 1]));
    return Buffer.concat(parts);
}
function skipName(b, o) {
    while (o < b.length) {
        var n = b[o];
        if (n === 0) return o + 1;
        if ((n & 0xc0) === 0xc0) return o + 2;
        o += n + 1;
    }
    throw new Error('bad DNS name');
}
/** The A records in a DNS answer to query id; [] if none. Throws on a malformed or failed answer. */
function dnsParse(b, id) {
    if (b.length < 12 || b.readUInt16BE(0) !== id) throw new Error('not our DNS answer');
    var rcode = b[3] & 15;
    if (rcode) throw new Error(rcode === 3 ? 'no such host' : 'DNS error ' + rcode);
    var qd = b.readUInt16BE(4), an = b.readUInt16BE(6), o = 12, out = [];
    for (var i = 0; i < qd; i++) o = skipName(b, o) + 4;
    for (var j = 0; j < an; j++) {
        o = skipName(b, o);
        var type = b.readUInt16BE(o), cls = b.readUInt16BE(o + 2), len = b.readUInt16BE(o + 8);
        o += 10;
        if (o + len > b.length) throw new Error('short DNS answer');
        if (type === 1 && cls === 1 && len === 4) out.push(b[o] + '.' + b[o + 1] + '.' + b[o + 2] + '.' + b[o + 3]);
        o += len;
    }
    return out;
}
/** host -> an IPv4 address, asking the lease's dns servers in turn. opts.dnsPort: tests only. */
function resolve4(host, lease, opts, cb) {
    if (isIpv4(host)) return cb(null, host);
    var servers = lease.dns.slice(), last = null;
    (function next() {
        var server = servers.shift();
        if (!server) return cb(last || new Error('no DNS server answered'));
        var id = crypto.randomBytes(2).readUInt16BE(0), sock = dgram.createSocket('udp4'), done = false;
        function end(err, ip) {
            if (done) return;
            done = true; clearTimeout(timer);
            try { sock.close(); } catch (e) { /* closed */ }
            if (ip) return cb(null, ip);
            last = err; next();
        }
        var timer = setTimeout(function () { end(new Error('DNS timed out')); }, DNS_MS);
        sock.on('error', end);
        sock.on('message', function (msg) {
            var ips;
            try { ips = dnsParse(msg, id); } catch (e) { return end(e); }
            if (ips.length) end(null, ips[0]); else end(new Error('no address for ' + host));
        });
        sock.bind({ address: lease.bind, port: 0 }, function () {
            sock.send(dnsQuery(host, id), opts.dnsPort || 53, server, function (e) { if (e) end(e); });
        });
    })();
}

/**
 * One HTTPS request to host over the uplink. opts: { host, path, method, body (object), lease, port?, ca?, dnsPort? }
 * (port, ca, dnsPort: tests only). cb(err, status, json).
 */
function request(opts, cb) {
    var lease = opts.lease, done = false, req = null;
    function end(err, status, body) {
        if (done) return;
        done = true; clearTimeout(timer);
        cb(err, status, body);
    }
    var timer = setTimeout(function () { end(new Error('no answer in ' + REQUEST_MS / 1000 + ' s')); if (req) req.abort(); }, REQUEST_MS);
    resolve4(opts.host, lease, opts, function (err, ip) {
        if (err) return end(err);
        if (done) return;
        var data = opts.body == null ? null : Buffer.from(JSON.stringify(opts.body), 'utf8');
        // TLS first, checked before anything is sent; then the request on that socket
        var sock = tls.connect({
            host: ip, servername: opts.host, port: opts.port || 443, localAddress: lease.ip, ca: opts.ca,
            rejectUnauthorized: false,      // checked here, so a wrong clock alone doesn't stop it
        });
        sock.on('error', function (e) { end(e); });
        sock.setTimeout(REQUEST_MS, function () { sock.destroy(); end(new Error('connection timed out')); });
        sock.on('secureConnect', function () {
            var why = sock.authorized ? null : sock.authorizationError;
            if (why && DATE_ERRORS.indexOf(String(why.code || why)) < 0) { sock.destroy(); return end(new Error('certificate: ' + (why.code || why))); }
            if (tls.checkServerIdentity(opts.host, sock.getPeerCertificate())) { sock.destroy(); return end(new Error('certificate is not for ' + opts.host)); }
            if (done) return sock.destroy();
            var headers = { Host: opts.host, Accept: 'application/json', 'User-Agent': 'LightShow', Connection: 'close' };
            if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
            // HTTP on the checked TLS socket; no agent, so Node uses that socket and looks nothing up itself
            req = http.request({
                host: opts.host, path: opts.path, method: opts.method || 'GET', headers: headers,
                createConnection: function () { return sock; },
            }, function (res) {
                var chunks = [], size = 0;
                res.on('data', function (c) {
                    size += c.length;
                    if (size > BODY_MAX) { req.abort(); return end(new Error('answer too big')); }
                    chunks.push(c);
                });
                res.on('end', function () {
                    var j = null;
                    try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return end(new Error('not JSON (' + res.statusCode + ')')); }
                    end(null, res.statusCode, j);
                });
                res.on('error', end);
            });
            req.on('error', function (e) { end(e); });
            req.end(data || undefined);
        });
    });
}

module.exports = { LEASE_FILE: LEASE_FILE, readLease: readLease, resolve4: resolve4, request: request, dnsQuery: dnsQuery, dnsParse: dnsParse, isIpv4: isIpv4 };
