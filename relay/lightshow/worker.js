/**
 * LightShow relay - a Cloudflare Worker that passes pattern codes from a phone to the car.
 *
 * The head unit lets nothing connect in to an app, so the phone and the car both connect out to here:
 *
 *   GET  /                    the pattern page (page.html, written by apps/lightshow/phone_page.js)
 *   POST /box/<box>/car       the car, while phone access is on:
 *                               { slots, outputs, done: [{ id, ok, slot, name, error }] }  or  { off: true }
 *                             -> { ok, phone, inbox: [{ id, op: 'apply', code } | { id, op: 'remove', slot }] }
 *                             (phone: the page asked lately, so the car posts every 3 s instead of 15 s)
 *   GET  /box/<box>/state     the phone: { ok, online, slots, outputs, done }
 *   POST /box/<box>/send      the phone: { op: 'apply', code } | { op: 'remove', slot }  -> { ok, id }
 *
 * <box> is 26 characters of a-z and 2-7 that the car makes (130 random bits) and shows in its QR code.
 * Each box is one Durable Object (strongly consistent, unlike KV); it forgets everything a day after
 * the car last posted. It keeps nothing about the car but its pattern slots and output names, and logs
 * nothing of its own.
 */
import PAGE from './page.html';

const BOX_RE = /^\/box\/([a-z2-7]{26})\/(car|state|send)$/;
const CODE_RE = /^[0-9A-Z]{8,80}$/;
const SLOT_RE = /^[a-z0-9_-]{1,24}$/;
const CAR_BYTES = 16 * 1024, SEND_BYTES = 1024;
const ONLINE_MS = 40000;          // the car posts at least every 15 s: quiet this long, it is off
const PHONE_MS = 30000;           // the page asked within this: the car goes fast
const QUEUE_MAX = 10, DONE_MAX = 20;
const FORGET_MS = 24 * 3600 * 1000;

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
};
const json = (status, v) => new Response(JSON.stringify(v), { status, headers: JSON_HEADERS });

async function body(req, max) {
  const text = await req.text();
  if (text.length > max) return { error: 'too big' };
  try { return { v: JSON.parse(text) }; } catch (e) { return { error: 'bad JSON' }; }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { ok: false, error: 'GET only' });
      return new Response(PAGE, { headers: PAGE_HEADERS });
    }
    const m = BOX_RE.exec(url.pathname);
    if (!m) return json(404, { ok: false, error: 'not found' });
    const want = m[2] === 'state' ? 'GET' : 'POST';
    if (req.method !== want) return json(405, { ok: false, error: want + ' only' });
    const stub = env.BOX.get(env.BOX.idFromName(m[1]));
    return stub.fetch('https://box/' + m[2], { method: want, body: want === 'POST' ? await req.text() : undefined });
  },
};

/** One car's mailbox. Storage: state { slots, outputs, at }, queue [..], done [..], phoneAt. */
export class Box {
  constructor(ctx) { this.st = ctx.storage; }

  async fetch(req) {
    const op = new URL(req.url).pathname.slice(1);
    if (op === 'car') return this.car(req);
    if (op === 'state') return this.state();
    return this.send(req);
  }

  async car(req) {
    const b = await body(req, CAR_BYTES);
    if (b.error) return json(400, { ok: false, error: b.error });
    const v = b.v || {};
    await this.st.setAlarm(Date.now() + FORGET_MS);
    if (v.off) {
      const s = (await this.st.get('state')) || {};
      await this.st.put('state', Object.assign(s, { at: 0 }));
      await this.st.delete('queue');
      return json(200, { ok: true, phone: false, inbox: [] });
    }
    const slots = Array.isArray(v.slots) ? v.slots.slice(0, 16).map((s) => ({
      id: String(s && s.id || '').slice(0, 24), name: String(s && s.name || '').slice(0, 40),
      code: s && CODE_RE.test(s.code) ? s.code : null,
    })) : [];
    const outputs = Array.isArray(v.outputs) ? v.outputs.slice(0, 256).map((o) => ({
      n: Number(o && o.n) | 0, name: String(o && o.name || '').slice(0, 40),
    })) : [];
    const doneNow = Array.isArray(v.done) ? v.done.slice(0, DONE_MAX).map((d) => ({
      id: String(d && d.id || '').slice(0, 16), ok: !!(d && d.ok), slot: d && d.slot ? String(d.slot).slice(0, 24) : null,
      name: d && d.name ? String(d.name).slice(0, 40) : null, error: d && d.error ? String(d.error).slice(0, 120) : null,
    })) : [];
    const done = doneNow.concat((await this.st.get('done')) || []).slice(0, DONE_MAX);
    const inbox = (await this.st.get('queue')) || [];
    const phone = Date.now() - ((await this.st.get('phoneAt')) || 0) < PHONE_MS;
    await this.st.put({ state: { slots, outputs, at: Date.now() }, done, queue: [] });
    return json(200, { ok: true, phone, inbox });
  }

  async state() {
    const s = await this.st.get('state');
    if (!s) return json(404, { ok: false, error: 'This QR code is not in use: turn phone access on in LightShow and scan it again' });
    await this.st.put('phoneAt', Date.now());
    const online = Date.now() - s.at < ONLINE_MS;
    return json(200, { ok: true, online, slots: s.slots, outputs: s.outputs, done: (await this.st.get('done')) || [] });
  }

  async send(req) {
    const s = await this.st.get('state');
    if (!s || Date.now() - s.at >= ONLINE_MS) return json(409, { ok: false, error: 'The car is not online: turn phone access on in LightShow' });
    const b = await body(req, SEND_BYTES);
    if (b.error) return json(400, { ok: false, error: b.error });
    const v = b.v || {};
    let m;
    if (v.op === 'apply' && CODE_RE.test(v.code)) m = { op: 'apply', code: v.code };
    else if (v.op === 'remove' && SLOT_RE.test(v.slot)) m = { op: 'remove', slot: v.slot };
    else return json(400, { ok: false, error: 'not a LightShow request' });
    const queue = (await this.st.get('queue')) || [];
    if (queue.length >= QUEUE_MAX) return json(429, { ok: false, error: 'Too many waiting for the car: try again in a few seconds' });
    m.id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    queue.push(m);
    await this.st.put({ queue, phoneAt: Date.now() });
    return json(200, { ok: true, id: m.id });
  }

  async alarm() { await this.st.deleteAll(); }
}
