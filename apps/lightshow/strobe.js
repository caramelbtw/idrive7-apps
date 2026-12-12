'use strict';
/**
 * strobe.js — BDC light control via IOControl (0x2F).
 *
 * Probes BDC digital outputs at startup to discover controllable lights.
 * IOControl DID 4501 (BDC/BDC_G11) or E3B5 (BDC_G05).
 * TesterPresent 3E 00 keepalive every 2s.
 */

var ECU_BDC = 0x40;

var BDC_VARIANTS = {
    '0F19C0': { name: 'BDC',      ioDid: '4501', readDid: '4500' },
    '0F2050': { name: 'BDC_G11',  ioDid: '4501', readDid: '4500' },
    '0F2680': { name: 'BDC_G05',  ioDid: 'E3B5', readDid: 'E3B9' },
};

var ELEM_NAMES = {
    0x01: 'Park L',   0x02: 'Park R',
    0x03: 'Low L',    0x04: 'Low R',
    0x05: 'DRL L',    0x06: 'DRL R',
    0x07: 'High L',   0x08: 'High R',
    0x09: 'Turn L',   0x0A: 'Turn R',
    0x0B: 'Fog L',    0x0C: 'Fog R',
    0x0D: 'Tail L',   0x0E: 'Tail R',
    0x0F: 'Brake',    0x10: 'Reverse',
    0x11: 'Rear Fog', 0x12: 'Plate',
    0x13: 'Side Mkr L',  0x14: 'Side Mkr R',
    0x15: 'Welcome L',   0x16: 'Welcome R',
    0x17: 'Handle FL',   0x18: 'Handle FR',
    0x19: 'Handle RL',   0x1A: 'Handle RR',
    0x1B: 'Puddle L',    0x1C: 'Puddle R',
    0x1D: 'Ground L',    0x1E: 'Ground R',
};

var EXTERIOR_MAX = 0x14;

function isInterior(elem) {
    return elem > EXTERIOR_MAX;
}

var PROBE_MAX = 0x40;

var ALL = -1;

var PATTERNS = [
    {
        id: 'wig_wag', name: 'Wig-Wag',
        description: 'Alternating high beam L-R',
        speed: 150,
        steps: [{ on: [0x07] }, { on: [0x08] }],
    },
    {
        id: 'all_flash', name: 'All Flash',
        description: 'All lights flash together',
        speed: 200,
        steps: [{ on: ALL }, { on: [] }],
    },
    {
        id: 'strobe', name: 'Strobe',
        description: 'Rapid all-light strobe',
        speed: 80,
        steps: [{ on: ALL }, { on: [] }],
    },
    {
        id: 'police', name: 'Police',
        description: '4-burst alternating L-R',
        speed: 80,
        steps: [
            { on: [0x07] }, { on: [] }, { on: [0x07] }, { on: [] },
            { on: [0x07] }, { on: [] }, { on: [0x07] }, { on: [] },
            { on: [0x08] }, { on: [] }, { on: [0x08] }, { on: [] },
            { on: [0x08] }, { on: [] }, { on: [0x08] }, { on: [] },
        ],
    },
    {
        id: 'sweep', name: 'Sweep',
        description: 'Each light in sequence',
        speed: 200,
        steps: 'sweep',
    },
    {
        id: 'sos', name: 'SOS',
        description: 'Morse SOS pattern',
        speed: 120,
        steps: [
            { on: ALL }, { on: [] }, { on: ALL }, { on: [] }, { on: ALL }, { on: [] },
            { on: [] }, { on: [] }, { on: [] },
            { on: ALL }, { on: ALL }, { on: ALL }, { on: [] },
            { on: ALL }, { on: ALL }, { on: ALL }, { on: [] },
            { on: ALL }, { on: ALL }, { on: ALL }, { on: [] },
            { on: [] }, { on: [] }, { on: [] },
            { on: ALL }, { on: [] }, { on: ALL }, { on: [] }, { on: ALL }, { on: [] },
            { on: [] }, { on: [] }, { on: [] }, { on: [] }, { on: [] }, { on: [] }, { on: [] },
        ],
    },
    {
        id: 'random', name: 'Random',
        description: 'Random subset each step',
        speed: 160,
        steps: 'random',
    },
];

function probeElements(link, ioDid, log, onProgress) {
    var d1 = parseInt(ioDid.slice(0, 2), 16);
    var d2 = parseInt(ioDid.slice(2, 4), 16);
    var found = [];
    var i = 0;

    function next() {
        if (i > PROBE_MAX) {
            return link.ask(ECU_BDC, 0x2F, [d1, d2, 0x00]).catch(function () {}).then(function () {
                return found;
            });
        }
        var elem = i;
        i++;
        if (elem === 0) return next();
        if (onProgress) onProgress(elem, PROBE_MAX);
        return link.ask(ECU_BDC, 0x2F, [d1, d2, 0x03, elem, 0x01]).then(function (r) {
            if (r && r[0] === 0x6F) {
                var name = ELEM_NAMES[elem] || ('Out 0x' + elem.toString(16).toUpperCase());
                found.push({ elem: elem, name: name });
                log.info('probe: elem ' + elem.toString(16) + ' = ' + name);
                return link.ask(ECU_BDC, 0x2F, [d1, d2, 0x03, elem, 0x00]).catch(function () {});
            }
        }).then(function () {
            return next();
        }).catch(function () {
            return next();
        });
    }
    return next();
}

function resolveOn(on, discovered) {
    if (on === ALL) return discovered.map(function (d) { return d.elem; });
    if (!Array.isArray(on)) return [];
    return on.filter(function (e) {
        return discovered.some(function (d) { return d.elem === e; });
    });
}

function getSteps(pattern, discovered) {
    if (pattern.steps === 'sweep') {
        var s = discovered.map(function (d) { return { on: [d.elem] }; });
        s.push({ on: [] });
        return s;
    }
    if (pattern.steps === 'random') return null;
    return pattern.steps;
}

function randomStep(discovered) {
    var on = [];
    for (var i = 0; i < discovered.length; i++) {
        if (Math.random() > 0.5) on.push(discovered[i].elem);
    }
    return { on: on };
}

function Sequencer(link, log) {
    this.link = link;
    this.log = log;
    this.running = false;
    this.pattern = null;
    this.speedScale = 1.0;
    this.step = 0;
    this.discovered = [];
    this.ioDid = '4501';
    this.onStep = null;
    this._timer = null;
    this._tpTimer = null;
    this._controlled = {};
    this._batchOk = null;
    this.startedAt = 0;
    this.maxRunMs = 0;
}

Sequencer.prototype.start = function (pattern, speedScale) {
    var self = this;
    var p = this.running ? this.stop() : Promise.resolve();
    return p.then(function () {
        self.pattern = pattern;
        self.speedScale = speedScale || 1.0;
        self.step = 0;
        self.running = true;
        self.startedAt = Date.now();
        self.log.info('strobe start: ' + pattern.name);
        self._startTP();
        self._run();
    });
};

Sequencer.prototype.stop = function () {
    this.running = false;
    this._stopTP();
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    return this._restoreAll();
};

Sequencer.prototype._startTP = function () {
    var self = this;
    this._stopTP();
    this._tpTimer = setInterval(function () {
        if (self.running && self.link) {
            self.link.ask(ECU_BDC, 0x3E, [0x00]).catch(function () {});
        }
    }, 2000);
};

Sequencer.prototype._stopTP = function () {
    if (this._tpTimer) { clearInterval(this._tpTimer); this._tpTimer = null; }
};

Sequencer.prototype._run = function () {
    if (!this.running || !this.pattern) return;
    if (this.maxRunMs > 0 && Date.now() - this.startedAt > this.maxRunMs) {
        this.log.info('guard: max duration reached');
        this.stop();
        return;
    }
    var self = this;
    var steps = getSteps(this.pattern, this.discovered);
    var s = (!steps) ? randomStep(this.discovered) : steps[this.step % steps.length];
    var ms = Math.round((this.pattern.speed || 150) * this.speedScale);

    this._applyStep(s).then(function () {
        if (!self.running) return;
        var onElems = resolveOn(s.on, self.discovered);
        if (self.onStep) self.onStep(self.step, onElems);
        self.step++;
        self._timer = setTimeout(function () { self._run(); }, ms);
    }).catch(function (e) {
        self.log.warn('step error: ' + e);
        if (self.running) {
            self._timer = setTimeout(function () { self._run(); }, ms);
        }
    });
};

Sequencer.prototype._applyStep = function (s) {
    var onElems = resolveOn(s.on, this.discovered);
    var onSet = {};
    var i;
    for (i = 0; i < onElems.length; i++) onSet[onElems[i]] = true;

    var toOn = [], toOff = [];
    for (i = 0; i < this.discovered.length; i++) {
        var e = this.discovered[i].elem;
        if (onSet[e] && !this._controlled[e]) toOn.push(e);
        else if (!onSet[e] && this._controlled[e]) toOff.push(e);
    }

    var self = this;

    if (toOn.length === 0 && toOff.length > 1) {
        this._controlled = {};
        return this.link.ioRestore(ECU_BDC, this.ioDid).catch(function () {});
    }

    if (toOn.length > 2 && toOff.length === 0 && this._batchOk !== false) {
        return this.link.ioBatchOn(ECU_BDC, this.ioDid, toOn).then(function (ok) {
            if (!self.running) return;
            if (ok) {
                self._batchOk = true;
                for (var j = 0; j < toOn.length; j++) self._controlled[toOn[j]] = true;
            } else {
                self._batchOk = false;
                return self._applySequential(toOn, toOff);
            }
        }).catch(function () {
            self._batchOk = false;
            return self._applySequential(toOn, toOff);
        });
    }

    return this._applySequential(toOn, toOff);
};

Sequencer.prototype._applySequential = function (toOn, toOff) {
    var self = this;
    var chain = Promise.resolve();
    for (var i = 0; i < toOn.length; i++) {
        (function (e) {
            chain = chain.then(function () {
                if (!self.running) return;
                self._controlled[e] = true;
                return self.link.ioControl(ECU_BDC, self.ioDid, e, true);
            });
        })(toOn[i]);
    }
    for (var j = 0; j < toOff.length; j++) {
        (function (e) {
            chain = chain.then(function () {
                if (!self.running) return;
                delete self._controlled[e];
                return self.link.ioControl(ECU_BDC, self.ioDid, e, false);
            });
        })(toOff[j]);
    }
    return chain;
};

Sequencer.prototype._restoreAll = function () {
    this._controlled = {};
    return this.link.ioRestore(ECU_BDC, this.ioDid).catch(function () {});
};

// manual mode: toggle a single element
Sequencer.prototype.manualOn = function (elem) {
    this._controlled[elem] = true;
    return this.link.ioControl(ECU_BDC, this.ioDid, elem, true);
};

Sequencer.prototype.manualOff = function (elem) {
    delete this._controlled[elem];
    return this.link.ioControl(ECU_BDC, this.ioDid, elem, false);
};

Sequencer.prototype.isOn = function (elem) {
    return !!this._controlled[elem];
};

module.exports = {
    ECU_BDC: ECU_BDC,
    BDC_VARIANTS: BDC_VARIANTS,
    ELEM_NAMES: ELEM_NAMES,
    PROBE_MAX: PROBE_MAX,
    PATTERNS: PATTERNS,
    ALL: ALL,
    EXTERIOR_MAX: EXTERIOR_MAX,
    isInterior: isInterior,
    Sequencer: Sequencer,
    probeElements: probeElements,
    resolveOn: resolveOn,
    getSteps: getSteps,
};
