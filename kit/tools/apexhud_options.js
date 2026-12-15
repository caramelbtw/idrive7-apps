'use strict';
// Apex HUD: writes the values Settings lists for each HUD slot (apps/apexhud/units.js commonOptions(): Apex HUD's
// own and the common ones of Live Data's car signals and engine values) into the slot settings of apps/apexhud/app.json.
// The HMI's settings hold about 1024 texts in all, so not all 186 fit 10 times: the app adds the rest at runtime for
// its own settings sheet, and a tap on a slot on the HUD tab lists them all.
//   node kit/tools/apexhud_options.js          (test_apexhud.js checks that app.json matches)
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime'), APP = path.join(ROOT, 'apps', 'apexhud');
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
const SLOTS = ['sportL1', 'sportL2', 'sportR1', 'sportR2', 'comfort1', 'comfort2', 'comfort3', 'ecoBig', 'eco1', 'eco2'];
const options = () => require(path.join(APP, 'units')).commonOptions();

if (require.main === module) {
    const file = path.join(APP, 'app.json'), spec = JSON.parse(fs.readFileSync(file, 'utf8'));
    const opts = options();
    spec.settings.forEach((s) => { if (SLOTS.indexOf(s.key) >= 0) s.options = opts; });
    // one slot setting per line keeps the file readable: the long option lists on one line each
    let text = JSON.stringify(spec, null, 2);
    text = text.replace(/"options": \[\n((?:\s+\[\n\s+"[^"]*",\n\s+"[^"]*"\n\s+\],?\n)+)\s+\]/g, (m, body) => {
        const pairs = [];
        body.replace(/\[\n\s+("[^"]*"),\n\s+("[^"]*")\n\s+\]/g, (x, a, b) => { pairs.push('[' + a + ', ' + b + ']'); });
        return '"options": [' + pairs.join(', ') + ']';
    });
    fs.writeFileSync(file, text + '\n');
    console.log(opts.length + ' values in ' + SLOTS.length + ' slots');
}
module.exports = { SLOTS, options };
