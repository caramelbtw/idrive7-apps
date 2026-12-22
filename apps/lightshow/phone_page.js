'use strict';
/**
 * phone_page.js - the page your phone opens from the Custom page's QR code: make a pattern for any of the
 * eight slots and send it to the car, or make a code to keep or share. The LightShow relay serves it
 * (relay/lightshow); `node apps/lightshow/phone_page.js` writes it there as page.html and as
 * docs/lightshow-patterns.html, where it only makes codes (or, inside the interactive preview, talks to the
 * simulated car).
 *
 * Opened from the QR code (https://<relay>/#<box>) it reaches the car through the relay (phone.js):
 *   GET  /box/<box>/state                 -> { ok, online, slots: [{ id, name, code | null }], outputs, done }
 *   POST /box/<box>/send { op, code|slot } -> { ok, id }; the car's answer then shows up in state.done
 */

/** The page, with code.js's source and the built-in patterns (id, name, description, on, step, seq) in it. */
function page(codeSrc, builtins) {
    var data = JSON.stringify(builtins.map(function (p) {
        return { id: p.id, name: p.name, description: p.description, on: p.on, step: p.step, seq: p.seq };
    }));
    return PAGE.replace('/*CODE_JS*/', function () { return codeSrc; }).replace('/*BUILTINS*/null', function () { return data; });
}

var PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>LightShow patterns</title>
<style>
:root {
  color-scheme: dark;
  --bg: #0d0f12; --panel: #15181d; --panel2: #1c2027; --line: #272b33; --fg: #e8eaee; --dim: #8e9199;
  --accent: #81c4ff; --warn: #ffb020; --crit: #ff4040; --ok: #2fd27a;
  --front: #fff6d8; --amber: #ffa31a; --red: #ff2a2a; --white: #f4f7ff;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.45 "Segoe UI", system-ui, -apple-system, Roboto, sans-serif; -webkit-tap-highlight-color: transparent; }
main { max-width: 760px; margin: 0 auto; padding-block: max(14px, env(safe-area-inset-top, 0px)) 40px; padding-left: max(14px, env(safe-area-inset-left, 0px)); padding-right: max(14px, env(safe-area-inset-right, 0px)); }
header { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 4px; }
h1 { font-size: 20px; margin: 0; font-weight: 650; letter-spacing: .2px; }
h2 { font-size: 11.5px; letter-spacing: 1.5px; text-transform: uppercase; color: var(--dim); font-weight: 650; margin: 0 0 10px; }
.chip { font-size: 12px; font-weight: 650; padding: 4px 10px; border-radius: 99px; background: var(--panel2); color: var(--dim); white-space: nowrap; }
.chip.ok { color: #04140b; background: var(--ok); }
.chip.warn { color: #1c1200; background: var(--warn); }
p.sub { margin: 0 0 6px; color: var(--dim); font-size: 13.5px; }
section { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 14px; margin-top: 12px; }
button, input, select { font: inherit; color: var(--fg); }
button { background: var(--panel2); border: 1px solid var(--line); border-radius: 10px; padding: 9px 14px; font-weight: 650; cursor: pointer; touch-action: manipulation; }
button.primary { background: var(--accent); border-color: var(--accent); color: #04121f; }
button.danger { color: var(--crit); }
button:disabled { opacity: .4; cursor: default; }
.tools { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.msg { min-height: 1.4em; margin-top: 8px; font-size: 13.5px; color: var(--dim); }
.msg.warn { color: var(--warn); } .msg.ok { color: var(--ok); } .msg.crit { color: var(--crit); }

#slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
.slot { text-align: left; padding: 9px 11px; position: relative; min-width: 0; }
.slot b { display: block; font-size: 15px; }
.slot span { display: block; color: var(--dim); font-size: 12px; font-weight: 450; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.slot.sel { border-color: var(--accent); background: rgba(129, 196, 255, .1); }
.slot i { position: absolute; top: 8px; right: 9px; font-style: normal; font-size: 10px; letter-spacing: 1.2px; color: var(--accent); font-weight: 700; }
.slot i.edit { color: var(--warn); }

/* the steps: one row per step, one column per lamp */
.seqwrap { overflow-x: auto; }
table.seq { border-collapse: collapse; margin: 0 auto 0 0; }
.seq th { font-size: 9.5px; color: var(--dim); font-weight: 700; padding: 0 0 4px; letter-spacing: .3px; }
.seq td { padding: 1px; }
.seq td.n { font-size: 11px; color: var(--dim); text-align: right; padding-right: 6px; width: 24px; font-variant-numeric: tabular-nums; }
.seq tr.now td.n { color: var(--accent); font-weight: 700; }
.seq tr.now .cell:not(.on) { background: #1b2635; }
.seq { --c: clamp(20px, calc((100vw - 150px) / 11), 28px); }
.cell { width: var(--c); height: var(--c); border-radius: 6px; padding: 0; background: #101318; border: 1px solid #252a31; display: block; }
.cell.on.c-front { background: var(--front); border-color: var(--front); }
.cell.on.c-amber { background: var(--amber); border-color: var(--amber); }
.cell.on.c-red { background: var(--red); border-color: var(--red); }
.cell.on.c-white { background: var(--white); border-color: var(--white); }
.cell.on.c-out { background: var(--accent); border-color: var(--accent); }
.seq th.out { color: var(--accent); cursor: pointer; }
.addout { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; font-size: 13px; color: var(--dim); }
.addout select { background: var(--panel2); border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; max-width: 100%; }
.seq td.gap { width: 6px; }
.del { width: var(--c); height: var(--c); padding: 0; border-radius: 6px; color: var(--dim); font-size: 15px; line-height: 1; margin-left: 4px; }
.legend { font-size: 11.5px; color: var(--dim); margin-top: 8px; }

.row { display: flex; flex-wrap: wrap; gap: 10px 22px; }
label.f { display: flex; flex-direction: column; gap: 2px; font-size: 12.5px; color: var(--dim); min-width: 0; flex: 1 1 200px; }
label.f output { color: var(--fg); font-weight: 650; }
input[type=range] { width: 100%; accent-color: var(--accent); }
.facts { display: flex; flex-wrap: wrap; gap: 4px 18px; font-size: 12.5px; color: var(--dim); margin-top: 8px; }
.facts b { color: var(--fg); font-weight: 650; }

.strip { display: flex; flex-wrap: wrap; gap: 6px; }
.lamp { flex: 0 0 auto; width: 62px; height: 38px; border-radius: 9px; background: #101318; border: 1px solid var(--line); display: flex; align-items: flex-end; justify-content: center; padding-bottom: 3px; font-size: 9px; font-weight: 700; letter-spacing: .5px; color: #555b66; }
.lamp.on { color: #111; }
.lamp.on.c-front { background: var(--front); box-shadow: 0 0 18px 3px rgba(255, 246, 216, .5); }
.lamp.on.c-amber { background: var(--amber); box-shadow: 0 0 18px 3px rgba(255, 163, 26, .5); }
.lamp.on.c-red { background: var(--red); box-shadow: 0 0 18px 3px rgba(255, 42, 42, .55); color: #fff; }
.lamp.on.c-white { background: var(--white); box-shadow: 0 0 18px 3px rgba(244, 247, 255, .5); }
.lamp.on.c-out { background: var(--accent); box-shadow: 0 0 18px 3px rgba(129, 196, 255, .5); }
.lamp.c-out { width: auto; min-width: 62px; padding: 0 6px 3px; }
.grp small { display: block; font-size: 10px; letter-spacing: 1.3px; color: var(--dim); margin: 6px 0 4px; }

.code { font: 700 22px/1.3 ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace; letter-spacing: 1px; word-break: break-all; background: #090b0e; border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; user-select: all; -webkit-user-select: all; }
.code span { margin-right: .45em; }
input.codein { width: 100%; background: #090b0e; border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; font: 700 18px ui-monospace, Menlo, Consolas, monospace; letter-spacing: 1px; text-transform: uppercase; }
.send { width: 100%; padding: 13px; font-size: 16px; margin-top: 10px; }
</style>
</head>
<body>
<main>
<header><h1>LightShow patterns</h1><span class="chip" id="chip">-</span></header>
<p class="sub" id="lead"></p>

<section>
  <h2>Pattern slot</h2>
  <div id="slots"></div>
</section>

<section>
  <h2 id="edTitle">Steps</h2>
  <div class="seqwrap"><table class="seq" id="seq"></table></div>
  <div class="legend">Tap lamps to light them in a step, up to 3 together. A step with none stays dark. Steps play top to bottom, then again. Light functions: PK park, TN turn, CN corner, HI high beam (both), FG front fogs (both), BR brake, RV reverse, RF rear fog. Blue columns are body controller outputs (the Manual page's numbers); tap an empty one's heading to take it away.</div>
  <div class="addout"><span>Output</span><select id="outPick" aria-label="Output to add"></select><button type="button" id="addOut">+ Output column</button></div>
  <div class="tools">
    <button type="button" id="addStep">+ Step</button>
    <button type="button" id="addDark">+ Dark step</button>
    <button type="button" id="twice">Repeat x2</button>
    <button type="button" id="clear" class="danger">Clear</button>
    <button type="button" id="reset">Built-in</button>
  </div>
  <div class="msg" id="msg"></div>
</section>

<section>
  <h2>Timing</h2>
  <div class="row">
    <label class="f">Step <output id="stepO"></output><input type="range" id="step" min="100" max="250" step="10"></label>
    <label class="f">Flash on <output id="onO"></output><input type="range" id="on" min="40" max="230" step="10"></label>
  </div>
  <div class="facts" id="facts"></div>
</section>

<section>
  <h2>Watch it</h2>
  <div class="grp"><small>FRONT</small><div class="strip" id="front"></div></div>
  <div class="grp"><small>REAR</small><div class="strip" id="rear"></div></div>
  <div class="grp" id="outGrp" hidden><small>OUTPUTS</small><div class="strip" id="outs"></div></div>
  <div class="tools">
    <button type="button" class="primary" id="play">Play</button>
    <select id="speed" aria-label="Speed"></select>
    <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--dim)"><input type="checkbox" id="carTime" checked> car timing</label>
  </div>
</section>

<section>
  <h2>Code</h2>
  <div class="code" id="code"></div>
  <div class="tools">
    <button type="button" id="copy">Copy code</button>
  </div>
  <button type="button" class="primary send" id="send">Send to car</button>
  <div class="msg" id="sendMsg"></div>
  <h2 style="margin-top:16px">Have a code?</h2>
  <input class="codein" id="codeIn" placeholder="Type or paste it" autocomplete="off" autocapitalize="characters" spellcheck="false">
  <div class="tools"><button type="button" id="loadCode">Open it</button></div>
  <div class="msg" id="codeMsg"></div>
</section>
</main>

<script>
/*CODE_JS*/
</script>
<script>
(function () {
var C = window.PatternCode, BUILTIN = /*BUILTINS*/null;
var LAMPS = C.LAMPS, REAR = ['brake', 'reverse', 'rearFog'];
var SHORT = { parkL: 'PK', indL: 'TN', cornL: 'CN', high: 'HI', fog: 'FG', cornR: 'CN', indR: 'TN', parkR: 'PK', brake: 'BR', reverse: 'RV', rearFog: 'RF' };
var LL = { parkL: 'PARK L', indL: 'TURN L', cornL: 'CORNER L', high: 'HIGH', fog: 'FOG', cornR: 'CORNER R', indR: 'TURN R', parkR: 'PARK R', brake: 'BRAKE', reverse: 'REVERSE', rearFog: 'REAR FOG' };
var COLOR = { parkL: 'front', indL: 'amber', cornL: 'front', high: 'front', fog: 'front', cornR: 'front', indR: 'amber', parkR: 'front', brake: 'red', reverse: 'white', rearFog: 'red' };
var SPEEDS = [['2x', 0.5], ['1.5x', 0.67], ['1x', 1], ['0.75x', 1.33], ['0.5x', 2]];
var MAX_MS = 500, PAIR_LEAD_MS = 250, TRANSPORT_MS = 200;
function $(id) { return document.getElementById(id); }
function clone(x) { return JSON.parse(JSON.stringify(x)); }

/* ---- lamps: a light function (LAMPS) or a body controller output ('o0B') ---- */
var carOuts = null;           // [{ n, name }] from the car: its outputs and the names given on its Setup page
function isOut(l) { return !!C.outputOf(l); }
function nameOf(l) {
  if (!isOut(l)) return LL[l];
  var n = C.outputOf(l), o = (carOuts || []).filter(function (x) { return x.n === n; })[0];
  return (o && o.name ? o.name + ' (' + l.slice(1) + ')' : 'Output ' + l.slice(1));
}
function shortOf(l) { return isOut(l) ? l.slice(1) : SHORT[l]; }
function colorOf(l) { return isOut(l) ? 'out' : COLOR[l]; }
function byKey(a, b) { return C.lampKey(a) - C.lampKey(b); }
// the editor's columns: every light function, then the outputs this pattern uses or that were added to it
function outCols(e) {
  var outs = (e.outs || []).filter(isOut);
  e.cols.forEach(function (c) { c.forEach(function (l) { if (isOut(l) && outs.indexOf(l) < 0) outs.push(l); }); });
  return outs.sort(byKey);
}

/* ---- how this page reaches the car ---- */
var hash = location.hash.slice(1), mode, box = '';
if (/^[a-z2-7]{26}$/.test(hash) && /^https?:$/.test(location.protocol)) { mode = 'car'; box = hash; }
else if ((hash === 'preview' || window.name === 'lightshow-preview') && window.parent !== window) mode = 'preview';
else mode = 'offline';
var asks = {}, askN = 0;
window.addEventListener('message', function (ev) {
  var m = ev.data;
  if (mode === 'preview' && m && m.lightshowReply && asks[m.id]) { asks[m.id](m.result); delete asks[m.id]; }
  if (mode === 'preview' && m && m.lightshowPoke) refresh();          // the simulated car changed something
});
function api(op, body) {
  if (mode === 'preview') {
    return new Promise(function (resolve) {
      var id = ++askN; asks[id] = resolve;
      window.parent.postMessage({ lightshowAsk: true, id: id, op: op, body: body || null }, '*');
      setTimeout(function () { if (asks[id]) { delete asks[id]; resolve({ ok: false, error: 'The car did not answer' }); } }, 5000);
    });
  }
  // through the relay: the car posts every few seconds, so a request is answered in state.done a little later
  function call(method, op, data) {
    var opt = { method: method, cache: 'no-store' };
    if (data) { opt.headers = { 'Content-Type': 'application/json' }; opt.body = JSON.stringify(data); }
    return fetch('/box/' + box + '/' + op, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return r.ok ? j : { ok: false, error: j.error || 'The relay said ' + r.status }; });
    }).catch(function () { return { ok: false, error: 'No internet on the phone' }; });
  }
  if (op === 'state') {
    return call('GET', 'state').then(function (j) {
      if (!j.ok) return j;
      if (!j.online) return { ok: false, error: 'The car is offline: turn phone access on in LightShow (the car needs internet through your hotspot)' };
      return j;
    });
  }
  return call('POST', 'send', op === 'apply' ? { op: 'apply', code: body.code } : { op: 'remove', slot: body.slot }).then(function (j) {
    if (!j.ok) return j;
    var id = j.id, until = Date.now() + 40000;
    return new Promise(function (resolve) {
      (function look() {
        call('GET', 'state').then(function (s) {
          var d = s.ok && (s.done || []).filter(function (x) { return x.id === id; })[0];
          if (d) return resolve(d.ok ? { ok: true, slot: d.slot, name: d.name } : { ok: false, error: d.error || 'The car did not take it' });
          if (Date.now() > until) return resolve({ ok: false, error: 'The car has not picked it up: is phone access still on, with internet?' });
          setTimeout(look, 1500);
        });
      })();
    });
  });
}

/* ---- state ---- */
// car[id] = the code the car plays in that slot (null: built-in); edits[id] = what this page is editing
var car = {}, edits = {}, cur = BUILTIN[1].id, connected = false;
var STORE = 'lightshow-phone';
try { var saved = JSON.parse(localStorage.getItem(STORE) || '{}'); if (saved.edits) edits = saved.edits; if (saved.cur) cur = saved.cur; } catch (e) { /* no storage */ }
if (!BUILTIN.some(function (p) { return p.id === cur; })) cur = BUILTIN[1].id;
function persist() { try { localStorage.setItem(STORE, JSON.stringify({ edits: edits, cur: cur })); } catch (e) { /* ignore */ } }
function base(id) { return BUILTIN.filter(function (p) { return p.id === id; })[0]; }
function fromSeq(on, step, seq) { return { on: on, step: step, cols: seq.map(function (s) { return s ? [].concat(s) : []; }) }; }
function fromBuiltin(p) { return fromSeq(p.on, p.step, p.seq === 'random' ? ['high', 'brake', 'fog', 'reverse'] : p.seq); }
function fromCode(code) { var d = C.decode(code); return d.ok ? fromSeq(d.on, d.step, d.seq) : null; }
// what the editor shows for a slot: your edit, else what the car plays, else the built-in
function ed(id) { id = id || cur; return edits[id] || (car[id] && fromCode(car[id])) || fromBuiltin(base(id)); }
function seqOf(e) { return e.cols.map(function (c) { return c.length === 0 ? null : c.length === 1 ? c[0] : c.slice(); }); }
function codeOf(id, e) { try { return C.encode({ slot: id, on: e.on, step: e.step, seq: seqOf(e) }); } catch (x) { return null; } }
function change(fn) { var e = clone(ed()); fn(e); edits[cur] = e; persist(); render(); }

/* ---- drawing ---- */
function renderHead() {
  var chip = $('chip');
  if (mode === 'car') { chip.textContent = connected ? 'Connected to the car' : 'Connecting...'; chip.className = 'chip' + (connected ? ' ok' : ' warn'); }
  else if (mode === 'preview') { chip.textContent = 'Simulated car'; chip.className = 'chip ok'; }
  else { chip.textContent = 'Not connected'; chip.className = 'chip'; }
  $('lead').textContent = mode === 'offline'
    ? 'Makes a code for one of LightShow\'s eight pattern slots. To send it straight to the car, scan the QR code on the app\'s Custom page, or type the code there with ENTER CODE.'
    : 'Pick a slot, change its steps and timing, watch it below, then Send to car. The car keeps it until you put the built-in back.';
}
function renderSlots() {
  var box = $('slots');
  box.innerHTML = '';
  BUILTIN.forEach(function (p) {
    var b = document.createElement('button'), mine = !!car[p.id], edited = !!edits[p.id] && codeOf(p.id, edits[p.id]) !== car[p.id];
    b.type = 'button';
    b.className = 'slot' + (p.id === cur ? ' sel' : '');
    b.innerHTML = '<i></i><b></b><span></span>';
    b.querySelector('b').textContent = mine ? 'My ' + p.name : p.name;
    b.querySelector('span').textContent = edited ? 'Changed, not sent' : mine ? 'Yours on the car' : p.description;
    var tag = b.querySelector('i');
    tag.textContent = edited ? 'EDIT' : mine ? 'MINE' : '';
    if (edited) tag.className = 'edit';
    b.onclick = function () { stopPlay(); cur = p.id; persist(); render(); };
    box.appendChild(b);
  });
}
function renderSeq(e) {
  var t = $('seq');
  t.innerHTML = '';
  var outs = outCols(e), cols = LAMPS.concat(outs);
  function gapBefore(l) { return l === REAR[0] || l === outs[0]; }
  var hr = t.insertRow(), th0 = document.createElement('th'); hr.appendChild(th0);
  cols.forEach(function (l) {
    if (gapBefore(l)) { var g = document.createElement('th'); hr.appendChild(g); }
    var th = document.createElement('th'); th.textContent = shortOf(l); th.title = nameOf(l); hr.appendChild(th);
    if (isOut(l)) {
      th.className = 'out';
      th.onclick = function () {
        if (e.cols.some(function (c) { return c.indexOf(l) >= 0; })) { say(nameOf(l) + ' is in a step: take it out of the steps first.', 'warn'); return; }
        change(function (x) { x.outs = outCols(x).filter(function (o) { return o !== l; }); });
      };
    }
  });
  e.cols.forEach(function (c, i) {
    var tr = t.insertRow();
    tr.dataset.step = i;
    if (i === nowStep) tr.className = 'now';
    var n = tr.insertCell(); n.className = 'n'; n.textContent = i + 1;
    cols.forEach(function (l) {
      if (gapBefore(l)) tr.insertCell().className = 'gap';
      var td = tr.insertCell(), b = document.createElement('button'), on = c.indexOf(l) >= 0;
      b.type = 'button'; b.className = 'cell c-' + colorOf(l) + (on ? ' on' : '');
      b.setAttribute('aria-label', nameOf(l) + ', step ' + (i + 1)); b.setAttribute('aria-pressed', on);
      b.onclick = function () {
        if (!on && c.length >= C.MAX_TOGETHER) { say('At most ' + C.MAX_TOGETHER + ' lamps in one step: the car takes one command at a time.', 'warn'); return; }
        change(function (x) {
          var k = x.cols[i].indexOf(l);
          x.outs = outCols(x);                 // an output column stays when its last lamp is taken out
          if (k >= 0) x.cols[i].splice(k, 1); else x.cols[i].push(l);
          x.cols[i].sort(byKey);
        });
      };
      td.appendChild(b);
    });
    var dt = tr.insertCell(), del = document.createElement('button');
    del.type = 'button'; del.className = 'del'; del.textContent = '×'; del.setAttribute('aria-label', 'Remove step ' + (i + 1));
    del.disabled = e.cols.length <= 1;
    del.onclick = function () { change(function (x) { x.cols.splice(i, 1); }); };
    dt.appendChild(del);
  });
}
function timing(on, step, k) {
  var st = Math.min(MAX_MS, Math.round(step * k)), o = Math.round(on * k / 10) * 10;
  return { on: Math.max(C.ON_MIN, Math.min(o, MAX_MS, st - 20)), step: st };
}
function renderTiming(e) {
  $('step').value = e.step; $('stepO').textContent = e.step + ' ms';
  $('on').max = e.step - 20; $('on').value = e.on; $('onO').textContent = e.on + ' ms';
  var groups = e.cols.map(function (c) { return c.length; });
  var longest = Math.min(MAX_MS, e.on + (Math.max.apply(null, [1].concat(groups)) - 1) * PAIR_LEAD_MS);
  // each lamp is one command (~200 ms); an output also waits its flash time and takes one more to hand it back
  var pass = e.cols.reduce(function (t, c) {
    var o = c.filter(isOut).length;
    return t + Math.max(e.step, c.length * TRANSPORT_MS + (o ? e.on + o * TRANSPORT_MS : 0));
  }, 0);
  var used = {}; e.cols.forEach(function (c) { c.forEach(function (l) { used[l] = 1; }); });
  $('facts').innerHTML = '';
  var outsUsed = Object.keys(used).filter(isOut).length;
  [['Steps', e.cols.length + ' of ' + C.MAX_STEPS], ['Lamps', Object.keys(used).length + (outsUsed ? ' (' + outsUsed + (outsUsed === 1 ? ' output)' : ' outputs)') : '')],['Longest flash', longest + ' ms'], ['One pass on the car', (pass / 1000).toFixed(1) + ' s']].forEach(function (f) {
    var s = document.createElement('span'); s.textContent = f[0] + ': '; var b = document.createElement('b'); b.textContent = f[1]; s.appendChild(b); $('facts').appendChild(s);
  });
}
function renderCode(e) {
  var code = codeOf(cur, e), box = $('code');
  box.innerHTML = '';
  if (!code) { box.textContent = '-'; }
  else for (var i = 0; i < code.length; i += 4) { var s = document.createElement('span'); s.textContent = code.slice(i, i + 4); box.appendChild(s); }
  var sendable = mode !== 'offline' && code && (mode === 'preview' || connected);
  $('send').hidden = mode === 'offline';
  $('send').disabled = !sendable || code === car[cur];
  $('send').textContent = code && code === car[cur] ? 'On the car' : 'Send to car';
  $('copy').disabled = !code;
  $('reset').textContent = car[cur] ? 'Built-in back on car' : 'Built-in';
}
function say(s, cls) { $('msg').className = 'msg ' + (cls || ''); $('msg').textContent = s; }
function render() {
  var e = ed();
  renderHead(); renderSlots(); renderSeq(e); renderTiming(e); renderCode(e); renderOuts(e);
  $('edTitle').textContent = 'Steps - ' + (car[cur] ? 'My ' : '') + base(cur).name + (base(cur).seq === 'random' ? ' (random on the car until you send one)' : '');
  var lamps = e.cols.some(function (c) { return c.length; });
  if (!lamps) say('No lamps yet: tap some in the steps above.', 'warn');
  else if (!/At most/.test($('msg').textContent)) say('');
}

/* ---- the simulated car ---- */
var lampEl = {}, offAt = {};
function lampOf(l) {
  if (!lampEl[l]) { var d = document.createElement('div'); d.className = 'lamp c-' + colorOf(l); lampEl[l] = d; }
  lampEl[l].textContent = isOut(l) ? nameOf(l) : LL[l];
  return lampEl[l];
}
LAMPS.forEach(function (l) { $(REAR.indexOf(l) >= 0 ? 'rear' : 'front').appendChild(lampOf(l)); });
// the outputs strip: this pattern's output columns
function renderOuts(e) {
  var outs = outCols(e), box = $('outs');
  box.innerHTML = '';
  outs.forEach(function (l) { box.appendChild(lampOf(l)); });
  $('outGrp').hidden = !outs.length;
}
function renderPicker() {
  var pick = $('outPick'), was = pick.value, list = carOuts && carOuts.length ? carOuts : null;
  pick.innerHTML = '';
  var nums = list ? list.map(function (o) { return o.n; }) : [];
  if (!list) for (var n = 1; n <= C.MAX_OUTPUT; n++) nums.push(n);
  nums.forEach(function (n) {
    var l = C.outputLamp(n), o = document.createElement('option');
    o.value = l; o.textContent = nameOf(l);
    pick.appendChild(o);
  });
  if (was) pick.value = was;
}
function light(l, ms) {
  lampOf(l).classList.add('on');
  var until = performance.now() + ms; offAt[l] = until;
  setTimeout(function () { if (offAt[l] === until) lampEl[l].classList.remove('on'); }, ms);
}
SPEEDS.forEach(function (s) { var o = document.createElement('option'); o.value = s[1]; o.textContent = s[0]; if (s[1] === 1) o.selected = true; $('speed').appendChild(o); });
var gen = 0, playing = false, nowStep = -1;
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function markStep(i) {
  nowStep = i;
  Array.prototype.forEach.call(document.querySelectorAll('#seq tr[data-step]'), function (tr) { tr.classList.toggle('now', Number(tr.dataset.step) === i); });
}
async function run(g) {
  for (var i = 0; g === gen; i++) {
    var e = ed(), col = i % e.cols.length, c = e.cols[col];
    markStep(col);
    var tm = timing(e.on, e.step, Number($('speed').value)), at = performance.now(), real = $('carTime').checked;
    for (var k = 0; k < c.length && g === gen; k++) {
      if (real) await sleep(150 + Math.random() * 100);
      if (g !== gen) break;
      // a light function goes out by itself; an output is handed back after its flash time (one more command)
      light(c[k], isOut(c[k]) ? tm.on + (real ? TRANSPORT_MS : 0) : Math.min(MAX_MS, tm.on + (real ? (c.length - 1 - k) * PAIR_LEAD_MS : 0)));
    }
    var o = c.filter(isOut).length;
    if (o && real && g === gen) await sleep(tm.on + o * TRANSPORT_MS);
    var left = tm.step - (performance.now() - at);
    if (left > 0 && g === gen) await sleep(left);
  }
}
function stopPlay() {
  if (!playing) return;
  playing = false; gen++; $('play').textContent = 'Play';
  Object.keys(lampEl).forEach(function (l) { offAt[l] = 0; lampEl[l].classList.remove('on'); });
  markStep(-1);
}
$('play').onclick = function () { if (playing) stopPlay(); else { playing = true; $('play').textContent = 'Stop'; run(++gen); } };

/* ---- controls ---- */
$('step').oninput = function () { change(function (e) { e.step = Number($('step').value); e.on = Math.min(e.on, e.step - 20); }); };
$('on').oninput = function () { change(function (e) { e.on = Number($('on').value); }); };
function full() { if (ed().cols.length < C.MAX_STEPS) return false; say('At most ' + C.MAX_STEPS + ' steps.', 'warn'); return true; }
$('addStep').onclick = function () { if (!full()) change(function (e) { e.cols.push(e.cols[e.cols.length - 1].length ? e.cols[e.cols.length - 1].slice() : ['high']); }); };
$('addDark').onclick = function () { if (!full()) change(function (e) { e.cols.push([]); }); };
$('twice').onclick = function () {
  if (ed().cols.length * 2 > C.MAX_STEPS) { say('Twice would be over ' + C.MAX_STEPS + ' steps.', 'warn'); return; }
  change(function (e) { e.cols = e.cols.concat(clone(e.cols)); });
};
$('clear').onclick = function () { change(function (e) { e.outs = outCols(e); e.cols = [[]]; }); };
$('addOut').onclick = function () {
  var l = $('outPick').value;
  if (!isOut(l)) return;
  if (outCols(ed()).indexOf(l) >= 0) { say(nameOf(l) + ' is already a column.', 'warn'); return; }
  change(function (e) { e.outs = outCols(e).concat([l]).sort(byKey); });
};
$('reset').onclick = async function () {
  stopPlay(); delete edits[cur]; persist();
  if (car[cur] && mode !== 'offline') {
    var r = await api('remove', { slot: cur });
    sendSay(r.ok ? base(cur).name + ' is the built-in again on the car.' : r.error, r.ok ? 'ok' : 'crit');
    await refresh();
  }
  render();
};
function sendSay(s, cls) { $('sendMsg').className = 'msg ' + (cls || ''); $('sendMsg').textContent = s; }
$('send').onclick = async function () {
  var code = codeOf(cur, ed());
  if (!code) return;
  $('send').disabled = true; sendSay('Sending...');
  var r = await api('apply', { code: code });
  if (r.ok) { delete edits[cur]; persist(); sendSay('On the car: ' + r.name + ' plays it now. Pick it on the Strobe page.', 'ok'); }
  else sendSay(r.error || 'The car did not take it', 'crit');
  await refresh();
};
$('copy').onclick = async function () {
  var code = codeOf(cur, ed());
  try { await navigator.clipboard.writeText(code); sendSay('Code copied.', 'ok'); }
  catch (e) { var r = document.createRange(); r.selectNodeContents($('code')); var s = getSelection(); s.removeAllRanges(); s.addRange(r); sendSay('Copy was blocked: the code is selected, copy it from there.', 'warn'); }
};
$('loadCode').onclick = function () {
  var d = C.decode($('codeIn').value);
  var cm = $('codeMsg');
  if (!d.ok) { cm.className = 'msg crit'; cm.textContent = d.short ? 'That code is too short.' : 'Check the code: ' + d.error + '.'; return; }
  stopPlay();
  cur = d.slot; edits[cur] = fromSeq(d.on, d.step, d.seq); persist(); render();
  cm.className = 'msg ok';
  cm.textContent = 'Opened in ' + base(cur).name + (mode === 'offline' ? '.' : ': Send to car to play it there.');
  $('codeIn').value = '';
};

async function refresh() {
  if (mode === 'offline') return;
  var r = await api('state');
  if (r && Array.isArray(r.slots)) {
    connected = true; car = {};
    r.slots.forEach(function (s) { if (s.code) car[s.id] = s.code; });
    if (Array.isArray(r.outputs)) { carOuts = r.outputs; renderPicker(); }
    Object.keys(edits).forEach(function (id) { if (codeOf(id, edits[id]) === car[id]) delete edits[id]; });
  } else if (mode === 'car') { connected = false; sendSay(r.error || 'No answer from the car', 'crit'); }
  render();
}
renderPicker();
render();
refresh();
if (mode !== 'offline') setInterval(function () { if (!document.hidden) refresh(); }, mode === 'car' ? 10000 : 15000);
})();
</script>
</body>
</html>
`;

module.exports = { page: page };

// node apps/lightshow/phone_page.js: writes docs/lightshow-patterns.html, the same page for browsers away from the car
if (require.main === module) {
    var fs = require('fs'), path = require('path');
    var S = require('./strobe');
    var html = page(fs.readFileSync(path.join(__dirname, 'code.js'), 'utf8'), S.BUILTIN)
        .replace('<title>LightShow patterns</title>', '<title>LightShow patterns</title>\n<!-- written by apps/lightshow/phone_page.js: change that file, then run it again -->');
    [path.join(__dirname, '..', '..', 'docs', 'lightshow-patterns.html'), path.join(__dirname, '..', '..', 'relay', 'lightshow', 'page.html')].forEach(function (out) {
        fs.writeFileSync(out, html);
        console.log('wrote ' + out + ' (' + html.length + ' bytes)');
    });
}
