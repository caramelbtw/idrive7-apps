'use strict';
/**
 * LightShow - BMW exterior light show for the MGU head unit.
 *
 *   Strobe   patterns flashed with the BDC's own timed lamp functions
 *   Manual   switch single BDC outputs on and off
 *   Custom   your own patterns, sent from a phone (QR code, phone.js) as pattern codes (code.js)
 *   Setup    (gear, top right) connection, theme, output names
 */
var mgu = require('./kit/mgu');
var G = require('./kit/gauges');
var withAlpha = require('./kit/canvas').withAlpha;
var S = require('./strobe');
var Sheet = require('./kit/sheet');
var CoderLink = require('./link').CoderLink;
var PatternCode = require('./code');
var QR = require('./qr');
var PhoneAccess = require('./phone').PhoneAccess;
var PHONE_PORT = require('./phone').PORT;
var Phone = require('./phone');
var phonePage = require('./phone_page').page;

var fs = require('fs');
var path = require('path');

var W = 1600, H = 520;
var TABS = ['Strobe', 'Manual', 'Custom'];
var SETUP = 3;
// the settings gear, top right of the page (the HMI font has no gear glyph: drawn)
var GEAR = { x: 1536, y: 44, s: 40 };
// right-aligned page text ends left of the gear
var XR = GEAR.x - 16;
var THEME_IDS = ['m_red', 'm_tricolour', 'ice', 'amber'];
var THEME_NAMES = { m_red: 'M Red', m_tricolour: 'M Tricolour', ice: 'Ice White', amber: 'Night Amber' };
// the head unit's transport answers about one request every 200 ms: no step is faster than that on the car
var TRANSPORT_MS = 200;

var X0 = 24, XW = 1552;

function contrastOn(hex) {
    var c = hex.replace('#', '');
    if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
    var r = parseInt(c.substr(0, 2), 16) / 255;
    var g = parseInt(c.substr(2, 2), 16) / 255;
    var b = parseInt(c.substr(4, 2), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#000000' : '#FFFFFF';
}

function hex2(n) { return n.toString(16).toUpperCase().padStart(2, '0'); }

mgu.run({
    async start(ctx) {
        var ui = ctx.ui, settings = ctx.settings, log = ctx.log;
        var diagLink = new CoderLink(ctx.signals, log);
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
        var fnOk = null;                 // 22 D542 answered: the light functions are there
        var allOutputs = [], outputsRead = false;
        var selected = 0, speed = 1.0;
        var previewing = false, previewTimer = null;
        var lit = {};                    // lamp -> lit until (ms)
        var manualPage = 0, namesPage = 0, lastPage = 0;
        var guardTap = 0;              // first tap of a double tap on the guards value
        var kb = null;                 // code keyboard on Custom: { text, error }

        var strober = new S.Strober(diagLink, log);
        var outputs = new S.Outputs(diagLink, log);

        /* ---- your patterns: a pattern code per slot (dataDir survives app updates) ---- */
        var CODES_FILE = path.join(ctx.dataDir, 'pattern_codes.json');
        var codes = readJson(CODES_FILE, {});
        if (!codes || typeof codes !== 'object' || Array.isArray(codes)) codes = {};
        Object.keys(codes).forEach(function (id) {
            var d = PatternCode.decode(codes[id]);
            if (d.ok && d.slot === id) S.setSlot(id, S.patternOfCode(d));
            else { log.warn('pattern code for ' + id + ' dropped: ' + (d.error || 'wrong slot')); delete codes[id]; }
        });
        // a slot changed: the strobe plays the new one at its next step
        function slotChanged(i) { if (strober.running && i === selected) strober.pattern = S.PATTERNS[i]; changed(); }
        function applyCode(text) {
            var d = PatternCode.decode(text);
            if (!d.ok) return { ok: false, error: d.short ? 'That code is too short' : 'Check the code: ' + d.error };
            var missing = missingOutputs(d.seq);
            if (missing.length) return { ok: false, error: 'This car has no output ' + missing.join(', ') };
            var p = S.patternOfCode(d), i = S.setSlot(d.slot, p);
            codes[d.slot] = d.code;
            writeJson(CODES_FILE, codes);
            log.info('pattern code ' + d.code + ' in ' + d.slot);
            note = p.name + ' is on the Strobe page';
            slotChanged(i);
            return { ok: true, slot: d.slot, name: p.name };
        }
        function removeCode(id) {
            if (S.BUILTIN.map(function (p) { return p.id; }).indexOf(id) < 0) return { ok: false, error: 'no such slot' };
            delete codes[id];
            writeJson(CODES_FILE, codes);
            var i = S.setSlot(id, null);
            note = S.BUILTIN[i].name + ' is the built-in again';
            slotChanged(i);
            return { ok: true, slot: id, name: S.BUILTIN[i].name };
        }
        var pageHtml = null;
        var phone = new PhoneAccess({
            log: log,
            page: function () {
                if (!pageHtml) pageHtml = phonePage(fs.readFileSync(path.join(__dirname, 'code.js'), 'utf8'), S.BUILTIN);
                return pageHtml;
            },
            state: function () {
                return {
                    slots: S.BUILTIN.map(function (p, i) { return { id: p.id, name: S.PATTERNS[i].name, code: codes[p.id] || null }; }),
                    // the body controller's outputs, with the names given on Setup, for patterns that use them
                    outputs: allOutputs.map(function (e) { return { n: e, name: customNames[e] || '' }; }),
                };
            },
            apply: applyCode,
            remove: removeCode,
            onChange: changed,
        });
        var qrOf = { url: '', m: null };

        function changed() { version++; if (loop) loop.kick(); }

        /* ---- persisted names and sets (dataDir survives app updates) ---- */
        function readJson(file, fallback) {
            try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
        }
        function writeJson(file, v) {
            try { fs.writeFileSync(file, JSON.stringify(v, null, 2)); } catch (e) { log.warn('save ' + path.basename(file) + ': ' + e); }
        }
        var NAMES_FILE = path.join(ctx.dataDir, 'element_names.json');
        var customNames = readJson(NAMES_FILE, {});
        if (!customNames || typeof customNames !== 'object' || Array.isArray(customNames)) customNames = {};

        var NAME_CHOICES = [
            'Low L', 'Low R', 'DRL L', 'DRL R', 'Side Mkr L', 'Side Mkr R', 'High L', 'High R',
            'Park L', 'Park R', 'Turn L', 'Turn R', 'Fog L', 'Fog R', 'Corner L', 'Corner R',
            'Tail L', 'Tail R', 'Brake', 'Third Brake', 'Reverse', 'Rear Fog', 'Plate',
            'Welcome L', 'Welcome R', 'Handle FL', 'Handle FR', 'Handle RL', 'Handle RR',
            'Puddle L', 'Puddle R', 'Mirror L', 'Mirror R', 'Trunk', 'Interior',
        ];
        function elemName(elem) { return customNames[elem] || S.elemLabel(elem); }
        /** Outputs a pattern uses that the body controller did not report (none before it has been read). */
        function missingOutputs(seq) {
            if (!outputsRead) return [];
            var all = [].concat.apply([], seq.filter(Boolean));
            return all.filter(function (l, i) {
                var n = PatternCode.outputOf(l);
                return n && all.indexOf(l) === i && allOutputs.indexOf(n) < 0;
            }).map(function (l) { return l.slice(1); });
        }
        // a lamp's name on the Strobe page: an output by its name on the Manual page, else OUT 0B
        function lampName(l) {
            return S.lampLabel(l, function (n) { var s = customNames[n] || S.ELEM_NAMES[n]; return s ? s.toUpperCase() : ''; });
        }
        function setElemName(elem, name) {
            if (name) customNames[elem] = name; else delete customNames[elem];
            writeJson(NAMES_FILE, customNames);
        }
        function shownOutputs() {
            if (settings.get('include_interior') === 'yes') return allOutputs;
            return allOutputs.filter(function (e) { return !S.isInterior(e); });
        }

        /* ---- guards ---- */
        function guardsOff() { return settings.get('guards_off') === 'yes'; }
        // Max run: 30 / 60 / 120 s, and 240 / 480 s only with the guards off
        var MAX_RUNS = [30, 60, 120, 240, 480], GUARDED_MAX = 120;
        function maxRunS() {
            var v = parseInt(settings.get('max_run') || '30', 10);
            if (!(v > 0)) v = guardsOff() ? 480 : GUARDED_MAX;          // old "No limit"
            v = MAX_RUNS.filter(function (m) { return m >= v; })[0] || 480;   // old 15 s -> 30 s
            return guardsOff() ? v : Math.min(v, GUARDED_MAX);
        }
        function maxRunMs() { return maxRunS() * 1000; }
        function setMaxRun(v) {
            if (v > GUARDED_MAX && !guardsOff()) { note = v + ' s needs the safety guards off'; changed(); return; }
            settings.set('max_run', String(v));
            strober.maxRunMs = v * 1000;
            note = ''; changed();
        }
        // - / + on Setup, from the value at the time of the tap (taps can come faster than frames)
        function stepMaxRun(dir) {
            var i = MAX_RUNS.indexOf(maxRunS()) + dir;
            if (i >= 0 && i < MAX_RUNS.length) setMaxRun(MAX_RUNS[i]);
        }
        // guards back on with 240 / 480 s saved: the setting drops to 120 s
        function clampMaxRun() {
            if (!guardsOff() && parseInt(settings.get('max_run') || '30', 10) > GUARDED_MAX) settings.set('max_run', String(GUARDED_MAX));
            if (strober.running) strober.maxRunMs = maxRunMs();
        }

        /* ---- reading the car: reads only, nothing is switched ---- */
        async function readCar() {
            if (phase === 'reading') return;
            phase = 'reading'; diagLine = 'Reading the body controller...'; changed();
            var L = diagLink;
            if (!(await ensureLink())) {
                phase = 'error'; lastRead = Date.now();
                diagLine = L.failed ? 'Diagnostic link: ' + L.failed : 'Diagnostic link not ready';
                changed(); return;
            }
            L.wake(S.BDC);
            var id = await L.identify(S.BDC).catch(function () { return ''; });
            if (!id) {
                phase = 'error'; lastRead = Date.now(); diagLine = 'Body controller not answering';
                changed(); return;
            }
            bdcId = id;
            variant = S.BDC_VARIANTS[id] || null;
            ioDid = variant ? variant.ioDid : '4501';
            statusDid = variant ? variant.statusDid : '4500';
            if (fnOk !== true) fnOk = !!(await L.readDid(S.BDC, 'D542').catch(function () { return null; }));
            if (!outputsRead) {
                var st = await L.readDid(S.BDC, statusDid).catch(function () { return null; });
                if (!st && !variant) {
                    st = await L.readDid(S.BDC, 'E3B9').catch(function () { return null; });
                    if (st) { ioDid = 'E3B5'; statusDid = 'E3B9'; }
                }
                // the status: a spare byte, then one per output
                var n = st ? Math.min(S.MAX_OUTPUTS, st.length - 1) : S.EXTERIOR_MAX;
                allOutputs = [];
                for (var e = 1; e <= n; e++) allOutputs.push(e);
                outputsRead = true;
                log.info('BDC ' + id + ' ' + (variant ? variant.name : 'unknown') + ': ' + n + ' outputs, light functions ' + (fnOk ? 'yes' : 'no'));
            }
            outputs.ioDid = ioDid;
            strober.ioDid = ioDid;
            phase = 'ready'; lastRead = Date.now();
            diagLine = (variant ? variant.name : 'BDC ' + id) + (fnOk ? ' - ready' : ' - light functions not answered');
            changed();
        }

        function poll() {
            if (!ui.isVisible('MAIN') || strober.running || outputs.session) return;
            if (phase === 'idle' || (phase === 'error' && Date.now() - lastRead > 8000)) readCar();
        }
        setInterval(poll, 4000);

        /* ---- strobe ---- */
        function flash(lamp, ms) {
            lit[lamp] = Date.now() + ms;
            changed();
            setTimeout(changed, ms + 5);
        }
        strober.onFlash = flash;

        /* ---- brake pedal: pressed = the strobe holds and the car's brake lights show ---- */
        var brake = { on: false, raw: null, known: false, sub: null }, brakeSeen = [];
        function setBrake(on) {
            if (brake.on === on) return;
            brake.on = on;
            strober.setHold(on);
            if (on) lit = {};
            log.info('brake pedal ' + (on ? 'pressed' : 'released') + (strober.running ? (on ? ': strobe holds' : ': strobe resumes') : ''));
            changed();
        }
        if (ctx.signals && ctx.signals.watch) {
            var handlers = {};
            handlers[S.BRAKE_SIGNAL.field] = function (v) {
                var raw = v && v[S.BRAKE_SIGNAL.member];
                if (raw === undefined || raw === null) return;
                if (brakeSeen.length < 12 && brakeSeen.indexOf(String(raw)) < 0) { brakeSeen.push(String(raw)); log.info('brake signal: ' + JSON.stringify(raw)); }
                var b = S.brakeOf(raw);
                brake.raw = raw; brake.known = b !== null;
                setBrake(b === true);
                changed();
            };
            ctx.signals.watch(S.BRAKE_SIGNAL.iface, '1', handlers, log).then(function (sub) {
                brake.sub = sub;
                if (sub && sub.error) log.warn('brake signal: ' + sub.error);
                changed();
            }).catch(function (e) { log.warn('brake signal: ' + e); });
        }
        strober.onEnd = function (why) {
            lit = {};
            if (why) note = 'Stopped: ' + why;
            changed();
        };

        function play() {
            stopPreview();
            if (outputs.session) restoreOutputs();
            note = '';
            strober.maxRunMs = maxRunMs();
            strober.start(S.PATTERNS[selected], speed);
            changed();
        }
        function stopStrobe() {
            strober.stop();
            lit = {};
            changed();
        }
        function selectPattern(i) {
            selected = i;
            if (strober.running) strober.pattern = S.PATTERNS[i];
            changed();
        }
        function setSpeed(v) {
            speed = v;
            strober.speed = v;
            changed();
        }

        /* ---- preview: the pattern drawn only, nothing sent ---- */
        function startPreview() {
            if (strober.running) stopStrobe();
            previewing = true;
            var i = 0, last = null;
            (function tick() {
                if (!previewing) return;
                var p = S.PATTERNS[selected], tm = S.timing(p, speed);
                var lamp = S.stepAt(p, i++, last);
                if (lamp) last = lamp;
                S.flashesOf(lamp, tm.on).forEach(function (f) { flash(f[0], tm.on); });     // on screen they start together
                previewTimer = setTimeout(tick, Math.max(tm.step, TRANSPORT_MS));
            })();
            changed();
        }
        function stopPreview() {
            if (!previewing) return;
            previewing = false;
            if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; }
            lit = {};
            changed();
        }

        /* ---- manual outputs ---- */
        async function toggleOutput(elem) {
            if (strober.running) stopStrobe();
            stopPreview();
            var r = await outputs.set(elem, !outputs.isOn(elem));
            note = r === true ? '' : r;
            changed();
        }
        function restoreOutputs() {
            outputs.restore().then(changed);
            note = '';
            changed();
        }
        function stopAll() {
            stopPreview();
            if (strober.running) stopStrobe();
            if (outputs.session) restoreOutputs();
        }

        /* ---- drawing helpers ---- */
        var taps = [];
        function tap(x, y, w, h, act) { taps.push({ x: x, y: y, w: w, h: h, act: act }); }
        function accentOf(t) { return t.accent2 || t.accent; }
        function label(cv, t, s, x, y, align) {
            cv.text(s, x, y, 15, t.dim, { font: 'bold', spacing: 1.5, align: align || 'left' });
        }
        function fit(cv, s, size, maxW, opt) {
            if (cv.textWidth(s, size, opt) <= maxW) return s;
            while (s.length > 1 && cv.textWidth(s + '...', size, opt) > maxW) s = s.slice(0, -1);
            return s + '...';
        }
        // style: primary | danger | warn | ghost | off
        function button(cv, t, x, y, w, h, text, style, size, act) {
            var A = accentOf(t);
            var fill = style === 'primary' ? A : style === 'danger' ? t.crit : style === 'warn' ? t.warn
                : style === 'off' ? withAlpha(t.text, 0.04) : withAlpha(t.text, 0.09);
            var tc = style === 'ghost' ? t.text : style === 'off' ? withAlpha(t.dim, 0.6) : contrastOn(fill);
            cv.roundRect(x, y, w, h, 10, fill);
            cv.text(text, x + w / 2, y + h / 2 + size * 0.36, size, tc, { align: 'center', font: 'bold', spacing: 1 });
            if (act && style !== 'off') tap(x, y, w, h, act);
        }
        function pager(cv, t, x, y, pageNo, pages, go) {
            button(cv, t, x, y, 64, 44, '<', pageNo > 0 ? 'ghost' : 'off', 22, function () { go(pageNo - 1); });
            cv.text((pageNo + 1) + ' / ' + pages, x + 130, y + 30, 19, t.text, { align: 'center', font: 'bold' });
            button(cv, t, x + 196, y, 64, 44, '>', pageNo < pages - 1 ? 'ghost' : 'off', 22, function () { go(pageNo + 1); });
        }
        function statusText(t) {
            if (brake.on && strober.running) return { s: 'Brake pedal pressed - strobe paused', c: t.warn };
            if (note) return { s: note, c: /^Stopped:|refused|not|^Check the code/i.test(note) ? t.warn : t.dim };
            return { s: diagLine, c: phase === 'error' ? t.crit : t.dim };
        }

        /* ---- Strobe page ---- */
        function drawStrobe(cv, t) {
            var A = accentOf(t), playing = strober.running, now = Date.now();
            var pat = S.PATTERNS[selected];

            label(cv, t, 'PATTERNS', X0, 74);
            var cw = 242, ch = 150, gap = 16, y0 = 88;
            S.PATTERNS.forEach(function (p, i) {
                var x = X0 + (i % 4) * (cw + gap), y = y0 + Math.floor(i / 4) * (ch + gap);
                var sel = i === selected, act = sel && playing;
                cv.roundRect(x, y, cw, ch, 12, act ? withAlpha(A, 0.22) : sel ? withAlpha(t.text, 0.1) : withAlpha(t.text, 0.045));
                if (sel) cv.strokeRoundRect(x, y, cw, ch, 12, 2, act ? A : withAlpha(A, 0.55));
                cv.text(fit(cv, p.name, 30, cw - (p.mine ? 84 : 40), { font: 'bold' }), x + 20, y + 48, 30, act ? A : t.text, { font: 'bold' });
                if (p.mine) cv.text('MINE', x + cw - 18, y + 30, 13, A, { font: 'bold', spacing: 1.5, align: 'right' });   // from my-patterns.js
                cv.text(fit(cv, p.description, 17, cw - 40), x + 20, y + 80, 17, t.dim);
                // one dot per light function (the rear ones after a gap), then one per output the pattern uses
                var used = S.lampsOf(p), outsUsed = used.filter(function (l) { return PatternCode.outputOf(l); });
                S.LAMPS.forEach(function (l, j) {
                    var dx = x + 20 + j * 15 + (j >= 8 ? 8 : 0);
                    var on = used.indexOf(l) >= 0;
                    cv.roundRect(dx, y + 114, 11, 11, 3, on ? (act ? A : withAlpha(t.text, 0.7)) : withAlpha(t.text, 0.12));
                });
                if (outsUsed.length) cv.text('+ ' + outsUsed.length + (outsUsed.length === 1 ? ' OUTPUT' : ' OUTPUTS'), x + 20, y + 143, 12,
                    act ? A : withAlpha(t.text, 0.7), { font: 'bold', spacing: 1 });
                tap(x, y, cw, ch, function () { selectPattern(i); });
            });

            var rx = 1056, rw = 520;
            button(cv, t, rx, y0, 340, 112, playing ? 'STOP' : 'PLAY', playing ? 'danger' : 'primary', 38,
                function () { if (strober.running) stopStrobe(); else play(); });
            button(cv, t, rx + 356, y0, 164, 112, previewing ? 'END' : 'PREVIEW', previewing ? 'warn' : 'ghost', 20,
                function () { if (previewing) stopPreview(); else startPreview(); });

            label(cv, t, 'SPEED', rx, 236);
            var sw = 96, sg = 10;
            S.SPEEDS.forEach(function (sp, i) {
                var sx = rx + i * (sw + sg), cur = Math.abs(speed - sp.value) < 0.05;
                cv.roundRect(sx, 248, sw, 62, 10, cur ? A : withAlpha(t.text, 0.08));
                cv.text(sp.label, sx + sw / 2, 248 + 31 + 8, 22, cur ? contrastOn(A) : t.text, { align: 'center', font: cur ? 'bold' : 'normal' });
                tap(sx, 248, sw, 62, function () { setSpeed(sp.value); });
            });

            var tm = S.timing(pat, speed);
            // the car takes ~200 ms a command; an output step also waits its flash and hands it back (one more)
            var floor = S.lampsOf(pat).some(function (l) { return PatternCode.outputOf(l); }) ? 2 * TRANSPORT_MS + tm.on : TRANSPORT_MS;
            var stats = [['FLASH ON', tm.on + ' ms'], ['STEP', (tm.step < floor ? '~' + floor : tm.step) + ' ms']];
            stats.forEach(function (st, i) {
                var bx = rx + i * 268, bw = 252;
                cv.roundRect(bx, 326, bw, 80, 10, withAlpha(t.text, 0.05));
                label(cv, t, st[0], bx + 18, 352);
                cv.text(st[1], bx + 18, 390, 28, t.text, { font: 'bold' });
            });

            label(cv, t, 'LAMPS', X0, 438);
            var stx = statusText(t);
            cv.text(fit(cv, stx.s, 17, 900), X0 + XW, 438, 17, stx.c, { align: 'right' });
            // every light function (the unused ones dim); a pattern with outputs shows just the lamps it uses
            var used = S.lampsOf(pat), lg = 8;
            var strip = used.some(function (l) { return PatternCode.outputOf(l); }) ? used : S.LAMPS;
            var lw = Math.min(133, Math.floor((XW - (strip.length - 1) * lg) / strip.length));
            var lx0 = X0 + (XW - (strip.length * lw + (strip.length - 1) * lg)) / 2;
            strip.forEach(function (l, j) {
                var x = lx0 + j * (lw + lg), y = 450, held = l === 'brake' && brake.on, on = held || lit[l] > now, inPat = used.indexOf(l) >= 0;
                var lc = held ? t.crit : A;     // the car's own brake lights, while the pedal is down
                if (on) cv.strokeRoundRect(x - 3, y - 3, lw + 6, 56, 12, 3, withAlpha(lc, 0.45));
                cv.roundRect(x, y, lw, 50, 9, on ? lc : inPat ? withAlpha(t.text, 0.1) : withAlpha(t.text, 0.035));
                var fs16 = lw >= 100 ? 16 : 13;
                cv.text(fit(cv, lampName(l), fs16, lw - 10, { font: 'bold', spacing: 0.5 }), x + lw / 2, y + 31, fs16,
                    on ? contrastOn(lc) : inPat ? t.text : withAlpha(t.dim, 0.5), { align: 'center', font: 'bold', spacing: 0.5 });
            });

            if (guardsOff()) cv.text('GUARDS OFF', XR, 74, 15, t.crit, { align: 'right', font: 'bold', spacing: 1.5 });
        }

        /* ---- Manual page ---- */
        var PER_MANUAL = 32;
        function drawManual(cv, t) {
            var A = accentOf(t), list = shownOutputs();
            label(cv, t, 'OUTPUTS', X0, 74);
            if (!list.length) {
                cv.text(outputsRead ? 'No outputs reported by the body controller' : 'Reading the body controller...',
                    800, 260, 24, t.dim, { align: 'center' });
                return;
            }
            label(cv, t, list.length + ' OUTPUTS  -  TAP TO SWITCH', XR, 74, 'right');
            var pages = Math.ceil(list.length / PER_MANUAL);
            manualPage = Math.min(manualPage, pages - 1);
            var cw = 182, ch = 78, gx = 13, gy = 12;
            var x0 = X0 + (XW - (8 * cw + 7 * gx)) / 2;
            list.slice(manualPage * PER_MANUAL, (manualPage + 1) * PER_MANUAL).forEach(function (e, i) {
                var x = x0 + (i % 8) * (cw + gx), y = 88 + Math.floor(i / 8) * (ch + gy), on = outputs.isOn(e);
                cv.roundRect(x, y, cw, ch, 10, on ? A : withAlpha(t.text, 0.06));
                cv.text(fit(cv, elemName(e), 21, cw - 20, { font: 'bold' }), x + cw / 2, y + 38, 21, on ? contrastOn(A) : t.text, { align: 'center', font: 'bold' });
                cv.text(hex2(e), x + cw / 2, y + 62, 15, on ? withAlpha(contrastOn(A), 0.6) : t.dim, { align: 'center' });
                tap(x, y, cw, ch, function () { toggleOutput(e); });
            });
            button(cv, t, X0, 452, 260, 48, 'RESTORE ALL', outputs.session ? 'danger' : 'off', 19, restoreOutputs);
            var stx = statusText(t);
            cv.text(fit(cv, stx.s, 17, 700), X0 + 284, 482, 17, stx.c);
            if (pages > 1) pager(cv, t, X0 + XW - 260, 452, manualPage, pages, function (n) { manualPage = n; changed(); });
        }

        /* ---- Custom page: phone access (QR code) and your patterns ---- */
        function drawQr(cv, x, y, box, url) {
            if (qrOf.url !== url) qrOf = { url: url, m: QR.encode(url) };
            var m = qrOf.m, px = Math.floor(box / (m.size + 8)), side = px * (m.size + 8);
            var ox = x + Math.floor((box - side) / 2), oy = y + Math.floor((box - side) / 2);
            cv.roundRect(ox, oy, side, side, 10, '#FFFFFF');
            for (var my = 0; my < m.size; my++) {
                for (var mx = 0; mx < m.size; mx++) if (m.dark(mx, my)) cv.fillRect(ox + (mx + 4) * px, oy + (my + 4) * px, px, px, '#000000');
            }
        }
        /* the code keyboard: type a code made on the pattern page (docs/lightshow-patterns.html) on the car */
        var CODE_KEYS = ['1234567890', 'QWERTYP', 'ASDFGHJK', 'ZXCVBNM'];     // code.js ALPHABET: no I L O U
        var CODE_MAX = 80;
        function typeCode(k) {
            if (!kb) return;
            if (k === 'back') kb.text = kb.text.slice(0, -1);
            else if (k === 'clear') kb.text = '';
            else if (kb.text.length < CODE_MAX) kb.text += k;
            kb.error = '';
            changed();
        }
        function applyTyped() {
            if (!kb) return;
            var r = applyCode(kb.text);
            if (r.ok) kb = null; else kb.error = r.error;
            changed();
        }
        function drawCodeKeyboard(cv, t) {
            var A = accentOf(t), text = kb.text, d = PatternCode.decode(text);
            label(cv, t, 'ENTER A PATTERN CODE', X0, 74);
            // the code in groups of 4, 10 groups a line (codes are up to 80 characters)
            cv.roundRect(X0, 86, 1140, 92, 12, withAlpha(t.text, 0.08));
            cv.strokeRoundRect(X0, 86, 1140, 92, 12, 2, t.sel || A);
            var groups = text.replace(/(.{4})(?=.)/g, '$1 ').split(' '), lines = [groups.slice(0, 10).join(' '), groups.slice(10).join(' ')];
            var opt = { font: 'bold', spacing: 2 };
            lines.forEach(function (s, i) { if (s) cv.text(s, X0 + 22, 122 + i * 38, 28, t.text, opt); });
            var last = lines[1] ? 1 : 0;
            cv.fillRect(X0 + 22 + cv.textWidth(lines[last], 28, opt) + 4, 98 + last * 38, 3, 32, A);
            var st = kb.error ? [kb.error, t.warn]
                : !text ? ['Type the code from the pattern page (lightshow-patterns.html)', t.dim]
                : d.ok ? [base(d.slot).name + ': ' + d.seq.length + (d.seq.length === 1 ? ' step' : ' steps') + ' - ready to apply', '#2fd27a']
                : d.short ? [text.length + ' characters - keep typing', t.dim]
                : ['Check the code: ' + d.error, t.warn];
            cv.text(fit(cv, st[0], 19, 1140), X0, 206, 19, st[1]);
            button(cv, t, X0 + 1160, 86, 196, 92, 'CANCEL', 'ghost', 19, function () { kb = null; changed(); });
            button(cv, t, X0 + 1372, 86, XW - 1372, 92, 'APPLY', d.ok ? 'primary' : 'off', 21, applyTyped);
            var kw = 120, kh = 52, kg = 10, gy = 222, step = kh + 8;
            CODE_KEYS.forEach(function (row, r) {
                row.split('').forEach(function (c, i) {
                    button(cv, t, X0 + i * (kw + kg), gy + r * step, kw, kh, c, 'ghost', 24, function () { typeCode(c); });
                });
            });
            button(cv, t, X0 + 8 * (kw + kg), gy + step, kw * 2 + kg, kh, 'DELETE', 'ghost', 18, function () { typeCode('back'); });
            button(cv, t, X0 + 8 * (kw + kg), gy + 3 * step, kw * 2 + kg, kh, 'CLEAR', text ? 'ghost' : 'off', 18, function () { typeCode('clear'); });
        }
        function base(id) { return S.BUILTIN.filter(function (p) { return p.id === id; })[0] || { name: id }; }

        function drawCustom(cv, t) {
            if (kb) { drawCodeKeyboard(cv, t); return; }
            var A = accentOf(t), qx = X0, qy = 88, box = 300, tx = X0 + 330;
            label(cv, t, 'PHONE ACCESS', X0, 74);
            // without a phone connection: type a code made on the pattern page
            button(cv, t, qx, qy + box + 14, box, 52, 'ENTER CODE', 'ghost', 18, function () { kb = { text: '', error: '' }; note = ''; changed(); });
            if (phone.on) {
                drawQr(cv, qx, qy, box, phone.url);
                cv.text('Scan with your phone', tx, 118, 26, t.text, { font: 'bold' });
                var onHotspot = phone.host !== Phone.WIFI_ADDR;     // the head unit joined the phone's hotspot
                [onHotspot ? '1   Use the phone whose hotspot the car is on' : '1   Join the car\'s Wi-Fi on the phone', '2   Scan this QR code', '3   Make a pattern, then Send to car'].forEach(function (s, i) {
                    cv.text(s, tx, 162 + i * 36, 19, t.text);
                });
                cv.text(fit(cv, (phone.hosts.length ? phone.hosts : [phone.host]).map(function (h) { return h + ':' + PHONE_PORT; }).join('   '), 16, 520), tx, 290, 16, t.dim);
                cv.text('A new code each time; off after 15 min unused', tx, 316, 16, t.dim);
                button(cv, t, tx, 340, 220, 48, 'TURN OFF', 'ghost', 18, function () { phone.stop(); note = 'Phone access off'; changed(); });
            } else {
                cv.roundRect(qx, qy, box, box, 12, withAlpha(t.text, 0.05));
                cv.text('Off', qx + box / 2, qy + box / 2 + 10, 28, withAlpha(t.dim, 0.7), { align: 'center', font: 'bold' });
                cv.text('Make patterns on your phone', tx, 118, 26, t.text, { font: 'bold' });
                ['Turn phone access on and scan the QR code', 'with your phone on the car\'s Wi-Fi. Your', 'patterns take the place of built-in ones.'].forEach(function (s, i) {
                    cv.text(s, tx, 162 + i * 30, 19, t.dim);
                });
                if (phone.error) cv.text(fit(cv, phone.error, 17, 560), tx, 270, 17, t.warn);
                button(cv, t, tx, 340, 260, 48, 'TURN ON', 'primary', 18, function () { note = ''; phone.start(); changed(); });
            }

            var rx = 900, cw = (XR - rx - 16) / 2, chh = 82;
            label(cv, t, 'YOUR PATTERNS', rx, 74);
            S.BUILTIN.forEach(function (b, i) {
                var x = rx + (i % 2) * (cw + 16), y = 88 + Math.floor(i / 2) * (chh + 10), code = codes[b.id];
                cv.roundRect(x, y, cw, chh, 10, code ? withAlpha(A, 0.14) : withAlpha(t.text, 0.045));
                cv.text(fit(cv, S.PATTERNS[i].name, 21, cw - (code ? 140 : 32), { font: 'bold' }), x + 16, y + 34, 21, code ? A : t.text, { font: 'bold' });
                cv.text(code ? fit(cv, code.replace(/(.{4})(?=.)/g, '$1 '), 15, cw - 140) : 'Built-in', x + 16, y + 62, 15, t.dim);
                if (code) button(cv, t, x + cw - 116, y + 19, 100, 44, 'REMOVE', 'ghost', 15, function () { removeCode(b.id); });
            });
            var stx = statusText(t);
            cv.text(fit(cv, stx.s, 17, 1500), X0, 482, 17, stx.c);
        }

        /* ---- Setup page ---- */
        var PER_NAMES = 12;
        function drawSetup(cv, t) {
            var A = accentOf(t);
            function row(k, v, y, c) {
                cv.text(k, X0, y, 19, t.dim);
                cv.text(fit(cv, v, 19, 440, { font: 'bold' }), X0 + 280, y, 19, c || t.text, { font: 'bold' });
            }
            label(cv, t, 'CONNECTION', X0, 74);
            var conn = phase === 'ready' ? ['Connected', '#2fd27a'] : phase === 'error' ? ['No link', t.crit] : ['Reading...', t.dim];
            row('Status', conn[0], 110, conn[1]);
            row('Body controller', variant ? variant.name + ' (' + bdcId + ')' : bdcId ? 'Unknown (' + bdcId + ')' : '-', 146);
            row('Light functions', fnOk === null ? '-' : fnOk ? 'Ready (D542)' : 'Not answered', 182, fnOk === false ? t.warn : null);
            row('Outputs', outputsRead ? allOutputs.length + ' (' + ioDid + ')' : '-', 218);

            label(cv, t, 'SAFETY', X0, 262);
            if (note) cv.text(fit(cv, note, 16, 520), X0 + 732, 262, 16, t.warn, { align: 'right' });
            row('Guards', guardsOff() ? 'DISABLED' : 'Enabled', 298, guardsOff() ? t.crit : '#2fd27a');
            // no switch for the guards anywhere: a double tap on ENABLED / DISABLED flips them
            tap(X0 + 270, 276, 170, 32, function () {
                var now = Date.now();
                if (now - guardTap < 600) {
                    guardTap = 0;
                    settings.set('guards_off', guardsOff() ? 'no' : 'yes');
                    log.info('safety guards ' + (guardsOff() ? 'disabled' : 'enabled'));
                    clampMaxRun(); note = ''; changed();
                } else guardTap = now;
            });
            cv.text('Max run', X0, 334, 19, t.dim);
            var cur = maxRunS(), ci = MAX_RUNS.indexOf(cur);
            var canDown = ci > 0, canUp = ci < MAX_RUNS.length - 1 && (guardsOff() || MAX_RUNS[ci + 1] <= GUARDED_MAX);
            var sx = X0 + 280;
            button(cv, t, sx, 310, 52, 36, '-', canDown ? 'ghost' : 'off', 24, function () { stepMaxRun(-1); });
            cv.text(cur + ' s', sx + 52 + 60, 334, 19, cur > GUARDED_MAX ? t.crit : t.text, { align: 'center', font: 'bold' });
            // + greyed at 120 s with the guards on; a tap there says why
            button(cv, t, sx + 172, 310, 52, 36, '+', canUp ? 'ghost' : 'off', 24, function () { stepMaxRun(1); });
            if (!canUp && ci < MAX_RUNS.length - 1) tap(sx + 172, 310, 52, 36, function () { stepMaxRun(1); });
            var bk = brake.raw === null
                ? [brake.sub && brake.sub.error ? 'No signal - override off' : 'Waiting for signal', t.warn]
                : !brake.known ? ['Unknown value ' + JSON.stringify(brake.raw), t.warn]
                : [brake.on ? 'Pressed - override on' : 'Released - override off', brake.on ? t.crit : '#2fd27a'];
            row('Brake pedal', bk[0], 370, bk[1]);

            label(cv, t, 'MANUAL', X0, 414);
            var inter = settings.get('include_interior') === 'yes';
            row('Interior outputs', inter ? 'Shown' : 'Hidden', 456);
            button(cv, t, X0 + 536, 428, 184, 44, inter ? 'HIDE' : 'SHOW', 'ghost', 17, function () {
                settings.set('include_interior', inter ? 'no' : 'yes'); manualPage = 0; namesPage = 0; changed();
            });

            var rx = 800, rw = 776;
            label(cv, t, 'THEME', rx, 74);
            var themeId = settings.get('theme') || 'm_tricolour', pw = (rw - 36) / 4;
            THEME_IDS.forEach(function (id, i) {
                var cur = id === themeId;
                button(cv, t, rx + i * (pw + 12), 88, pw, 56, THEME_NAMES[id], cur ? 'primary' : 'ghost', 19, function () {
                    settings.set('theme', id); changed();
                });
            });

            label(cv, t, 'OUTPUT NAMES', rx, 186);
            var list = shownOutputs(), pages = Math.max(1, Math.ceil(list.length / PER_NAMES));
            namesPage = Math.min(namesPage, pages - 1);
            if (pages > 1) pager(cv, t, rx + rw - 260, 148, namesPage, pages, function (n) { namesPage = n; changed(); });
            var colW = (rw - 16) / 2;
            list.slice(namesPage * PER_NAMES, (namesPage + 1) * PER_NAMES).forEach(function (e, i) {
                var x = rx + Math.floor(i / 6) * (colW + 16), y = 198 + (i % 6) * 50, custom = !!customNames[e];
                cv.text(hex2(e), x, y + 29, 15, t.dim);
                cv.roundRect(x + 36, y, colW - 150, 44, 8, withAlpha(t.text, 0.06));
                cv.text(fit(cv, elemName(e), 18, colW - 174), x + 48, y + 29, 18, custom ? A : t.text, { font: custom ? 'bold' : 'normal' });
                button(cv, t, x + colW - 104, y, 104, 44, 'RENAME', 'ghost', 15, function () { renameSheet(e); });
            });
        }

        function renameSheet(re) {
            var rows = NAME_CHOICES.concat(['Default (' + S.elemLabel(re) + ')']);
            ctx.sheet({
                title: 'Output ' + hex2(re),
                focus: 0, controller: false,
                draw: function (r, t) {
                    r.clear(t.bg);
                    r.text('Rename output ' + hex2(re), 44, Sheet.TOP + 40, 32, t.text, { font: 'bold' });
                    var bw = 150, bx = W - 40 - bw, by = Sheet.TOP + 8;
                    Sheet.pill(r, t, bx, by, bw, 46, 'Back', this.controller && this.focus === -1);
                    var targets = [{ x: bx - 10, y: by - 6, w: bw + 20, h: 58, act: function () { return 'close'; } }];
                    var cur = elemName(re);
                    var rr = rows.map(function (n, i) {
                        return { label: n, kind: 'radio', on: i === rows.length - 1 ? !customNames[re] : (!!customNames[re] && n === cur) };
                    });
                    var self = this;
                    Sheet.list(r, t, 'rename_' + re, rr, this.focus, Sheet.TOP + 74, this.controller).forEach(function (q) {
                        targets.push({ x: q.x, y: q.y, w: q.w, h: q.h, act: function () { self.focus = q.i; return self.pick(q.i); } });
                    });
                    return targets;
                },
                pick: function (i) {
                    setElemName(re, i === rows.length - 1 ? '' : NAME_CHOICES[i]);
                    changed();
                    return 'close';
                },
                move: function (d) { this.controller = true; this.focus = Math.max(-1, Math.min(rows.length - 1, this.focus + d)); },
                press: function () { this.controller = true; return this.focus === -1 ? 'close' : this.pick(this.focus); },
                back: function () { return 'close'; },
                top: function () { return this.focus === -1; },
            });
        }

        function drawGear(cv, t) {
            var A = accentOf(t), on = page === SETUP, g = GEAR, cx = g.x + g.s / 2, cy = g.y + g.s / 2, r = 13;
            cv.roundRect(g.x, g.y, g.s, g.s, 9, on ? withAlpha(A, 0.22) : withAlpha(t.text, 0.09));
            if (on) cv.strokeRoundRect(g.x, g.y, g.s, g.s, 9, 2, A);
            var c = on ? A : t.text;
            for (var k = 0; k < 8; k++) {
                var a = k * Math.PI / 4, dx = Math.cos(a), dy = Math.sin(a), px = -dy, py = dx;
                var ri = r * 0.62, ro = r, wi = r * 0.24, wo = r * 0.17;
                cv.quad([[cx + dx * ri + px * wi, cy + dy * ri + py * wi], [cx + dx * ro + px * wo, cy + dy * ro + py * wo],
                    [cx + dx * ro - px * wo, cy + dy * ro - py * wo], [cx + dx * ri - px * wi, cy + dy * ri - py * wi]], c);
            }
            cv.arc(cx, cy, r * 0.3, r * 0.74, 0, 360, c);
            tap(g.x - 8, g.y - 4, g.s + 16, g.s + 4, function () {
                stopPreview();
                if (page === SETUP) { page = lastPage; } else { lastPage = page; page = SETUP; }
                taps = []; note = ''; kb = null; changed();
            });
        }

        /* ---- render ---- */
        var drawn = -1;
        async function render(force) {
            if (!force && drawn === version) return;
            drawn = version;
            var t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg);
            taps = [];
            [drawStrobe, drawManual, drawCustom, drawSetup][page](cv, t);
            var badges = [];
            if (strober.running) badges.push(brake.on ? { text: 'BRAKE', color: 'crit' } : { text: 'PLAYING', color: 'accent2' });
            if (previewing) badges.push({ text: 'PREVIEW', color: 'warn' });
            if (outputs.session) badges.push({ text: 'MANUAL', color: 'accent2' });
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
            stopPreview();
            if (i !== 0 && strober.running) stopStrobe();
            page = i; note = ''; taps = []; kb = null; changed();
        });
        ui.onClick('BTN_REFRESH', function () {
            stopAll();
            phase = 'idle'; fnOk = null; outputsRead = false; allOutputs = [];
            linkInited = false; diagLink.wake();
            poll(); changed();
        });
        ui.onClick('BTN_STOP', stopAll);
        ctx.onLayout(changed);
        settings.onChange(function () { clampMaxRun(); changed(); });
        clampMaxRun();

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
