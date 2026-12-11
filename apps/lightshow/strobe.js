'use strict';
/**
 * strobe.js — light control via BDC IOControl (0x2F) and light functions (0x2E).
 *
 * IOControl DID 4501 (BDC/BDC_G11) or E3B5 (BDC_G05): shortTermAdjustment
 * on digital output elements. TesterPresent 3E 00 keepalive every 2s.
 */

const ECU_BDC = 0x40;

const BDC_VARIANTS = {
    '0F19C0': { name: 'BDC',      ioDid: '4501', readDid: '4500', hasShow: false },
    '0F2050': { name: 'BDC_G11',  ioDid: '4501', readDid: '4500', hasShow: true },
    '0F2680': { name: 'BDC_G05',  ioDid: 'E3B5', readDid: 'E3B9', hasShow: true },
};

const ELEMENTS = {
    FL_L: 0x07,
    FL_R: 0x08,
};

const EL_NAMES = { FL_L: 'High L', FL_R: 'High R' };
const ALL_EL = Object.keys(ELEMENTS);

const PATTERNS = [
    {
        id: 'wig_wag',
        name: 'Wig-Wag',
        description: 'Alternating high beam left-right',
        speed: 150,
        steps: [
            { on: ['FL_L'] },
            { on: ['FL_R'] },
        ],
    },
    {
        id: 'dual_flash',
        name: 'Dual Flash',
        description: 'Both high beams flash together',
        speed: 200,
        steps: [
            { on: ['FL_L', 'FL_R'] },
            { on: [] },
        ],
    },
    {
        id: 'strobe',
        name: 'Strobe',
        description: 'Rapid high beam strobe',
        speed: 80,
        steps: [
            { on: ['FL_L', 'FL_R'] },
            { on: [] },
        ],
    },
    {
        id: 'police',
        name: 'Police',
        description: '4-burst alternating left-right',
        speed: 80,
        steps: [
            { on: ['FL_L'] }, { on: [] },
            { on: ['FL_L'] }, { on: [] },
            { on: ['FL_L'] }, { on: [] },
            { on: ['FL_L'] }, { on: [] },
            { on: ['FL_R'] }, { on: [] },
            { on: ['FL_R'] }, { on: [] },
            { on: ['FL_R'] }, { on: [] },
            { on: ['FL_R'] }, { on: [] },
        ],
    },
    {
        id: 'sequential',
        name: 'Sequential',
        description: 'Left, right, both, off',
        speed: 200,
        steps: [
            { on: ['FL_L'] },
            { on: ['FL_R'] },
            { on: ['FL_L', 'FL_R'] },
            { on: [] },
        ],
    },
    {
        id: 'sos',
        name: 'SOS',
        description: 'Morse SOS pattern',
        speed: 120,
        steps: [
            { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: [] }, { on: [] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: ['FL_L', 'FL_R'] }, { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: ['FL_L', 'FL_R'] }, { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: ['FL_L', 'FL_R'] }, { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: [] }, { on: [] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: ['FL_L', 'FL_R'] }, { on: [] },
            { on: [] }, { on: [] }, { on: [] }, { on: [] }, { on: [] }, { on: [] }, { on: [] },
        ],
    },
];

class Sequencer {
    constructor(link, log) {
        this.link = link;
        this.log = log;
        this.running = false;
        this.pattern = null;
        this.speedScale = 1.0;
        this.step = 0;
        this._timer = null;
        this._tpTimer = null;
        this._controlled = {};
        this.ioDid = '4501';
        this.onStep = null;
    }

    async start(pattern, speedScale) {
        if (this.running) await this.stop();
        this.pattern = pattern;
        this.speedScale = speedScale || 1.0;
        this.step = 0;
        this.running = true;
        this.log.info('strobe start: ' + pattern.name);
        this._startTesterPresent();
        this._run();
    }

    async stop() {
        this.running = false;
        this._stopTesterPresent();
        if (this._timer) { clearTimeout(this._timer); this._timer = null; }
        await this._restoreAll();
        this.pattern = null;
        this.step = 0;
        this.log.info('strobe stop');
    }

    _startTesterPresent() {
        var self = this;
        this._stopTesterPresent();
        this._tpTimer = setInterval(function () {
            if (self.running && self.link) {
                self.link.ask(ECU_BDC, 0x3E, [0x00]).catch(function () {});
            }
        }, 2000);
    }

    _stopTesterPresent() {
        if (this._tpTimer) { clearInterval(this._tpTimer); this._tpTimer = null; }
    }

    _run() {
        if (!this.running || !this.pattern) return;
        var self = this;
        var steps = this.pattern.steps;
        var s = steps[this.step % steps.length];
        var ms = Math.round((this.pattern.speed || 150) * this.speedScale);

        this._applyStep(s).then(function () {
            if (!self.running) return;
            if (self.onStep) self.onStep(self.step, s.on);
            self.step++;
            self._timer = setTimeout(function () { self._run(); }, ms);
        }).catch(function (e) {
            self.log.warn('strobe step error: ' + e);
            if (self.running) {
                self._timer = setTimeout(function () { self._run(); }, ms);
            }
        });
    }

    async _applyStep(s) {
        var onSet = {};
        for (var i = 0; i < (s.on || []).length; i++) onSet[s.on[i]] = true;
        for (var j = 0; j < ALL_EL.length; j++) {
            var name = ALL_EL[j];
            var elem = ELEMENTS[name];
            if (onSet[name]) {
                await this.link.ioControl(ECU_BDC, this.ioDid, elem, true);
                this._controlled[name] = true;
            } else if (this._controlled[name]) {
                await this.link.ioControl(ECU_BDC, this.ioDid, elem, false);
                delete this._controlled[name];
            }
        }
    }

    async _restoreAll() {
        try {
            await this.link.ioRestore(ECU_BDC, this.ioDid);
        } catch (e) {
            this.log.warn('restore: ' + e);
        }
        this._controlled = {};
    }
}

module.exports = { PATTERNS, Sequencer, ELEMENTS, EL_NAMES, ALL_EL, BDC_VARIANTS, ECU_BDC };
