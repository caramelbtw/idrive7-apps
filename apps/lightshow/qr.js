'use strict';
/**
 * qr.js - QR codes for short text (the phone page's address): byte mode, error correction M,
 * versions 1 to 10 (up to 213 bytes). Follows ISO/IEC 18004 the way Project Nayuki's QR generator lays it out.
 *
 *   var m = require('./qr').encode('http://172.16.222.97:8471/#token');   // m.size, m.dark(x, y)
 */
(function (root) {
    // error correction M: codewords per block, blocks (versions 1..10)
    var ECC_LEN = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
    var BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
    var FORMAT_M = 0;

    function rawModules(v) {
        var r = (16 * v + 128) * v + 64;
        if (v >= 2) {
            var na = Math.floor(v / 7) + 2;
            r -= (25 * na - 10) * na - 55;
            if (v >= 7) r -= 36;
        }
        return r;
    }
    function dataCodewords(v) { return Math.floor(rawModules(v) / 8) - ECC_LEN[v] * BLOCKS[v]; }

    function gfMul(x, y) {
        var z = 0;
        for (var i = 7; i >= 0; i--) {
            z = (z << 1) ^ ((z >>> 7) * 0x11D);
            z ^= ((y >>> i) & 1) * x;
        }
        return z;
    }
    function rsDivisor(deg) {
        var r = [];
        for (var i = 0; i < deg - 1; i++) r.push(0);
        r.push(1);
        var root = 1;
        for (i = 0; i < deg; i++) {
            for (var j = 0; j < r.length; j++) {
                r[j] = gfMul(r[j], root);
                if (j + 1 < r.length) r[j] ^= r[j + 1];
            }
            root = gfMul(root, 0x02);
        }
        return r;
    }
    function rsRemainder(data, div) {
        var r = div.map(function () { return 0; });
        data.forEach(function (b) {
            var f = b ^ r.shift();
            r.push(0);
            for (var i = 0; i < r.length; i++) r[i] ^= gfMul(div[i], f);
        });
        return r;
    }

    function utf8(s) {
        var out = [], e = unescape(encodeURIComponent(s));
        for (var i = 0; i < e.length; i++) out.push(e.charCodeAt(i));
        return out;
    }

    function encode(text) {
        var bytes = utf8(text), v;
        for (v = 1; v <= 10; v++) if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(v) * 8) break;
        if (v > 10) throw new Error('text too long for a QR code here');
        var cap = dataCodewords(v) * 8, bits = [];
        function put(val, n) { for (var i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
        put(4, 4); put(bytes.length, v < 10 ? 8 : 16);
        bytes.forEach(function (b) { put(b, 8); });
        put(0, Math.min(4, cap - bits.length));
        put(0, (8 - bits.length % 8) % 8);
        for (var pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
        var data = [];
        for (var i = 0; i < bits.length; i += 8) {
            var b = 0;
            for (var k = 0; k < 8; k++) b = b << 1 | bits[i + k];
            data.push(b);
        }

        // split into blocks, add error correction, interleave
        var nb = BLOCKS[v], ecl = ECC_LEN[v], raw = Math.floor(rawModules(v) / 8);
        var nShort = nb - raw % nb, shortLen = Math.floor(raw / nb), div = rsDivisor(ecl), blocks = [];
        for (i = 0, k = 0; i < nb; i++) {
            var dat = data.slice(k, k + shortLen - ecl + (i < nShort ? 0 : 1));
            k += dat.length;
            var ecc = rsRemainder(dat, div);
            if (i < nShort) dat.push(-1);           // a gap, so the columns line up
            blocks.push(dat.concat(ecc));
        }
        var words = [];
        for (i = 0; i < blocks[0].length; i++) {
            blocks.forEach(function (bl, j) { if (i !== shortLen - ecl || j >= nShort) words.push(bl[i]); });
        }

        var size = v * 4 + 17, mod = [], fn = [];
        for (i = 0; i < size; i++) { mod.push(new Array(size).fill(false)); fn.push(new Array(size).fill(false)); }
        function set(x, y, d) { mod[y][x] = d; fn[y][x] = true; }

        // function patterns
        for (i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
        [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
            for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
                var d = Math.max(Math.abs(dx), Math.abs(dy)), x = c[0] + dx, y = c[1] + dy;
                if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
            }
        });
        var al = [];
        if (v > 1) {
            var na = Math.floor(v / 7) + 2, step = Math.ceil((v * 4 + 4) / (na * 2 - 2)) * 2;
            al = [6];
            for (var pos = size - 7; al.length < na; pos -= step) al.splice(1, 0, pos);
        }
        al.forEach(function (ay, ai) {
            al.forEach(function (ax, aj) {
                var last = al.length - 1;
                if ((ai === 0 && aj === 0) || (ai === 0 && aj === last) || (ai === last && aj === 0)) return;
                for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
            });
        });
        function formatBits(mask) {
            var d = FORMAT_M << 3 | mask, r = d;
            for (var n = 0; n < 10; n++) r = (r << 1) ^ ((r >>> 9) * 0x537);
            var f = (d << 10 | r) ^ 0x5412;
            function g(n) { return ((f >>> n) & 1) !== 0; }
            for (n = 0; n <= 5; n++) set(8, n, g(n));
            set(8, 7, g(6)); set(8, 8, g(7)); set(7, 8, g(8));
            for (n = 9; n < 15; n++) set(14 - n, 8, g(n));
            for (n = 0; n < 8; n++) set(size - 1 - n, 8, g(n));
            for (n = 8; n < 15; n++) set(8, size - 15 + n, g(n));
            set(8, size - 8, true);
        }
        formatBits(0);
        if (v >= 7) {
            var r = v;
            for (i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25);
            var vb = v << 12 | r;
            for (i = 0; i < 18; i++) {
                var bit = ((vb >>> i) & 1) !== 0, a = size - 11 + i % 3, bb = Math.floor(i / 3);
                set(a, bb, bit); set(bb, a, bit);
            }
        }

        // data, in the zigzag
        var n = 0;
        for (var right = size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (var vert = 0; vert < size; vert++) {
                for (var j = 0; j < 2; j++) {
                    var x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;
                    if (!fn[y][x] && n < words.length * 8) {
                        mod[y][x] = ((words[n >>> 3] >>> (7 - (n & 7))) & 1) !== 0;
                        n++;
                    }
                }
            }
        }

        var MASKS = [
            function (x, y) { return (x + y) % 2 === 0; },
            function (x, y) { return y % 2 === 0; },
            function (x) { return x % 3 === 0; },
            function (x, y) { return (x + y) % 3 === 0; },
            function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; },
            function (x, y) { return x * y % 2 + x * y % 3 === 0; },
            function (x, y) { return (x * y % 2 + x * y % 3) % 2 === 0; },
            function (x, y) { return ((x + y) % 2 + x * y % 3) % 2 === 0; },
        ];
        function applyMask(m) {
            for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) if (!fn[y][x] && MASKS[m](x, y)) mod[y][x] = !mod[y][x];
        }
        // the mask with the lowest penalty (runs of 5+, 2x2 blocks, dark/light balance)
        function penalty() {
            var p = 0, dark = 0, x, y, run;
            for (y = 0; y < size; y++) {
                for (run = 1, x = 1; x <= size; x++) {
                    if (x < size && mod[y][x] === mod[y][x - 1]) run++;
                    else { if (run >= 5) p += run - 2; run = 1; }
                }
            }
            for (x = 0; x < size; x++) {
                for (run = 1, y = 1; y <= size; y++) {
                    if (y < size && mod[y][x] === mod[y - 1][x]) run++;
                    else { if (run >= 5) p += run - 2; run = 1; }
                }
            }
            for (y = 0; y < size - 1; y++) for (x = 0; x < size - 1; x++) {
                var c = mod[y][x];
                if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) p += 3;
            }
            for (y = 0; y < size; y++) for (x = 0; x < size; x++) if (mod[y][x]) dark++;
            return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
        }
        var best = 0, bestP = Infinity;
        for (var m = 0; m < 8; m++) {
            applyMask(m); formatBits(m);
            var pp = penalty();
            if (pp < bestP) { bestP = pp; best = m; }
            applyMask(m);
        }
        applyMask(best); formatBits(best);
        return { size: size, version: v, mask: best, dark: function (x, y) { return mod[y][x]; } };
    }

    var api = { encode: encode };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.QR = api;
})(this);
