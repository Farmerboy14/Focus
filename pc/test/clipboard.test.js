'use strict';
// One clipboard across the PC and the phone beside it: copies go across both ways, don't bounce back, and a
// password manager's private copies stay on the PC.
const assert = require('assert');
const { EventEmitter } = require('events');
const { test, run } = require('./harness');
const B = require('../app/lib/phonebridge');
const { readDeviceMessages } = require('../app/lib/phonecontrol');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the phone\'s messages, whole or in pieces', () => {
  const one = Buffer.concat([Buffer.from([0, 0, 0, 0, 2]), Buffer.from('hi')]);
  assert.deepStrictEqual(readDeviceMessages(one).clips, ['hi']);
  const part = readDeviceMessages(one.slice(0, 4));
  assert.deepStrictEqual([part.clips, part.rest.length], [[], 4], 'half a message waits for the rest');
  const ack = readDeviceMessages(Buffer.concat([Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 7]), one]));
  assert.deepStrictEqual(ack.clips, ['hi']);
});

test('copy on either side, paste on the other', async () => {
  let stateFn = null, clipFn = null;
  const toPhone = [], asked = [];
  const control = {
    state: () => 'live', onState: (f) => { stateFn = f; }, onClipboard: (f) => { clipFn = f; },
    setClipboard: (t) => toPhone.push(t), getClipboard: () => asked.push(1),
    wake: () => {}, release: () => {}, mouse: () => {}, keys: () => {}, start: () => {}, stop: () => {}
  };
  // Electron 45's clipboard: text only, every call a promise. The mouse helper says when it changed and what kind.
  const pc = { text: 'already here', seq: 1, private: false, kind: 'text' };
  const clipboard = {
    readText: async () => pc.text, writeText: async (t) => { pc.text = t; pc.seq++; pc.private = false; pc.kind = 'text'; }
  };
  const copy = (t, opts) => { pc.text = t; pc.seq++; pc.private = !!(opts && opts.private); pc.kind = (opts && opts.kind) || 'text'; };
  const mouse = new EventEmitter();
  Object.assign(mouse, { zone: () => {}, arm: () => {}, alive: () => {}, leave: () => {}, start: () => {}, stop: () => {},
    clipInfo: async () => ({ seq: pc.seq, files: pc.kind === 'files', image: pc.kind === 'image', text: pc.kind === 'text', private: pc.private }) });
  const disp = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const settings = { phoneSide: 'right', phoneSpot: 'bottom' };
  const bridge = B.makePhoneBridge({
    electron: { screen: { getAllDisplays: () => [disp], getPrimaryDisplay: () => disp, on: () => {} }, BrowserWindow: function () { }, ipcMain: { handle: () => {} }, clipboard },
    control, mouse, files: null, log: () => {}, settings: () => settings, baseWeb: () => ({}), uiFile: (f) => f
  });
  stateFn('live');
  await wait(700);
  assert.deepStrictEqual(toPhone, [], 'what was on the PC before the phone connected stays put');

  copy('copied on the PC');
  await wait(700);
  assert.deepStrictEqual(toPhone, ['copied on the PC']);

  clipFn('copied on the phone');
  await wait(20);
  assert.strictEqual(pc.text, 'copied on the phone', 'the phone\'s copy is ready to paste on the PC');
  await wait(700);
  assert.deepStrictEqual(toPhone, ['copied on the PC'], 'and isn\'t sent back to the phone');
  clipFn('copied on the PC');
  await wait(20);
  assert.strictEqual(pc.text, 'copied on the PC', 'the phone echoing the PC\'s copy changes nothing');
  clipFn('copied on the phone');

  copy('hunter2', { private: true });
  await wait(700);
  copy('', { kind: 'image' });
  await wait(700);
  assert.deepStrictEqual(toPhone, ['copied on the PC'], 'a password manager\'s private copies stay on the PC (and a picture isn\'t text)');

  mouse.emit('line', 'enter 0.5'); mouse.emit('line', 'leave edge');
  assert.strictEqual(asked.length, 1, 'coming back from the phone, Focus asks for its clipboard');

  settings.phoneClipboard = false;
  copy('not shared');
  await wait(700);
  clipFn('nor this');
  await wait(20);
  assert.deepStrictEqual([toPhone.length, pc.text], [1, 'not shared'], 'turned off in Settings: nothing crosses');
  stateFn('off');
  bridge.stop();
});

test('the app only uses clipboard calls this version of Electron has', () => {
  const fs = require('fs'), path = require('path');
  const dts = fs.readFileSync(require.resolve('electron/electron.d.ts'), 'utf8');
  const body = dts.slice(dts.indexOf('interface Clipboard {'), dts.indexOf('\n  }', dts.indexOf('interface Clipboard {')));
  const have = (body.match(/^    (\w+)\(/gm) || []).map((m) => m.trim().slice(0, -1));
  const files = ['main.js'].concat(fs.readdirSync(path.join(__dirname, '../app/lib')).map((f) => 'lib/' + f));
  const used = new Set();
  files.forEach((f) => {
    const src = fs.readFileSync(path.join(__dirname, '../app', f), 'utf8');
    (src.match(/\b(?:clipboard|clip)\.(\w+)\(/g) || []).forEach((m) => used.add(m.split('.')[1].slice(0, -1)));
  });
  const missing = [...used].filter((u) => have.indexOf(u) < 0);
  assert.deepStrictEqual(missing, [], 'Electron\'s clipboard has ' + have.join(', '));
});

run();
