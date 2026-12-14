'use strict';
/**
 * code.js - pattern codes: a pattern of your own as capital letters and digits, typed on the Custom page
 * (docs/lightshow-patterns.html makes them). The same code is copied, unchanged, into that page: keep both in step.
 *
 * A code is 32 symbols (0-9, A-Z without I L O U, which read like 1 1 0 V), 5 bits each, most significant first:
 *   2 bits  format (1)
 *   3 bits  slot: the built-in pattern it takes the place of (SLOTS)
 *   4 bits  step time: 100 + 10 n ms
 *   5 bits  flash on: 40 + 10 n ms (at most step - 20)
 *   4 bits  steps - 1 (1 to 16 steps)
 *   each step: 2 bits lamp count (0 = dark, up to 3), then 4 bits per lamp (LAMPS), in LAMPS order
 * padded with 0 bits to a whole symbol, then 2 check symbols (any one wrong or two swapped symbols fail).
 */
(function (root) {
    var ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    // fixed by the format: never reorder these, new ones only at the end
    var SLOTS = ['whiteout', 'pursuit', 'crossfire', 'pingpong', 'thunder', 'afterburner', 'orbit', 'chaos'];
    var LAMPS = ['parkL', 'indL', 'cornL', 'high', 'fog', 'cornR', 'indR', 'parkR', 'brake', 'reverse', 'rearFog'];
    var FORMAT = 1, MAX_STEPS = 16, MAX_TOGETHER = 3;
    var STEP_MIN = 100, STEP_MAX = 250, ON_MIN = 40;

    function check(vals) {
        var h = 0;
        for (var i = 0; i < vals.length; i++) h = (h * 33 + vals[i] + 1) % 1021;
        return [h >> 5, h & 31];
    }

    /** Typed text -> the code's symbols: capitals, O read as 0, I and L as 1, anything else dropped. */
    function clean(s) {
        return String(s || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '').replace(/U/g, 'V');
    }

    /** {slot, step, on, seq} -> code, or throws with what is wrong. seq: lamp | [lamps] | null per step. */
    function encode(p) {
        var slot = SLOTS.indexOf(p.slot);
        if (slot < 0) throw new Error('no slot "' + p.slot + '"');
        var seq = p.seq;
        if (!Array.isArray(seq) || !seq.length || seq.length > MAX_STEPS) throw new Error('1 to ' + MAX_STEPS + ' steps');
        var step = Math.round(p.step / 10) * 10, on = Math.round(p.on / 10) * 10;
        if (!(step >= STEP_MIN && step <= STEP_MAX)) throw new Error('step ' + STEP_MIN + ' to ' + STEP_MAX + ' ms');
        if (!(on >= ON_MIN && on <= step - 20)) throw new Error('flash on ' + ON_MIN + ' ms to step - 20');
        var bits = [];
        function put(v, n) { for (var k = n - 1; k >= 0; k--) bits.push((v >> k) & 1); }
        put(FORMAT, 2); put(slot, 3); put((step - STEP_MIN) / 10, 4); put((on - ON_MIN) / 10, 5); put(seq.length - 1, 4);
        var lit = false;
        seq.forEach(function (s, i) {
            var group = s == null ? [] : Array.isArray(s) ? s : [s];
            var idx = group.map(function (l) { return LAMPS.indexOf(l); }).sort(function (a, b) { return a - b; });
            if (idx.length > MAX_TOGETHER) throw new Error('step ' + (i + 1) + ': at most ' + MAX_TOGETHER + ' lamps');
            idx.forEach(function (v, k) {
                if (v < 0) throw new Error('step ' + (i + 1) + ': no lamp "' + group[k] + '"');
                if (k && idx[k - 1] === v) throw new Error('step ' + (i + 1) + ': a lamp twice');
            });
            put(idx.length, 2);
            idx.forEach(function (v) { put(v, 4); });
            if (idx.length) lit = true;
        });
        if (!lit) throw new Error('no lamps');
        while (bits.length % 5) bits.push(0);
        var vals = [];
        for (var b = 0; b < bits.length; b += 5) vals.push(bits[b] << 4 | bits[b + 1] << 3 | bits[b + 2] << 2 | bits[b + 3] << 1 | bits[b + 4]);
        return vals.concat(check(vals)).map(function (v) { return ALPHABET[v]; }).join('');
    }

    /**
     * code -> {ok: true, code, slot, step, on, seq} or {ok: false, short: true while it could still be
     * the start of a code, error}.
     */
    function decode(text) {
        var code = clean(text);
        if (!code) return { ok: false, short: true, error: 'no code yet' };
        var vals = code.split('').map(function (c) { return ALPHABET.indexOf(c); });
        var bits = [];
        vals.forEach(function (v) { for (var k = 4; k >= 0; k--) bits.push((v >> k) & 1); });
        var pos = 0;
        function get(n) { var v = 0; for (var k = 0; k < n; k++) v = v * 2 + (bits[pos++] || 0); return v; }
        function need(n) { return pos + n <= bits.length - 10; }       // the last 2 symbols are the check
        if (!need(18)) return { ok: false, short: true, error: 'too short' };
        var format = get(2), slot = get(3), step = STEP_MIN + 10 * get(4), on = ON_MIN + 10 * get(5), n = get(4) + 1;
        if (format !== FORMAT) return { ok: false, error: 'not a LightShow code' };
        var seq = [];
        for (var i = 0; i < n; i++) {
            if (!need(2)) return { ok: false, short: true, error: 'too short' };
            var c = get(2), group = [];
            if (!need(4 * c)) return { ok: false, short: true, error: 'too short' };
            for (var k = 0; k < c; k++) group.push(get(4));
            for (k = 0; k < c; k++) if (group[k] >= LAMPS.length || (k && group[k] <= group[k - 1])) return { ok: false, error: 'not a valid code' };
            seq.push(c === 0 ? null : c === 1 ? LAMPS[group[0]] : group.map(function (v) { return LAMPS[v]; }));
        }
        var payload = Math.ceil(pos / 5);
        if (vals.length < payload + 2) return { ok: false, short: true, error: 'too short' };
        if (vals.length > payload + 2) return { ok: false, error: 'one character too many' };
        var sum = check(vals.slice(0, payload));
        if (sum[0] !== vals[payload] || sum[1] !== vals[payload + 1]) return { ok: false, error: 'a character is wrong' };
        while (pos < payload * 5) if (bits[pos++]) return { ok: false, error: 'not a valid code' };
        if (on > step - 20) return { ok: false, error: 'not a valid code (timing)' };
        if (!seq.some(function (s) { return s; })) return { ok: false, error: 'not a valid code (no lamps)' };
        return { ok: true, code: code, slot: SLOTS[slot], step: step, on: on, seq: seq };
    }

    var api = { ALPHABET: ALPHABET, SLOTS: SLOTS, LAMPS: LAMPS, MAX_STEPS: MAX_STEPS, MAX_TOGETHER: MAX_TOGETHER,
        STEP_MIN: STEP_MIN, STEP_MAX: STEP_MAX, ON_MIN: ON_MIN, clean: clean, encode: encode, decode: decode };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PatternCode = api;
})(this);
