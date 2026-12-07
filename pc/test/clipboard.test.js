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
  const pc = { text: 'already here', formats: {} };
  const clipboard = {
    readText: () => pc.text, writeText: (t) => { pc.text = t; pc.formats = {}; },
    has: (f) => !!pc.formats[f], readBuffer: (f) => pc.formats[f] || Buffer.alloc(0)
  };
  const mouse = new EventEmitter();
  Object.assign(mouse, { zone: () => {}, arm: () => {}, alive: () => {}, leave: () => {}, start: () => {}, stop: () => {} });
  const disp = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const settings = { phoneSide: 'right', phoneSpot: 'bottom' };
  const bridge = B.makePhoneBridge({
    electron: { screen: { getAllDisplays: () => [disp], getPrimaryDisplay: () => disp, on: () => {} }, BrowserWindow: function () { }, ipcMain: { handle: () => {} }, clipboard },
    control, mouse, files: null, log: () => {}, settings: () => settings, baseWeb: () => ({}), uiFile: (f) => f
  });
  stateFn('live');
  await wait(700);
  assert.deepStrictEqual(toPhone, [], 'what was on the PC before the phone connected stays put');

  pc.text = 'copied on the PC';
  await wait(700);
  assert.deepStrictEqual(toPhone, ['copied on the PC']);

  clipFn('copied on the phone');
  assert.strictEqual(pc.text, 'copied on the phone', 'the phone\'s copy is ready to paste on the PC');
  await wait(700);
  assert.deepStrictEqual(toPhone, ['copied on the PC'], 'and isn\'t sent back to the phone');
  clipFn('copied on the PC');
  assert.strictEqual(pc.text, 'copied on the PC', 'the phone echoing the PC\'s copy changes nothing');
  clipFn('copied on the phone');

  pc.text = 'hunter2'; pc.formats = { ExcludeClipboardContentFromMonitorProcessing: Buffer.from([1]) };
  await wait(700);
  pc.text = 'kept out of history'; pc.formats = { CanIncludeInClipboardHistory: Buffer.from([0, 0, 0, 0]) };
  await wait(700);
  assert.deepStrictEqual(toPhone, ['copied on the PC'], 'a password manager\'s private copies stay on the PC');

  mouse.emit('line', 'enter 0.5'); mouse.emit('line', 'leave edge');
  assert.strictEqual(asked.length, 1, 'coming back from the phone, Focus asks for its clipboard');

  settings.phoneClipboard = false;
  pc.text = 'not shared'; pc.formats = {};
  await wait(700);
  clipFn('nor this');
  assert.deepStrictEqual([toPhone.length, pc.text], [1, 'not shared'], 'turned off in Settings: nothing crosses');
  stateFn('off');
  bridge.stop();
});

run();
