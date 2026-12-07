'use strict';
// "Line up your screens": the monitor and phone arithmetic, Windows' list of screens, and the phone crossing at
// the calibrated height.
const assert = require('assert');
const { EventEmitter } = require('events');
const { test, run } = require('./harness');
const K = require('../app/lib/calibrate');
const B = require('../app/lib/phonebridge');
const { parseList } = require('../app/lib/arrange');
const { sanitize } = require('../app/lib/store');

const main = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
const left = { id: 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
const above = { id: 3, bounds: { x: 0, y: -1080, width: 1920, height: 1080 }, scaleFactor: 1 };

test('the monitors beside the main one are the ones to line up (not one above it)', () => {
  assert.deepStrictEqual(K.neighbors([main, left, above], main).map((d) => d.id), [2]);
});

test('moving the other monitor\'s line down by 14 moves that monitor up by 14 in Windows', () => {
  // both lines at 540; Windows has them level, but by eye the left one needs its line 14px lower
  assert.strictEqual(K.monitorTop(0, 1, 540, 1, 540), 0);
  assert.strictEqual(K.monitorTop(0, 1, 540, 1, 554), -14);
  assert.strictEqual(K.monitorTop(0, 1, 540, 1, 526), 14);
  // a 125% screen: its lines are in its own scaled units
  assert.strictEqual(K.monitorTop(0, 1, 540, 1.25, 440), -10);
});

test('the phone\'s line through two measured points; nonsense is refused', () => {
  const f = K.fitPhone({ y: 600, c: 200 }, { y: 900, c: 650 });
  assert.strictEqual(f.a, 1.5); assert.strictEqual(f.b, -700);
  assert.strictEqual(K.fitPhone({ y: 600, c: 200 }, { y: 900, c: 100 }), null, 'the wrong way');
  assert.strictEqual(K.fitPhone({ y: 600, c: 200 }, { y: 605, c: 300 }), null, 'too close together');
});

test('Windows\' screen list, and finding a screen in it', () => {
  const list = parseList('\\\\.\\DISPLAY1|0|0|1920|1080|1\r\n\\\\.\\DISPLAY2|-1920|0|1920|1080|0\r\nnonsense\r\n');
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[1].name, '\\\\.\\DISPLAY2');
  assert.strictEqual(K.windowsName(list, { x: -1920, y: 0, width: 1920, height: 1080 }).name, '\\\\.\\DISPLAY2');
  assert.strictEqual(K.windowsName(list, { x: -1919, y: 1, width: 1920, height: 1080 }).name, '\\\\.\\DISPLAY2', 'a pixel out');
  assert.strictEqual(K.windowsName(list, { x: 3840, y: 0, width: 1920, height: 1080 }), null);
});

const cal = { side: 'right', disp: { width: 1920, height: 1080 }, top: 560, bottom: 1080, a: 1.5, b: -700 };

test('lined up, the crossing is exactly where the phone is', () => {
  const z = B.zoneFor([left, main], 'right', 'top', (r) => r, cal);
  assert.deepStrictEqual([z.y1, z.y2], [560, 1080]);
  assert.ok(z.cal);
  const other = B.zoneFor([left, main], 'left', 'top', (r) => r, cal);
  assert.strictEqual(other.cal, null, 'a calibration for the right side doesn\'t apply on the left');
  const big = B.zoneFor([{ id: 9, bounds: { x: 0, y: 0, width: 2560, height: 1440 } }], 'right', 'top', (r) => r, cal);
  assert.strictEqual(big.cal, null, 'nor to a different screen');
  assert.strictEqual(B.countsAt(cal, 600), 200);
  assert.strictEqual(B.countsAt(cal, 100), 0, 'never above the phone\'s top');
});

test('crossing over lined up: into the phone\'s top corner, then straight down to the same height', () => {
  const calls = [];
  const control = { state: () => 'live', onState: () => {}, wake: () => {}, release: () => calls.push('release'), mouse: (dx, dy, b) => calls.push([dx, dy, b]), keys: () => {}, start: () => {}, stop: () => {} };
  const mouse = new EventEmitter();
  let zoneLine = '';
  Object.assign(mouse, { zone: (z) => { zoneLine = z; }, arm: () => {}, alive: () => {}, leave: () => {}, start: () => {}, stop: () => {} });
  const disp = Object.assign({ workArea: main.bounds }, main);
  const electron = { screen: { getAllDisplays: () => [disp], getPrimaryDisplay: () => disp, on: () => {} }, BrowserWindow: function () { }, ipcMain: { handle: () => {} } };
  const settings = { phoneSide: 'right', phoneSpot: 'bottom', phoneCal: cal };
  const bridge = B.makePhoneBridge({ electron, control, mouse, files: null, log: () => {}, settings: () => settings, baseWeb: () => ({}), uiFile: (f) => f });
  const plat = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { bridge.start(); } finally { Object.defineProperty(process, 'platform', plat); }
  assert.deepStrictEqual([zoneLine.y1, zoneLine.y2], [560, 1080]);
  mouse.emit('line', 'enter 0.500');                     // halfway down the phone: 820 on the PC
  assert.deepStrictEqual(calls.slice(0, 2), [[-4000, -8000, 0], [0, 530, 0]]);
  assert.strictEqual(bridge.state().lined, true);
  bridge.stop();
});

test('a saved calibration survives a restart; a broken one is dropped', () => {
  const ok = sanitize({ settings: { phoneCal: Object.assign({ at: 5 }, cal) } }).settings.phoneCal;
  assert.deepStrictEqual(ok, Object.assign({ at: 5 }, cal));
  assert.strictEqual(sanitize({ settings: { phoneCal: Object.assign({}, cal, { a: -1 }) } }).settings.phoneCal, undefined);
  assert.strictEqual(sanitize({ settings: { phoneCal: 'x' } }).settings.phoneCal, undefined);
});

run();
