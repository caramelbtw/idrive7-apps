'use strict';
/**
 * Blackout — kill every light on the car and close the sunroof with one tap.
 *
 *   One button: forces every BDC output (exterior + interior) OFF,
 *   dims the dashboard (KOMBI), and closes the sunroof (FZD).
 *   On restore, lights go back to normal. Sunroof stays closed.
 *
 * Private property only. Never use on public roads.
 */
var mgu = require('./kit/mgu');
var G = require('./kit/gauges');
var withAlpha = require('./kit/canvas').withAlpha;
var BlackoutLink = require('./link').BlackoutLink;

var path = require('path');

var W = 1600, H = 520;
var TABS = [];
var SETUP = 1;
var GEAR = { x: 1536, y: 44, s: 40 };
var XR = GEAR.x - 16;
var X0 = 24, XW = 1552;
var BDC = 0x40, FZD = 0x56, KOMBI = 0x60;

var BDC_VARIANTS = {
    '0F19C0': { name: 'BDC',      ioDid: '4501', statusDid: '4500' },
    '0F2050': { name: 'BDC_G11',  ioDid: '4501', statusDid: '4500' },
    '0F2680': { name: 'BDC_G05',  ioDid: 'E3B5', statusDid: 'E3B9' },
};

var MAX_OUTPUTS = 0x40;
var KOMBI_BACKLIGHT_DID = 'D019';
var KOMBI_BACKLIGHT_ELEM = 0x01;
var SUNROOF_DID = '0401';
var ROOF_CLOSE = 0x02;

function hex2(n) { return n.toString(16).toUpperCase().padStart(2, '0'); }

function contrastOn(hex) {
    var c = hex.replace('#', '');
    if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
    var r = parseInt(c.substr(0, 2), 16) / 255;
    var g = parseInt(c.substr(2, 2), 16) / 255;
    var b = parseInt(c.substr(4, 2), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#000000' : '#FFFFFF';
}

var noop = function () {};

mgu.run({
    async start(ctx) {
        var ui = ctx.ui, settings = ctx.settings, log = ctx.log;
        var diagLink = new BlackoutLink(ctx.signals, log);
        var linkInited = false;

        async function ensureLink() {
            if (!linkInited) {
                linkInited = true;
                await diagLink.init();
                log.info('TASU init: ready=' + diagLink.ready + ' failed=' + diagLink.failed);
            }
            return diagLink.ready;
        }
        ensureLink();

        /* ---- state ---- */
        var page = 0, version = 0, loop = null;
        var phase = 'idle', lastRead = 0, diagLine = 'Connecting...', note = '';
        var bdcId = '', variant = null, ioDid = '4501', statusDid = '4500';
        var allOutputs = [], outputsRead = false;
        var guardTap = 0;
        var lastPage = 0;

        // blackout state
        var blacked = false;
        var controlledOff = {};
        var controlledOn = {};
        var kombiOff = false;
        var roofClosed = false;
        var bdcSession = false;
        var kombiSession = false;
        var tpTimer = null;
        var controlStart = 0;
        var engagePhase = '';       // 'bdc' | 'kombi' | 'roof' | 'done' | ''
        var engageCount = 0;
        var engageTotal = 0;

        // FZD
        var fzdId = '', fzdReady = false, fzdPhase = 'idle';

        // animation
        var pulseStart = 0;

        function changed() { version++; if (loop) loop.kick(); }

        /* ---- guards ---- */
        function guardsOff() { return settings.get('guards_off') === 'yes'; }

        /* ---- reading modules ---- */
        async function readBdc() {
            if (phase === 'reading') return;
            phase = 'reading'; diagLine = 'Reading body controller...'; changed();
            if (!(await ensureLink())) {
                phase = 'error'; lastRead = Date.now();
                diagLine = diagLink.failed ? 'Diagnostic link: ' + diagLink.failed : 'Diagnostic link not ready';
                changed(); return;
            }
            diagLink.wake(BDC);
            var id = await diagLink.identify(BDC).catch(function () { return ''; });
            if (!id) {
                phase = 'error'; lastRead = Date.now(); diagLine = 'Body controller not answering';
                changed(); return;
            }
            bdcId = id;
            variant = BDC_VARIANTS[id] || null;
            ioDid = variant ? variant.ioDid : '4501';
            statusDid = variant ? variant.statusDid : '4500';
            if (!outputsRead) {
                var st = await diagLink.readDid(BDC, statusDid).catch(function () { return null; });
                if (!st && !variant) {
                    st = await diagLink.readDid(BDC, 'E3B9').catch(function () { return null; });
                    if (st) { ioDid = 'E3B5'; statusDid = 'E3B9'; }
                }
                var n = st ? Math.min(MAX_OUTPUTS, st.length - 1) : 0x14;
                allOutputs = [];
                for (var e = 1; e <= n; e++) allOutputs.push(e);
                outputsRead = true;
                log.info('BDC ' + id + ' ' + (variant ? variant.name : 'unknown') + ': ' + n + ' outputs');
            }
            phase = 'ready'; lastRead = Date.now();
            diagLine = (variant ? variant.name : 'BDC ' + id) + ' - ready';
            changed();
        }

        async function readFzd() {
            if (fzdPhase === 'reading') return;
            fzdPhase = 'reading'; changed();
            if (!(await ensureLink())) { fzdPhase = 'error'; changed(); return; }
            diagLink.wake(FZD);
            var id = await diagLink.identify(FZD).catch(function () { return ''; });
            if (!id) { fzdPhase = 'error'; changed(); return; }
            fzdId = id;
            fzdReady = true; fzdPhase = 'ready'; changed();
        }

        function poll() {
            if (!ui.isVisible('MAIN')) return;
            if (phase === 'idle' || (phase === 'error' && Date.now() - lastRead > 8000)) readBdc();
            if (fzdPhase === 'idle' || (fzdPhase === 'error' && Date.now() - lastRead > 8000)) readFzd();
        }
        setInterval(poll, 4000);

        /* ---- blackout engage / disengage ---- */

        async function engage() {
            if (blacked || phase !== 'ready') return;
            note = ''; engagePhase = 'bdc'; engageCount = 0;
            changed();

            // open BDC extended session
            diagLink.wake(BDC);
            var s = await diagLink.ask(BDC, 0x10, [0x03]);
            if (!s || s[0] !== 0x50) { note = 'BDC refused the session'; engagePhase = ''; changed(); return; }
            bdcSession = true;
            controlStart = Date.now();
            tpTimer = setInterval(function () {
                if (bdcSession) diagLink.ask(BDC, 0x3E, [0x00]).catch(noop);
                if (kombiSession) diagLink.ask(KOMBI, 0x3E, [0x00]).catch(noop);
            }, 2000);

            // read which outputs are currently on
            var st = await diagLink.readDid(BDC, statusDid).catch(function () { return null; });
            var activeOutputs = [];
            if (st) {
                for (var a = 0; a < allOutputs.length; a++) {
                    var idx = allOutputs[a];
                    if (idx < st.length && st[idx] !== 0x00) activeOutputs.push(idx);
                }
            } else {
                activeOutputs = allOutputs.slice();
            }
            engageTotal = activeOutputs.length + 1 + (fzdReady ? 1 : 0);
            changed();

            // take control of each active output: claim it ON (proven to work),
            // then set it OFF while we hold control
            for (var i = 0; i < activeOutputs.length; i++) {
                var elem = activeOutputs[i];
                var claimed = await diagLink.ioControl(BDC, ioDid, elem, true).catch(function () { return false; });
                if (claimed) {
                    var off = await diagLink.ioControl(BDC, ioDid, elem, false).catch(function () { return false; });
                    if (off) {
                        controlledOff[elem] = true;
                    } else {
                        controlledOn[elem] = true;
                    }
                }
                engageCount++;
                changed();
            }

            // dim dashboard via KOMBI
            engagePhase = 'kombi'; changed();
            diagLink.wake(KOMBI);
            var ks = await diagLink.ask(KOMBI, 0x10, [0x03]).catch(function () { return null; });
            if (ks && ks[0] === 0x50) {
                kombiSession = true;
                var kr = await diagLink.ioControl(KOMBI, KOMBI_BACKLIGHT_DID, KOMBI_BACKLIGHT_ELEM, false)
                    .catch(function () { return false; });
                if (kr) kombiOff = true;
            }
            engageCount++;
            changed();

            // close sunroof via FZD
            if (fzdReady) {
                engagePhase = 'roof'; changed();
                diagLink.wake(FZD);
                var fs = await diagLink.ask(FZD, 0x10, [0x03]).catch(function () { return null; });
                if (fs && fs[0] === 0x50) {
                    var cr = await diagLink.ioControl(FZD, SUNROOF_DID, ROOF_CLOSE, true)
                        .catch(function () { return false; });
                    if (cr) {
                        roofClosed = true;
                        // give the motor time to close
                        await new Promise(function (r) { setTimeout(r, 5000); });
                        // hand control back — roof stays in its physical position (closed)
                        await diagLink.ioReturn(FZD, SUNROOF_DID, ROOF_CLOSE).catch(noop);
                    }
                    // close the FZD session — the roof stays physically closed
                    await diagLink.ask(FZD, 0x10, [0x01]).catch(noop);
                }
                engageCount++;
                changed();
            }

            blacked = true;
            engagePhase = 'done';
            pulseStart = Date.now();
            var ctOff = Object.keys(controlledOff).length;
            var ctOn = Object.keys(controlledOn).length;
            var ct = ctOff + ctOn;
            var parts = [ct + ' light' + (ct !== 1 ? 's' : '')];
            if (kombiOff) parts.push('dashboard');
            if (roofClosed) parts.push('sunroof closed');
            note = parts.join(' + ') + ' blacked out';
            log.info('blackout engaged: ' + ctOff + ' off + ' + ctOn + ' held, KOMBI ' + (kombiOff ? 'off' : 'skipped') + ', roof ' + (roofClosed ? 'closed' : 'skipped'));
            changed();
        }

        async function disengage(reason) {
            blacked = false;
            engagePhase = '';

            // restore BDC outputs (lights go back to normal)
            var els = Object.keys(controlledOff).concat(Object.keys(controlledOn)).map(Number);
            controlledOff = {};
            controlledOn = {};
            if (bdcSession) {
                for (var i = 0; i < els.length; i++) {
                    await diagLink.ioReturn(BDC, ioDid, els[i]).catch(noop);
                }
                await diagLink.ask(BDC, 0x10, [0x01]).catch(noop);
                bdcSession = false;
            }

            // restore KOMBI (dashboard goes back to normal)
            if (kombiSession) {
                if (kombiOff) {
                    await diagLink.ioReturn(KOMBI, KOMBI_BACKLIGHT_DID, KOMBI_BACKLIGHT_ELEM).catch(noop);
                    kombiOff = false;
                }
                await diagLink.ask(KOMBI, 0x10, [0x01]).catch(noop);
                kombiSession = false;
            }

            // sunroof: do NOT reopen — it stays closed
            roofClosed = false;

            if (tpTimer) { clearInterval(tpTimer); tpTimer = null; }
            note = reason || '';
            log.info('blackout disengaged' + (reason ? ': ' + reason : '') + ' (sunroof stays closed)');
            changed();
        }

        function stopAll() { disengage(); }

        /* ---- drawing ---- */
        var taps = [];
        function tap(x, y, w, h, act) { taps.push({ x: x, y: y, w: w, h: h, act: act }); }
        function accentOf(t) { return t.accent2 || t.accent; }
        function fit(cv, s, size, maxW, opt) {
            if (cv.textWidth(s, size, opt) <= maxW) return s;
            while (s.length > 1 && cv.textWidth(s + '...', size, opt) > maxW) s = s.slice(0, -1);
            return s + '...';
        }
        function button(cv, t, x, y, w, h, text, style, size, act) {
            var A = accentOf(t);
            var fill = style === 'primary' ? A : style === 'danger' ? t.crit : style === 'warn' ? t.warn
                : style === 'off' ? withAlpha(t.text, 0.04) : withAlpha(t.text, 0.09);
            var tc = style === 'ghost' ? t.text : style === 'off' ? withAlpha(t.dim, 0.6) : contrastOn(fill);
            cv.roundRect(x, y, w, h, 10, fill);
            cv.text(text, x + w / 2, y + h / 2 + size * 0.36, size, tc, { align: 'center', font: 'bold', spacing: 1 });
            if (act && style !== 'off') tap(x, y, w, h, act);
        }

        /* ---- Blackout page (the only page) ---- */
        function drawBlackout(cv, t) {
            var A = accentOf(t);
            var cx = 800, cy = 260;

            if (blacked) {
                // ---- ACTIVE: dark screen with pulsing red ring and RESTORE ----
                var elapsed = (Date.now() - pulseStart) / 1000;
                var pulse = 0.15 + 0.1 * Math.sin(elapsed * 2);
                var ringC = withAlpha(t.crit, pulse);

                cv.arc(cx, cy - 20, 130, 140, 0, 360, ringC);
                cv.arc(cx, cy - 20, 0, 128, 0, 360, t.bg);

                var ctOff = Object.keys(controlledOff).length;
                var ctOn = Object.keys(controlledOn).length;
                var ct = ctOff + ctOn;
                cv.text(String(ct), cx, cy - 4, 72, t.crit, { align: 'center', font: 'bold' });
                cv.text(ctOn > 0 ? 'LIGHTS HELD' : 'LIGHTS OFF', cx, cy + 40, 15, withAlpha(t.crit, 0.7), { align: 'center', spacing: 2 });

                // status line: what else is blacked out
                var extras = [];
                if (kombiOff) extras.push('DASHBOARD');
                if (roofClosed) extras.push('SUNROOF CLOSED');
                if (extras.length) {
                    cv.text('+ ' + extras.join(' + '), cx, cy + 62, 13, withAlpha(t.crit, 0.5), { align: 'center', spacing: 1.5 });
                }

                // RESTORE button
                button(cv, t, cx - 180, 420, 360, 70, 'RESTORE', 'danger', 32, function () { disengage(); });

            } else if (engagePhase && engagePhase !== 'done') {
                // ---- ENGAGING: progress ----
                var pct = engageTotal > 0 ? engageCount / engageTotal : 0;
                var barW = 500, barH = 12, barX = cx - barW / 2, barY = cy + 30;
                cv.roundRect(barX, barY, barW, barH, 6, withAlpha(t.text, 0.08));
                if (pct > 0) cv.roundRect(barX, barY, Math.round(barW * pct), barH, 6, A);
                var msg = engagePhase === 'bdc' ? 'Blacking out lights...'
                    : engagePhase === 'kombi' ? 'Dimming dashboard...'
                    : engagePhase === 'roof' ? 'Closing sunroof...'
                    : 'Engaging...';
                cv.text(msg, cx, cy, 24, t.text, { align: 'center' });
                cv.text(engageCount + ' / ' + engageTotal, cx, cy + 70, 17, t.dim, { align: 'center' });

            } else {
                // ---- IDLE: big blackout button ----
                var ready = phase === 'ready';
                var btnR = 120;
                var btnC = ready ? '#1a1a1a' : withAlpha(t.text, 0.04);
                var borderC = ready ? withAlpha(t.text, 0.15) : withAlpha(t.text, 0.06);

                cv.arc(cx, cy - 20, btnR + 10, btnR + 14, 0, 360, borderC);
                cv.arc(cx, cy - 20, 0, btnR, 0, 360, btnC);
                cv.strokeRoundRect(cx - btnR, cy - 20 - btnR, btnR * 2, btnR * 2, btnR, 2, borderC);

                cv.text('BLACKOUT', cx, cy - 16, 32, ready ? t.text : withAlpha(t.dim, 0.4),
                    { align: 'center', font: 'bold', spacing: 2 });

                // sub-labels
                var sub = 'LIGHTS + DASHBOARD + SUNROOF';
                cv.text(sub, cx, cy + 20, 11, ready ? withAlpha(t.dim, 0.6) : withAlpha(t.dim, 0.25),
                    { align: 'center', spacing: 1.5 });

                if (ready) {
                    tap(cx - btnR - 10, cy - 20 - btnR - 10, (btnR + 10) * 2, (btnR + 10) * 2, function () { engage(); });
                }

                // module status
                var stx;
                if (note) {
                    stx = { s: note, c: /refused|not|error/i.test(note) ? t.warn : t.dim };
                } else if (phase === 'error') {
                    stx = { s: diagLine, c: t.crit };
                } else if (phase === 'ready' && outputsRead) {
                    var parts = [allOutputs.length + ' outputs'];
                    if (fzdReady) parts.push('roof');
                    stx = { s: parts.join(' + ') + ' ready', c: withAlpha(t.dim, 0.5) };
                } else {
                    stx = { s: diagLine, c: t.dim };
                }
                cv.text(fit(cv, stx.s, 17, 600), cx, 440, 17, stx.c, { align: 'center' });

                if (guardsOff()) cv.text('GUARDS OFF', XR, 74, 15, t.crit, { align: 'right', font: 'bold', spacing: 1.5 });
                cv.text('PRIVATE PROPERTY ONLY', cx, 480, 12, withAlpha(t.dim, 0.3), { align: 'center', spacing: 1.5 });
            }
        }

        /* ---- Setup page ---- */
        function drawSetup(cv, t) {
            var A = accentOf(t);
            function row(k, v, y, c) {
                cv.text(k, X0, y, 19, t.dim);
                cv.text(fit(cv, v, 19, 440, { font: 'bold' }), X0 + 280, y, 19, c || t.text, { font: 'bold' });
            }

            cv.text('CONNECTION', X0, 74, 15, t.dim, { font: 'bold', spacing: 1.5 });
            var conn = phase === 'ready' ? ['Connected', '#2fd27a'] : phase === 'error' ? ['No link', t.crit] : ['Reading...', t.dim];
            row('BDC status', conn[0], 110, conn[1]);
            row('Body controller', variant ? variant.name + ' (' + bdcId + ')' : bdcId ? 'Unknown (' + bdcId + ')' : '-', 146);
            row('Outputs', outputsRead ? allOutputs.length + ' (' + ioDid + ')' : '-', 182);
            var fConn = fzdReady ? ['Connected', '#2fd27a'] : fzdPhase === 'error' ? ['Not found', t.crit] : ['Reading...', t.dim];
            row('FZD status', fConn[0], 218, fConn[1]);
            row('Roof module', fzdId || '-', 254);

            cv.text('SAFETY', X0, 302, 15, t.dim, { font: 'bold', spacing: 1.5 });
            if (note) cv.text(fit(cv, note, 16, 520), X0 + 732, 302, 16, t.warn, { align: 'right' });
            row('Guards', guardsOff() ? 'DISABLED' : 'Enabled', 338, guardsOff() ? t.crit : '#2fd27a');
            tap(X0 + 270, 316, 170, 32, function () {
                var now = Date.now();
                if (now - guardTap < 600) {
                    guardTap = 0;
                    settings.set('guards_off', guardsOff() ? 'no' : 'yes');
                    log.info('safety guards ' + (guardsOff() ? 'disabled' : 'enabled'));
                    note = ''; changed();
                } else guardTap = now;
            });

            var rx = 800;
            cv.text('DIAGNOSTICS', rx, 74, 15, t.dim, { font: 'bold', spacing: 1.5 });
            var st = diagLink.stats;
            var row2 = function (k, v, y, c) {
                cv.text(k, rx, y, 19, t.dim);
                cv.text(String(v), rx + 220, y, 19, c || t.text, { font: 'bold' });
            };
            row2('Requests sent', st.sent, 110);
            row2('Replies', st.replies, 146);
            row2('Missed', st.missed, 182, st.missed ? t.warn : null);
            row2('Blocked', st.blocked, 218, st.blocked ? t.crit : null);
            row2('I/O controls', st.io, 254);

            cv.text('STATE', rx, 302, 15, t.dim, { font: 'bold', spacing: 1.5 });
            row2('Blackout', blacked ? 'ACTIVE' : 'Off', 338, blacked ? t.crit : null);
            var ctOff2 = Object.keys(controlledOff).length;
            var ctOn2 = Object.keys(controlledOn).length;
            row2('Outputs controlled', ctOff2 + ctOn2 + (ctOn2 ? ' (' + ctOff2 + ' off, ' + ctOn2 + ' held)' : ''), 374, (ctOff2 + ctOn2) ? t.crit : null);
            row2('Dashboard', kombiOff ? 'Off' : 'Normal', 410, kombiOff ? t.crit : null);
            row2('Sunroof', roofClosed ? 'Closed' : '-', 446, roofClosed ? A : null);
        }

        /* ---- gear icon ---- */
        function drawGear(cv, t) {
            var A = accentOf(t), on = page === SETUP, g = GEAR, gcx = g.x + g.s / 2, gcy = g.y + g.s / 2, r = 13;
            cv.roundRect(g.x, g.y, g.s, g.s, 9, on ? withAlpha(A, 0.22) : withAlpha(t.text, 0.09));
            if (on) cv.strokeRoundRect(g.x, g.y, g.s, g.s, 9, 2, A);
            var c = on ? A : t.text;
            for (var k = 0; k < 8; k++) {
                var a = k * Math.PI / 4, dx = Math.cos(a), dy = Math.sin(a), px = -dy, py = dx;
                var ri = r * 0.62, ro = r, wi = r * 0.24, wo = r * 0.17;
                cv.quad([[gcx + dx * ri + px * wi, gcy + dy * ri + py * wi], [gcx + dx * ro + px * wo, gcy + dy * ro + py * wo],
                    [gcx + dx * ro - px * wo, gcy + dy * ro - py * wo], [gcx + dx * ri - px * wi, gcy + dy * ri - py * wi]], c);
            }
            cv.arc(gcx, gcy, r * 0.3, r * 0.74, 0, 360, c);
            tap(g.x - 8, g.y - 4, g.s + 16, g.s + 4, function () {
                if (page === SETUP) { page = lastPage; } else { lastPage = page; page = SETUP; }
                taps = []; note = ''; changed();
            });
        }

        /* ---- render ---- */
        var drawn = -1;
        async function render(force) {
            if (!force && drawn === version && !blacked) return;
            drawn = version;
            var t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg);
            taps = [];
            [drawBlackout, drawSetup][page](cv, t);
            var badges = [];
            if (blacked) badges.push({ text: 'BLACKOUT', color: 'crit' });
            drawGear(cv, t);
            G.frame(cv, t, TABS, page === SETUP ? -1 : page, badges);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---- input ---- */
        ctx.onTap(function (x, y) {
            for (var i = 0; i < taps.length; i++) {
                var b = taps[i];
                if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) { b.act(); return; }
            }
        });
        ctx.onTab(function (i) {
            if (i === page) return;
            page = i; note = ''; taps = []; changed();
        });
        ui.onClick('BTN_REFRESH', function () {
            stopAll();
            phase = 'idle'; fzdPhase = 'idle'; outputsRead = false; allOutputs = [];
            fzdReady = false; fzdId = '';
            linkInited = false; diagLink.wake();
            poll(); changed();
        });
        ui.onClick('BTN_STOP', stopAll);
        ctx.onLayout(changed);
        settings.onChange(function () { changed(); });

        loop = ctx.loop('MAIN', 4, function () { return render(false); });
        var redraw = function () { changed(); setTimeout(changed, 600); };
        ui.onVisible(function (name, on) {
            if (name === 'MAIN' && on) { redraw(); setTimeout(poll, 800); }
            if (name === 'MAIN' && !on) stopAll();
        });
        if (ui.onFocus) ui.onFocus(function (name, on) { if (name === 'MAIN' && on) redraw(); });
        render(true).catch(function (e) { log.warn('first render: ' + e); });
        setTimeout(poll, 500);
    },
});
