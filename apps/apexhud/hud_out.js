'use strict';
/**
 * hud_out.js - puts the HUD frame on the windshield through the cluster-render service.
 *
 * The client (cluster_render_client.js, MPL-2.0, Robert Nisipeanu) ships in this app's folder; the
 * cluster-render service itself is installed on the head unit separately (it comes with Waze on the
 * cluster, or through mgu-deploy). Without it the app still runs and shows the HUD on the head unit's
 * screen only (status says why).
 *
 * One image layer on target 'hud', klass 'content', never 'exclusive' (that would hide the Android Auto /
 * CarPlay picture under it). Only what changed is sent: the frame is compared with the last one in tiles,
 * and changed tiles go as rects (whole image when most of it changed). The service itself gives the HUD to
 * BMW's media and list pop-ups and takes it back after (its hud_yield_slots).
 *
 *   const out = new HudOut(ctx, log);
 *   out.place(x, y)          where the layer sits on the HUD's 800 x 480
 *   out.push(rgba)           a W x H RGBA frame (Uint8Array or Buffer), sends what changed
 *   out.show(on)             layer visible or not
 *   out.status               text for the head unit's page
 */
const fs = require('fs');
const { HudClaim } = require('./kit/hud_claim');

const TILE_W = 46, TILE_H = 40;          // 12 x 7 tiles over 552 x 280
const MAX_RECTS = 16;

let ClusterRender = null, loadError = '';
let DEFAULT_PATH = '/dev/shm/cluster-render/render.sock';
try {
    const m = require('./cluster_render_client');
    ClusterRender = m.ClusterRender;
    if (m.DEFAULT_PATH) DEFAULT_PATH = m.DEFAULT_PATH;
} catch (e) { loadError = String(e && e.message || e); }

/** The client copies from its argument with Buffer#copy: a plain Uint8Array has no copy(). Same memory, no copy here. */
function asBuffer(px) {
    return Buffer.isBuffer(px) ? px : Buffer.from(px.buffer, px.byteOffset, px.byteLength);
}

class HudOut {
    constructor(ctx, log, w, h) {
        this.log = log; this.w = w; this.h = h;
        this.ref = 0; this.cr = null; this.prev = null; this.visible = true;
        this.state = ''; this.target = ''; this.sentBytes = 0; this.frames = 0;
        this.claim = null;
        try { this.claim = new HudClaim(ctx.spec.id, log); } catch (e) { log.warn('hud claim: ' + e); }
        if (!ClusterRender) { this.status = 'HUD client missing from the app (' + loadError + ')'; log.warn('hud: ' + loadError); return; }
        const cfg = ctx.spec.config || {};
        const sock = process.env.HUD_CLUSTER_SOCKET || cfg.socketPath;
        this.area = cfg.hudArea || [124, 100, w, h];
        this.sock = sock || DEFAULT_PATH;
        this.status = this.serviceThere() ? 'Connecting to cluster-render...' : 'cluster-render is not installed or not running';
        const cr = this.cr = new ClusterRender(ctx.spec.id, sock || undefined);
        cr.on('ready', () => { this.status = 'Connected (' + cr.backend + ')'; this.prev = null; log.info('hud: connected, targets ' + JSON.stringify(cr.targets)); });
        cr.on('disconnected', () => {
            this.status = this.serviceThere() ? 'cluster-render went away, retrying' : 'cluster-render is not installed or not running';
        });
        cr.on('layer', (ref, state, reason) => { if (ref === this.ref) { this.state = state; log.info('hud layer ' + state + (reason ? ' (' + reason + ')' : '')); } });
        cr.on('target', (t, state, holder, reason) => { if (t === 'hud') { this.target = state + (holder ? ' behind ' + holder : ''); log.info('hud target ' + this.target + (reason ? ' (' + reason + ')' : '')); } });
        cr.on('refused', (op, ref, reason) => { this.status = 'Refused: ' + op + ' ' + (reason || ''); log.warn('hud refused ' + op + ' ' + ref + ': ' + reason); });
        cr.on('budget', (cap, max, reason) => log.info('hud budget ' + cap + ' of ' + max + ' KB/s' + (reason ? ' (' + reason + ')' : '')));
        cr.connect();
        this.ref = cr.image({ target: 'hud', klass: 'content', z: 0, x: this.area[0], y: this.area[1], w, h, iw: w, ih: h, visible: true });
        if (!this.ref) this.status = 'cluster-render refused the HUD layer';
    }

    get connected() { return !!(this.cr && this.cr.ready && this.ref); }

    /** The service's socket file exists (EVAHUD's check: without it the client only retries forever). */
    serviceThere() { try { fs.statSync(this.sock); return true; } catch (e) { return false; } }

    place(x, y) { if (this.cr && this.ref) this.cr.set(this.ref, { x, y }); }

    show(on) {
        on = !!on;
        if (this.claim) try { this.claim.hold(on); } catch (e) { /* tmpfs not writable */ }
        if (on === this.visible) return;
        this.visible = on;
        if (this.cr && this.ref) this.cr.set(this.ref, { visible: on });
    }

    /** Another app (e.g. a lap timer) holds the HUD now: this one stays off meanwhile. */
    othersHolding(id) { try { return HudClaim.others(id).length > 0; } catch (e) { return false; } }

    push(px) {
        if (!this.cr || !this.ref) return;
        const rects = this.prev ? diff(this.prev, px, this.w, this.h) : null;
        if (rects && !rects.length) return;
        let ok;
        if (!rects || rects.length > MAX_RECTS) {
            ok = this.cr.pixels(this.ref, null, asBuffer(px));
            this.sentBytes += px.length;
        } else {
            const buf = pack(px, this.w, rects);
            ok = this.cr.pixels(this.ref, rects, buf);
            this.sentBytes += buf.length;
        }
        if (!ok) { this.status = 'HUD client refused the frame (size ' + px.length + ')'; this.prev = null; return; }
        this.frames++;
        this.prev = Uint8Array.from(px);
    }
}

/** Changed tiles, joined along each tile row into rects. [] = nothing changed. */
function diff(a, b, w, h) {
    const rects = [];
    for (let ty = 0; ty < h; ty += TILE_H) {
        const th = Math.min(TILE_H, h - ty);
        let run = null;
        for (let tx = 0; tx < w; tx += TILE_W) {
            const tw = Math.min(TILE_W, w - tx);
            if (tileDiffers(a, b, w, tx, ty, tw, th)) {
                if (run) run.w += tw; else run = { x: tx, y: ty, w: tw, h: th };
            } else if (run) { rects.push(run); run = null; }
        }
        if (run) rects.push(run);
    }
    return rects;
}
function tileDiffers(a, b, w, x, y, tw, th) {
    for (let j = y; j < y + th; j++) {
        let i = (j * w + x) * 4;
        const end = i + tw * 4;
        for (; i < end; i++) if (a[i] !== b[i]) return true;
    }
    return false;
}
/** The rects' rows, one rect after another (what ClusterRender.pixels wants with rects). */
function pack(px, w, rects) {
    let n = 0;
    rects.forEach((r) => { n += r.w * r.h * 4; });
    const out = Buffer.alloc(n);
    let o = 0;
    for (const r of rects) {
        for (let j = r.y; j < r.y + r.h; j++) {
            const s = (j * w + r.x) * 4;
            out.set(px.subarray(s, s + r.w * 4), o);
            o += r.w * 4;
        }
    }
    return out;
}

module.exports = { HudOut, diff, pack, asBuffer };
