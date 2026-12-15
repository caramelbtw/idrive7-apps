'use strict';
/**
 * hud.js - what the head-up display shows: a model (elements with their boxes) and its painter.
 *
 * The HUD layer is W x H px (the visible part of the HUD, config.hudArea). Everything stays above
 * y = KEEP_FREE_Y: the bottom row is BMW's (speed, speed-limit sign) and the navigation's turn arrow
 * (BMW's own or Waze / Android Auto / CarPlay). test_apexhud.js checks every screen against it.
 *
 *   const m = model(snap, settings, opts)   // { screen, key, els: [{ id, r: {x,y,w,h}, kind, ... }] }
 *   paint(surface(canvas, k, ox, oy), m, theme)
 */
const units = require('./units');

const W = 552, H = 280;
const KEEP_FREE_Y = 208;          // 308 on the HUD's 800 x 480 canvas (the layer starts at y = 100)
const SEGS = 24;

const THEMES = {
    // revY / revR: the rev bar's yellow and red top end; revYOff / revROff: the same segments unlit (a dim tint,
    // so where yellow and red start shows at any rpm)
    m: { fg: '#ffffff', dim: '#9aa3ad', acc: '#3d8bff', hot: '#ff3b30', warn: '#ffb020', seg: '#2b3340', ink: '#000000',
        revY: '#ffd60a', revR: '#ff3b30', revYOff: '#4a4318', revROff: '#4d1f1c' },
    aviation: { fg: '#5dff8f', dim: '#2f9a55', acc: '#5dff8f', hot: '#ffe45d', warn: '#ffe45d', seg: '#16391f', ink: '#000000',
        revY: '#ffe45d', revR: '#ff4d4d', revYOff: '#3f4219', revROff: '#4a1d1d' },
    minimal: { fg: '#ffffff', dim: '#a6a6a6', acc: '#ffffff', hot: '#ffffff', warn: '#ffffff', seg: '#333333', ink: '#000000',
        revY: '#ffffff', revR: '#ffffff', revYOff: '#333333', revROff: '#333333' },
};
const themeOf = (k) => THEMES[k] || THEMES.m;

const isNum = (v) => typeof v === 'number' && isFinite(v);
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Which screen shows: the drive mode's choice (setting <mode>Show), the HUD setting, or the head unit's preview. */
function screenFor(mode, S, preview) {
    if (S.get('hud') === 'off') return 'off';
    if (S.get('hud') === 'grid') return 'grid';
    const m = preview && preview !== 'auto' ? preview : mode || 'comfort';
    return S.get(m + 'Show') || m;
}

function gearText(s) {
    if (s.stage === 'P' || s.stage === 'R' || s.stage === 'N') return s.stage;
    if (s.gear === -1) return 'R';
    if (isNum(s.gear) && s.gear >= 1) return String(s.gear);
    if (s.gear === 0) return 'N';
    return '-';
}

/**
 * The model of one frame. opts: { preview: 'auto'|'sport'|'comfort'|'eco', mode } (mode: the drive mode
 * the screen choice follows; defaults to snap.mode).
 */
function model(snap, S, opts) {
    opts = opts || {};
    const mode = opts.mode !== undefined ? opts.mode : snap.mode;
    const screen = screenFor(mode, S, opts.preview);
    const F = (k) => units.field(S.get(k), snap, S);
    let els = [];
    const redline = S.get('redline') || 7000, shift = redline - (S.get('shiftBefore') || 0);
    const oilC = snap.oil, cold = S.get('coldWarn') && isNum(oilC) && oilC < (S.get('coldOil') || 70) && snap.rpm > 0;
    const coldText = cold ? 'OIL ' + units.temp(oilC, S).value + units.temp(oilC, S).unit + ' · UNDER ' + S.get('coldLimit') : '';

    if (screen === 'sport') {
        if (S.get('sportRev')) {
            const lit = isNum(snap.rpm) ? Math.max(0, Math.min(SEGS, Math.round(snap.rpm / redline * SEGS))) : 0;
            const flash = isNum(snap.rpm) && snap.rpm >= shift;
            els.push({ id: 'rev bar', r: { x: 16, y: 8, w: 520, h: 18 }, kind: 'rev', lit, flash, on: flash ? Math.floor(snap.now / 125) % 2 === 0 : true,
                // yellow over the last quarter of the bar, red over the last eighth (earlier if the shift point is)
                warnSeg: Math.min(Math.ceil(SEGS * 0.75), Math.ceil((shift - 1000) / redline * SEGS)),
                shiftSeg: Math.min(Math.ceil(SEGS * 0.875), Math.ceil(shift / redline * SEGS)),
                coldSeg: cold ? Math.round((S.get('coldLimit') || 4500) / redline * SEGS) : 0 });
            if (cold) els.push({ id: 'cold note', r: { x: 16, y: 30, w: 520, h: 22 }, kind: 'text', s: coldText, size: 18, font: 'bold', color: 'warn', align: 'center' });
            else els.push({ id: 'rpm', r: { x: 16, y: 30, w: 520, h: 22 }, kind: 'text', s: isNum(snap.rpm) ? Math.round(snap.rpm / 50) * 50 + ' rpm' : '', size: 15, font: 'bold', color: 'dim', align: 'right' });
        } else if (cold) {
            els.push({ id: 'cold note', r: { x: 16, y: 8, w: 520, h: 22 }, kind: 'text', s: coldText, size: 18, font: 'bold', color: 'warn', align: 'center' });
        }
        if (S.get('sportGear')) els.push({ id: 'gear', r: { x: 221, y: 56, w: 110, h: 144 }, kind: 'gear', s: gearText(snap) });
        [['sportL1', 16, 60, 'left'], ['sportL2', 16, 136, 'left'], ['sportR1', 356, 60, 'right'], ['sportR2', 356, 136, 'right']].forEach((a) => {
            const f = F(a[0]);
            if (f) els.push({ id: a[0] + ' ' + f.key, slot: a[0], r: { x: a[1], y: a[2], w: 180, h: 60 }, kind: 'stat', f, align: a[3] });
        });
    } else if (screen === 'comfort') {
        const f1 = F('comfort1'), f2 = F('comfort2'), f3 = F('comfort3');
        if (f1) els.push({ id: 'comfort1 ' + f1.key, slot: 'comfort1', r: { x: 256, y: 8, w: 280, h: 56 }, kind: 'line', f: f1, size: 48 });
        if (f2) els.push({ id: 'comfort2 ' + f2.key, slot: 'comfort2', r: { x: 256, y: 70, w: 280, h: 32 }, kind: 'line', f: f2, size: 26 });
        if (f3) els.push({ id: 'comfort3 ' + f3.key, slot: 'comfort3', r: { x: 256, y: 106, w: 280, h: 32 }, kind: 'line', f: f3, size: 26 });
        if (cold) els.push({ id: 'cold note', r: { x: 16, y: 162, w: 280, h: 36 }, kind: 'note', s: coldText });
    } else if (screen === 'eco') {
        const fb = F('ecoBig'), f1 = F('eco1'), f2 = F('eco2');
        if (fb) els.push({ id: 'ecoBig ' + fb.key, slot: 'ecoBig', r: { x: 16, y: 50, w: 240, h: 96 }, kind: 'big', f: fb });
        if (f1) els.push({ id: 'eco1 ' + f1.key, slot: 'eco1', r: { x: 316, y: 50, w: 220, h: 60 }, kind: 'stat', f: f1, align: 'right' });
        if (f2) els.push({ id: 'eco2 ' + f2.key, slot: 'eco2', r: { x: 316, y: 126, w: 220, h: 60 }, kind: 'stat', f: f2, align: 'right' });
        if (cold) els.push({ id: 'cold note', r: { x: 16, y: 162, w: 280, h: 36 }, kind: 'note', s: coldText });
    } else if (screen === 'grid') {
        els.push({ id: 'grid', r: { x: 0, y: 0, w: W, h: H }, kind: 'grid' });
    }

    // hot engine: a banner over the top, in every screen; what it covers is left out
    if (S.get('warnings') && screen !== 'off' && screen !== 'grid') {
        const hot = [];
        if (isNum(snap.oil) && snap.oil >= S.get('oilHot')) hot.push('OIL ' + units.temp(snap.oil, S).value + units.temp(snap.oil, S).unit);
        if (isNum(snap.coolant) && snap.coolant >= S.get('coolHot')) hot.push('COOLANT ' + units.temp(snap.coolant, S).value + units.temp(snap.coolant, S).unit);
        if (hot.length) {
            const b = { id: 'banner', r: { x: 56, y: 8, w: 440, h: 44 }, kind: 'banner', s: hot.join(' · ') + ' · EASE OFF', on: Math.floor(snap.now / 800) % 2 === 0 };
            els = els.filter((e) => !hit(e.r, b.r)).concat([b]);
        }
    }
    return { screen, els, key: screen + '|' + JSON.stringify(els) };
}

/** A drawing surface over a canvas.js Canvas or a record.js Recorder, scaled by k and moved by (ox, oy). */
function surface(cv, k, ox, oy) {
    k = k || 1; ox = ox || 0; oy = oy || 0;
    return {
        k,
        rect: (x, y, w, h, c) => cv.fillRect(ox + x * k, oy + y * k, w * k, h * k, c),
        rr: (x, y, w, h, r, c) => cv.roundRect(ox + x * k, oy + y * k, w * k, h * k, r * k, c),
        srr: (x, y, w, h, r, lw, c) => cv.strokeRoundRect(ox + x * k, oy + y * k, w * k, h * k, r * k, lw * k, c),
        line: (x1, y1, x2, y2, lw, c) => cv.line(ox + x1 * k, oy + y1 * k, ox + x2 * k, oy + y2 * k, lw * k, c),
        text: (s, x, y, size, c, o) => cv.text(String(s), ox + x * k, oy + y * k, size * k, c, Object.assign({ literal: true }, o || {})) / k,
        tw: (s, size, o) => cv.textWidth(String(s), size * k, Object.assign({ literal: true }, o || {})) / k,
    };
}

/** One text in w: smaller down to 70 %, then cut short with an ellipsis. -> { s, size } */
function fitOne(sf, s, size, font, w, spacing) {
    s = String(s || '');
    const o = { font, spacing: spacing || 0 };
    let k = 1;
    while (k > 0.7 && sf.tw(s, size * k, o) > w) k -= 0.05;
    if (sf.tw(s, size * k, o) > w) { while (s.length > 1 && sf.tw(s + '…', size * k, o) > w) s = s.slice(0, -1); s += '…'; }
    return { s, size: size * k };
}
/** A value and its unit in w: both smaller down to 45 %, then the value cut short. -> { v, k } */
function fitPair(sf, value, vSize, vFont, unit, uSize, w) {
    let v = String(value);
    const width = (k) => sf.tw(v, vSize * k, { font: vFont }) + (unit ? sf.tw(' ' + unit, uSize * k, { font: 'label' }) : 0);
    let k = 1;
    while (k > 0.45 && width(k) > w) k -= 0.05;
    if (width(k) > w) { while (v.length > 1 && width(k) > w) v = v.slice(0, -2) + '…'; }
    return { v, k };
}

function paint(sf, m, T) {
    for (const e of m.els) {
        const r = e.r;
        if (e.kind === 'rev') {
            const gap = 4, sw = (r.w - gap * (SEGS - 1)) / SEGS;
            for (let i = 0; i < SEGS; i++) {
                const zone = i >= e.shiftSeg ? 2 : i >= e.warnSeg ? 1 : 0;
                let c = [T.fg, T.revY, T.revR][zone];
                if (e.flash) c = T.revR;
                const lit = i < e.lit && e.on;
                sf.rr(r.x + i * (sw + gap), r.y, sw, r.h, 2, lit ? c : [T.seg, T.revYOff, T.revROff][zone]);
            }
            if (e.coldSeg > 0 && e.coldSeg < SEGS) {
                const x = r.x + e.coldSeg * (sw + gap) - gap / 2;
                sf.rect(x - 1.5, r.y - 1, 3, r.h + 2, T.warn);
            }
        } else if (e.kind === 'text') {
            const x = e.align === 'right' ? r.x + r.w : e.align === 'center' ? r.x + r.w / 2 : r.x;
            sf.text(e.s, x, r.y + r.h - 4, e.size, T[e.color] || T.fg, { font: e.font, align: e.align });
        } else if (e.kind === 'gear') {
            sf.text(e.s, r.x + r.w / 2, r.y + r.h - 8, 136, T.fg, { font: 'gear', align: 'center' });
        } else if (e.kind === 'stat') {
            const right = e.align === 'right', ax = right ? r.x + r.w : r.x, al = right ? 'right' : 'left';
            const lb = fitOne(sf, e.f.label, 15, 'bold', r.w, 1);
            sf.text(lb.s, ax, r.y + 15, lb.size, T.dim, { font: 'bold', align: al, spacing: 1 });
            const p = fitPair(sf, e.f.value, 38, 'num', e.f.unit, 18, r.w);
            const unitW = e.f.unit ? sf.tw(' ' + e.f.unit, 18 * p.k, { font: 'label' }) : 0;
            if (right) {
                if (e.f.unit) sf.text(' ' + e.f.unit, ax, r.y + r.h - 6, 18 * p.k, T.dim, { font: 'label', align: 'right' });
                sf.text(p.v, ax - unitW, r.y + r.h - 6, 38 * p.k, T.fg, { font: 'num', align: 'right' });
            } else {
                const vw = sf.text(p.v, ax, r.y + r.h - 6, 38 * p.k, T.fg, { font: 'num' });
                if (e.f.unit) sf.text(' ' + e.f.unit, ax + vw, r.y + r.h - 6, 18 * p.k, T.dim, { font: 'label' });
            }
        } else if (e.kind === 'line') {
            // right-aligned: value, then its unit and what it is ("412 mi range"); the time only its AM / PM
            const name = e.f.label.toLowerCase();
            const small = Math.round(e.size * 0.55), x = r.x + r.w, base = r.y + r.h - Math.round(e.size * 0.2);
            const tail = fitOne(sf, e.f.key === 'time' ? e.f.unit : e.f.unit ? e.f.unit + ' ' + name : name, small, 'label', r.w * 0.6, 1).s;
            const p = fitPair(sf, e.f.value, e.size, e.size > 30 ? 'light' : 'num', tail, small, r.w);
            const tw = tail ? sf.tw(' ' + tail, small * p.k, { font: 'label' }) : 0;
            if (tail) sf.text(' ' + tail, x, base, small * p.k, T.dim, { font: 'label', align: 'right' });
            sf.text(p.v, x - tw, base, e.size * p.k, T.fg, { font: e.size > 30 ? 'light' : 'num', align: 'right' });
        } else if (e.kind === 'big') {
            const lb = fitOne(sf, e.f.label, 15, 'bold', r.w, 1);
            sf.text(lb.s, r.x, r.y + 16, lb.size, T.dim, { font: 'bold', spacing: 1 });
            const p = fitPair(sf, e.f.value, 62, 'num', e.f.unit, 20, r.w);
            const vw = sf.text(p.v, r.x, r.y + r.h - 10, 62 * p.k, T.fg, { font: 'num' });
            if (e.f.unit) sf.text(' ' + e.f.unit, r.x + vw, r.y + r.h - 10, 20 * p.k, T.dim, { font: 'label' });
        } else if (e.kind === 'note') {
            sf.srr(r.x, r.y, r.w, r.h, 6, 2, T.warn);
            sf.text(e.s, r.x + r.w / 2, r.y + r.h - 11, 17, T.warn, { font: 'bold', align: 'center' });
        } else if (e.kind === 'banner') {
            sf.rr(r.x, r.y, r.w, r.h, 6, e.on ? T.hot : T.warn);
            sf.text(e.s, r.x + r.w / 2, r.y + 31, 22, T.ink, { font: 'bold', align: 'center' });
        } else if (e.kind === 'grid') {
            for (let x = 0; x <= W; x += 46) sf.rect(Math.min(x, W - 1), 0, 1, H, T.dim);
            for (let y = 0; y <= H; y += 40) sf.rect(0, Math.min(y, H - 1), W, 1, T.dim);
            sf.srr(1, 1, W - 2, H - 2, 0, 3, T.acc);
            sf.rect(0, KEEP_FREE_Y, W, 2, T.warn);
            sf.text('KEEP FREE BELOW: BMW SPEED · NAV ARROW', W / 2, KEEP_FREE_Y + 24, 16, T.warn, { font: 'bold', align: 'center' });
            sf.text('APEX HUD AREA ' + W + ' × ' + H, W / 2, 110, 26, T.fg, { font: 'bold', align: 'center' });
            sf.text('Move it in Settings: HUD position, until all four edges show', W / 2, 140, 16, T.dim, { font: 'label', align: 'center' });
            [[8, 20, 'left'], [W - 8, 20, 'right'], [8, H - 8, 'left'], [W - 8, H - 8, 'right']].forEach((c) => sf.text('+', c[0], c[1], 20, T.acc, { font: 'bold', align: c[2] }));
        }
    }
}

module.exports = { W, H, KEEP_FREE_Y, THEMES, themeOf, model, paint, surface, screenFor, gearText, hit };
