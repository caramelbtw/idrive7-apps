'use strict';
/**
 * LightShow — BMW exterior light sequencer.
 *
 * Modes (bottom tabs):
 *   Patterns   pre-made light show patterns
 *   Manual     toggle individual lights on/off
 */
var mgu = require('./kit/mgu');
var G = require('./kit/gauges');
var withAlpha = require('./kit/canvas').withAlpha;
var S = require('./strobe');
var CoderLink = require('./link').CoderLink;

var W = 1600, H = 520;
var TABS = ['Patterns', 'Manual'];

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
        function link() { return diagLink; }

        /* ---- state ---- */
        var page = 0, version = 0;
        var phase = 'idle';
        var bdcOk = false;
        var bdcVariant = null;
        var ioDid = '4501';
        var discovered = [];
        var probed = false;
        var lastRead = 0;
        var diagLine = 'connecting...';

        var selectedPattern = 0;
        var strobeSpeed = 1.0;
        var sequencer = new S.Sequencer(link(), log);
        var activeElems = [];
        var manualSession = false;
        sequencer.onStep = function (step, onElems) {
            activeElems = onElems || [];
            changed();
        };

        function changed() { version++; if (loop) loop.kick(); }
        var hex = function (r) {
            return r ? Array.from(r).map(function (b) { return b.toString(16).toUpperCase().padStart(2, '0'); }).join(' ') : 'null';
        };

        /* ---- guards ---- */
        function guardsOff() { return settings.get('guards_off') === 'yes'; }
        function maxRunMs() {
            if (guardsOff()) return 0;
            var v = parseInt(settings.get('max_run') || '30', 10);
            return v > 0 ? v * 1000 : 0;
        }

        /* ---- probe ---- */
        async function probeAndRead() {
            if (phase === 'reading') return;
            phase = 'reading'; changed();
            var linked = await ensureLink();
            var L = link();
            if (!linked) {
                phase = 'error';
                diagLine = L.failed ? 'TASU: ' + L.failed : 'TASU not ready';
                lastRead = Date.now(); changed();
                return;
            }

            if (!bdcOk) {
                try {
                    var id = await L.identify(0x40);
                    bdcOk = !!id;
                    if (bdcOk) {
                        bdcVariant = S.BDC_VARIANTS[id] || null;
                        ioDid = bdcVariant ? bdcVariant.ioDid : '4501';
                        var vn = bdcVariant ? bdcVariant.name : 'unknown';
                        log.info('BDC: ' + id + ' (' + vn + ') ioDid=' + ioDid);
                        diagLine = vn + ' IO=' + ioDid; changed();
                    }
                } catch (e) {}
            }

            if (bdcOk && !probed) {
                diagLine = 'probing outputs...'; changed();
                var sess = await L.ask(0x40, 0x10, [0x03]);
                if (sess && sess[0] !== 0x7F) {
                    discovered = await S.probeElements(L, ioDid, log, function (n, total) {
                        diagLine = 'probing ' + n + '/' + total + '...'; changed();
                    });
                    sequencer.discovered = discovered;
                    sequencer.ioDid = ioDid;
                    diagLine = 'found ' + discovered.length + ' outputs'; changed();
                    log.info('probe done: ' + discovered.length + ' elements');
                } else {
                    diagLine = 'extended session refused'; changed();
                }
                await L.ask(0x40, 0x10, [0x01]).catch(function () {});
                probed = true;
            }

            phase = bdcOk ? 'ready' : 'error';
            if (!bdcOk) diagLine = 'BDC not reachable';
            lastRead = Date.now();
            changed();
        }

        async function poll() {
            if (!ui.isVisible('MAIN')) return;
            if (phase === 'reading') return;
            if (sequencer.running || manualSession) return;
            if (phase === 'idle' || (phase === 'error' && Date.now() - lastRead > 8000) || Date.now() - lastRead > 30000) {
                await probeAndRead();
            }
        }
        setInterval(poll, 4000);

        /* ---- strobe ---- */
        async function startStrobe() {
            try {
                var pat = S.PATTERNS[selectedPattern];
                if (!pat) { diagLine = 'no pattern'; changed(); return; }
                if (discovered.length === 0) { diagLine = 'no outputs found'; changed(); return; }

                diagLine = 'starting...'; changed();
                var L = link();
                var sess = await L.ask(0x40, 0x10, [0x03]);
                if (!sess || sess[0] === 0x7F) {
                    diagLine = '10 03 fail: ' + hex(sess); changed();
                    return;
                }

                sequencer.link = L;
                sequencer.ioDid = ioDid;
                sequencer.discovered = discovered;
                sequencer.maxRunMs = maxRunMs();
                await sequencer.start(pat, strobeSpeed);
                diagLine = pat.name; changed();
            } catch (e) {
                diagLine = 'ERR: ' + String(e).slice(0, 60); changed();
                log.warn('startStrobe: ' + e);
            }
        }

        async function stopStrobe() {
            await sequencer.stop();
            activeElems = [];
            try { await link().ask(0x40, 0x10, [0x01]); } catch (e) {}
            diagLine = 'stopped'; changed();
        }

        /* ---- manual mode ---- */
        async function manualToggle(elem) {
            try {
                if (!manualSession) {
                    var sess = await link().ask(0x40, 0x10, [0x03]);
                    if (!sess || sess[0] === 0x7F) {
                        diagLine = 'session refused'; changed(); return;
                    }
                    manualSession = true;
                    sequencer.link = link();
                    sequencer.ioDid = ioDid;
                    sequencer.discovered = discovered;
                    sequencer._startTP();
                }
                if (sequencer.isOn(elem)) {
                    await sequencer.manualOff(elem);
                } else {
                    await sequencer.manualOn(elem);
                }
                activeElems = discovered.filter(function (d) { return sequencer.isOn(d.elem); }).map(function (d) { return d.elem; });
                changed();
            } catch (e) {
                diagLine = 'ERR: ' + String(e).slice(0, 40); changed();
            }
        }

        async function manualRestoreAll() {
            if (!manualSession) return;
            sequencer._stopTP();
            await sequencer._restoreAll().catch(function () {});
            try { await link().ask(0x40, 0x10, [0x01]); } catch (e) {}
            manualSession = false;
            activeElems = [];
            diagLine = 'restored'; changed();
        }

        /* ---- drawing ---- */
        function drawHeader(cv, t) {
            G.panel(cv, t, 24, 44, 1552, 52, null);
            cv.text('LIGHT SHOW', 48, 80, 24, t.text, { font: 'bold', spacing: 2 });
            var conn, connColor;
            if (phase === 'reading' || phase === 'idle') {
                conn = 'CONNECTING...'; connColor = t.dim;
            } else if (bdcOk) {
                var n = bdcVariant ? bdcVariant.name : 'BDC';
                conn = n + ' · ' + discovered.length + ' outputs';
                connColor = '#2fd27a';
            } else {
                conn = 'NO LINK'; connColor = t.crit;
            }
            cv.text(conn, 1552, 72, 14, connColor, { align: 'right', font: 'bold', spacing: 1 });
            if (diagLine) {
                cv.text(diagLine, 1552, 90, 11, '#FF9900', { align: 'right' });
            }
        }

        /* -- patterns page -- */
        var patTaps = [];
        var ctrlTaps = [];

        function drawPatternsPage(cv, t) {
            patTaps = [];
            ctrlTaps = [];
            var accent = t.accent2 || t.accent;

            cv.text('PATTERNS', 48, 128, 13, t.dim, { font: 'bold', spacing: 1 });
            for (var i = 0; i < S.PATTERNS.length; i++) {
                var pat = S.PATTERNS[i];
                var y = 142 + i * 40;
                var isActive = sequencer.running && sequencer.pattern && sequencer.pattern.id === pat.id;
                var isSel = i === selectedPattern;
                var bg = isActive ? withAlpha(accent, 0.2) : isSel ? withAlpha(t.text, 0.08) : withAlpha(t.text, 0.03);
                cv.roundRect(40, y, 460, 36, 7, bg);
                if (isActive) cv.fillRect(40, y, 3, 36, accent);
                else if (isSel) cv.fillRect(40, y, 3, 36, t.dim);
                cv.text(pat.name, 56, y + 20, 16, isActive ? accent : t.text, { font: isActive ? 'bold' : 'normal' });
                cv.text(pat.description, 56, y + 33, 10, t.dim);
                patTaps.push({ index: i, y: y, h: 36 });
            }

            var cx = 560;
            var btnW = 180, btnH = 42;
            var btnColor = sequencer.running ? t.crit : accent;
            cv.roundRect(cx, 142, btnW, btnH, 8, btnColor);
            cv.text(sequencer.running ? 'STOP' : 'PLAY', cx + btnW / 2, 170, 20, '#FFFFFF', { align: 'center', font: 'bold' });
            ctrlTaps.push({ id: 'play_stop', x: cx, y: 142, w: btnW, h: btnH });

            cv.text('SPEED', cx, 206, 11, t.dim, { font: 'bold', spacing: 1 });
            var speeds = [
                { label: '2x', value: 0.5 },
                { label: '1.5x', value: 0.67 },
                { label: '1x', value: 1.0 },
                { label: '.75x', value: 1.33 },
                { label: '.5x', value: 2.0 },
            ];
            for (var si = 0; si < speeds.length; si++) {
                var sx = cx + si * 68;
                var sy = 220;
                var isCur = Math.abs(strobeSpeed - speeds[si].value) < 0.05;
                cv.roundRect(sx, sy, 60, 26, 6, isCur ? accent : withAlpha(t.text, 0.08));
                cv.text(speeds[si].label, sx + 30, sy + 18, 13, isCur ? '#FFF' : t.text, { align: 'center', font: isCur ? 'bold' : 'normal' });
                ctrlTaps.push({ id: 'speed_' + si, x: sx, y: sy, w: 60, h: 26, speedValue: speeds[si].value });
            }

            drawLightGrid(cv, t, cx, 262, false);

            if (guardsOff()) {
                cv.text('GUARDS OFF', cx + 180 + 20, 150, 11, withAlpha(t.crit, 0.6), { font: 'bold' });
            }
        }

        /* -- manual page -- */
        var manualTaps = [];

        function drawManualPage(cv, t) {
            manualTaps = [];
            var accent = t.accent2 || t.accent;
            cv.text('INDIVIDUAL LIGHTS', 48, 128, 13, t.dim, { font: 'bold', spacing: 1 });

            if (discovered.length === 0) {
                cv.text('No outputs discovered', 800, 240, 20, t.crit, { align: 'center', font: 'bold' });
                cv.text(probed ? 'BDC did not accept IOControl on any element' : 'Waiting for probe...', 800, 268, 13, t.dim, { align: 'center' });
                return;
            }

            var cols = Math.min(discovered.length, 6);
            var cellW = 130, cellH = 60, gap = 10;
            var totalW = cols * cellW + (cols - 1) * gap;
            var startX = 800 - totalW / 2;

            for (var i = 0; i < discovered.length; i++) {
                var d = discovered[i];
                var col = i % cols;
                var row = Math.floor(i / cols);
                var x = startX + col * (cellW + gap);
                var y = 150 + row * (cellH + gap);
                var isOn = sequencer.isOn(d.elem);

                var bg = isOn ? accent : withAlpha(t.text, 0.06);
                cv.roundRect(x, y, cellW, cellH, 8, bg);
                if (isOn) {
                    cv.roundRect(x - 2, y - 2, cellW + 4, cellH + 4, 10, withAlpha(accent, 0.3));
                    cv.roundRect(x, y, cellW, cellH, 8, accent);
                }
                cv.text(d.name, x + cellW / 2, y + 28, 15, isOn ? '#FFF' : t.text, { align: 'center', font: 'bold' });
                cv.text('0x' + d.elem.toString(16).toUpperCase(), x + cellW / 2, y + 46, 10, isOn ? withAlpha('#FFF', 0.6) : t.dim, { align: 'center' });

                manualTaps.push({ elem: d.elem, x: x, y: y, w: cellW, h: cellH });
            }

            var restoreY = 150 + (Math.floor((discovered.length - 1) / cols) + 1) * (cellH + gap) + 10;
            var restoreW = 200, restoreH = 36;
            var restoreX = 800 - restoreW / 2;
            cv.roundRect(restoreX, restoreY, restoreW, restoreH, 8, manualSession ? t.crit : withAlpha(t.text, 0.06));
            cv.text('RESTORE ALL', restoreX + restoreW / 2, restoreY + 24, 15, manualSession ? '#FFF' : t.dim, { align: 'center', font: 'bold' });
            manualTaps.push({ id: 'restore', x: restoreX, y: restoreY, w: restoreW, h: restoreH });

            if (guardsOff()) {
                cv.text('GUARDS OFF', 1500, 128, 11, withAlpha(t.crit, 0.6), { align: 'right', font: 'bold' });
            }
        }

        function drawLightGrid(cv, t, ox, oy, interactive) {
            if (discovered.length === 0) {
                cv.text(probed ? 'No outputs found' : 'Probing...', ox + 170, oy + 40, 13, t.dim, { align: 'center' });
                return;
            }
            var cols = Math.min(discovered.length, 4);
            var cw = 76, ch = 32, gap = 6;

            var onSet = {};
            for (var a = 0; a < activeElems.length; a++) onSet[activeElems[a]] = true;

            for (var i = 0; i < discovered.length; i++) {
                var d = discovered[i];
                var col = i % cols;
                var row = Math.floor(i / cols);
                var x = ox + col * (cw + gap);
                var y = oy + row * (ch + gap);
                var isOn = !!onSet[d.elem];
                var color = isOn ? '#FFD700' : withAlpha(t.dim, 0.12);
                cv.roundRect(x, y, cw, ch, 5, color);
                if (isOn) cv.roundRect(x - 2, y - 2, cw + 4, ch + 4, 7, withAlpha('#FFD700', 0.15));
                cv.text(d.name, x + cw / 2, y + 15, 10, isOn ? '#000' : withAlpha(t.dim, 0.5), { align: 'center', font: 'bold' });
                cv.text('0x' + d.elem.toString(16).toUpperCase(), x + cw / 2, y + 27, 8, isOn ? withAlpha('#000', 0.5) : withAlpha(t.dim, 0.3), { align: 'center' });
            }
        }

        var drawn = -1;
        async function render(force) {
            if (!force && drawn === version) return;
            drawn = version;
            var t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg);
            drawHeader(cv, t);
            if (page === 0) drawPatternsPage(cv, t);
            else drawManualPage(cv, t);
            var badges = [];
            if (sequencer.running) badges.push({ text: 'PLAYING', color: 'accent2' });
            if (manualSession) badges.push({ text: 'MANUAL', color: 'accent2' });
            G.frame(cv, t, TABS, page, badges);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---- tap handling ---- */
        ctx.onTap(function (x, y) {
            if (page === 0) {
                for (var i = 0; i < patTaps.length; i++) {
                    var pt = patTaps[i];
                    if (y >= pt.y && y < pt.y + pt.h && x >= 40 && x < 500) {
                        selectedPattern = pt.index; changed(); return;
                    }
                }
                for (var j = 0; j < ctrlTaps.length; j++) {
                    var ct = ctrlTaps[j];
                    if (x >= ct.x && x < ct.x + ct.w && y >= ct.y && y < ct.y + ct.h) {
                        if (ct.id === 'play_stop') {
                            if (sequencer.running) stopStrobe();
                            else { diagLine = 'PLAY...'; changed(); startStrobe(); }
                        } else if (ct.speedValue !== undefined) {
                            strobeSpeed = ct.speedValue;
                            if (sequencer.running) sequencer.speedScale = strobeSpeed;
                            changed();
                        }
                        return;
                    }
                }
            } else if (page === 1) {
                for (var k = 0; k < manualTaps.length; k++) {
                    var mt = manualTaps[k];
                    if (x >= mt.x && x < mt.x + mt.w && y >= mt.y && y < mt.y + mt.h) {
                        if (mt.id === 'restore') {
                            manualRestoreAll();
                        } else {
                            manualToggle(mt.elem);
                        }
                        return;
                    }
                }
            }
        });

        ui.onClick('BTN_REFRESH', function () {
            if (sequencer.running) stopStrobe();
            if (manualSession) manualRestoreAll();
            phase = 'idle'; bdcOk = false; bdcVariant = null; discovered = [];
            probed = false; linkInited = false; diagLink.wake();
            diagLine = 'reconnecting...';
            poll(); changed();
        });
        ui.onClick('BTN_STOP', function () {
            if (sequencer.running) stopStrobe();
            if (manualSession) manualRestoreAll();
        });
        ctx.onTab(function (i) {
            if (i !== page) {
                if (sequencer.running) stopStrobe();
                if (manualSession) manualRestoreAll();
                page = i; changed();
            }
        });
        ctx.onLayout(changed);
        settings.onChange(function () {
            if (sequencer.running) stopStrobe();
            if (manualSession) manualRestoreAll();
            changed();
        });

        var loop = ctx.loop('MAIN', 2, function () { return render(false); });
        var redraw = function () { changed(); setTimeout(changed, 600); };
        ui.onVisible(function (name, on) { if (name === 'MAIN' && on) { redraw(); setTimeout(poll, 800); } });
        if (ui.onFocus) ui.onFocus(function (name, on) { if (name === 'MAIN' && on) redraw(); });
        render(true).catch(function (e) { log.warn('first render: ' + e); });
    },
});
