const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const canvas = {
  classes: new Set(), values: {},
  classList: { toggle(key, on) { if (on) canvas.classes.add(key); else canvas.classes.delete(key); } },
  style: { setProperty(key, value) { canvas.values[key] = value; } }
};
const window = { KYDefaults: require("../src/public/personalization") };
const document = { getElementById: id => id === 'chat-canvas' ? canvas : null };
const script = path.join(__dirname, '../src/public/appearance.js');
if (fs.existsSync(script)) vm.runInNewContext(fs.readFileSync(script, 'utf8'), { window, document });
const look = window.KYAppearance;
const entry = { dataset: {} };
look?.apply(entry, 'mod');
assert.equal(entry.dataset.kyRole, 'mod');
look.set({ opacity: 0, spacing: 12, speed: 500, maxMessages: 2, avatar: false, badges: false,
  shadow: true, colors: { mod: '#abcdef', chat: 'red' } });
assert.equal(canvas.values['--ky-alpha'], '0');
assert.equal(canvas.values['--ky-gap'], '12px');
assert.equal(canvas.values['--ky-mod'], '#abcdef');
assert.equal(look.read().colors.chat, '');
assert.equal(look.read().speed, 100);
assert.equal(look.read().maxMessages, 2);
for (const key of ['ky-hide-avatar', 'ky-hide-badges', 'ky-shadow', 'ky-custom-mod']) assert(canvas.classes.has(key));
look.set({});
assert.equal(canvas.classes.size, 0);
assert.equal(canvas.values['--ky-alpha'], '1');
assert.equal(look.read().speed, 100);
assert.equal(look.read().maxMessages, 0);
assert.equal(look.read().colors.mod, '');
console.log('Appearance controls and live reset passed');
