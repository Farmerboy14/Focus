'use strict';
// Dragging something off the phone onto the PC, as the bridge runs it: the phone keeps hold until Focus there has
// its drop spot up, the file's card appears under the pointer, and if the button is still held it's pressed on the
// card so Windows carries the drag on. Let go first: the card waits in the corner instead.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { test, run } = require('./harness');
const B = require('../app/lib/phonebridge');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(letGoFirst) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-drag-'));
  const log = [];
  // a pretend adb: the drop spot, and the phone's report once it was let go
  const adb = path.join(tmp, 'adb');
  const phone = path.join(tmp, 'phone');
  fs.mkdirSync(path.join(phone, 'out'), { recursive: true });
  fs.writeFileSync(adb, `#!/bin/bash
P="${phone}"
shift 2; mode="$1"; shift; cmd="$*"
case "$cmd" in
  *DropActivity*) echo "$cmd" | sed -n 's/.*--es token \\([0-9a-f]*\\).*/\\1/p' > "$P/token" ;;
  *latest.json*) [ -f "$P/released" ] && printf '{"token":"%s","status":"new","items":[{"name":"O05A4811.jpg","mime":"image/jpeg","size":6}]}' "$(cat $P/token)" ;;
  *O05A4811.jpg*) printf family ;;
esac
`);
  fs.chmodSync(adb, 0o755);
  const control = {
    state: () => 'live', onState: () => {}, onClipboard: () => {}, wake: () => {}, keys: () => {}, start: () => {}, stop: () => {},
    release: () => { log.push('release'); fs.writeFileSync(path.join(phone, 'released'), '1'); },
    mouse: (dx, dy) => log.push('mouse ' + dx + ' ' + dy), setClipboard: () => {}, getClipboard: () => {}
  };
  const mouse = new EventEmitter();
  Object.assign(mouse, { zone: () => {}, arm: () => {}, alive: () => {}, leave: () => {}, start: () => {}, stop: () => {}, seams: () => {},
    clipInfo: async () => null, press: async (x, y) => { log.push('press ' + x + ',' + y); return !letGoFirst; } });
  const shown = [];
  function Win() {
    const wc = { isLoading: () => false, send: (ch, items) => shown.push(items.map((i) => i.name)), once: () => {} };
    return { setAlwaysOnTop() {}, loadFile() {}, on() {}, isDestroyed: () => false, setBounds: (b) => log.push('card at ' + b.x + ',' + b.y), showInactive() {}, hide() {}, webContents: wc };
  }
  const disp = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const files = { adb: async () => adb, serial: async () => ({ serial: '192.168.1.174:5555' }), adopt: (p) => ({ id: 'a1', name: path.basename(p), size: 6, kind: 'image', thumb: '' }) };
  const bridge = B.makePhoneBridge({
    electron: { screen: { getAllDisplays: () => [disp], getPrimaryDisplay: () => disp, getDisplayNearestPoint: () => disp, getCursorScreenPoint: () => ({ x: 1915, y: 700 }), on: () => {} },
      BrowserWindow: Win, ipcMain: { handle: () => {} }, clipboard: { readText: async () => '', writeText: async () => {} } },
    control, mouse, files, log: () => {}, settings: () => ({ phoneSide: 'right', phoneSpot: 'bottom' }), baseWeb: () => ({}), uiFile: (f) => f,
    userDir: tmp, clipPC: { info: async () => null }
  });
  return { bridge, mouse, log, shown };
}

test('still holding the button: the card is pressed under the pointer, and the drag carries on', async () => {
  const t = setup(false);
  t.mouse.emit('line', 'enter 0.500');
  t.mouse.emit('line', 'b 1');                // pressed on the phone
  t.log.length = 0;
  t.mouse.emit('line', 'leave drag');
  await wait(3500);
  assert.deepStrictEqual(t.shown[0], ['Bringing it over…'], 'a card says it\'s coming straight away');
  const rel = t.log.indexOf('release');
  assert.ok(rel >= 0, 'the phone was let go (over the drop spot)');
  assert.ok(t.log.some((l) => /^mouse 4000 8000/.test(l)), 'then its pointer tucked away');
  assert.deepStrictEqual(t.shown[t.shown.length - 1], ['O05A4811.jpg']);
  const card = t.log.filter((l) => /^card at/.test(l)).pop();
  assert.strictEqual(card, 'card at 1620,648', 'the card under the pointer, kept on the screen');
  assert.strictEqual(t.log.filter((l) => /^press/.test(l)).pop(), 'press 1770,700', 'pressed in the middle of the card');
  t.bridge.stop();
});

test('let go before it arrived: no press, the card waits in the corner', async () => {
  const t = setup(true);
  t.mouse.emit('line', 'enter 0.500');
  t.mouse.emit('line', 'leave drag');
  t.mouse.emit('line', 'drag up');
  await wait(3500);
  assert.ok(!t.log.some((l) => /^press/.test(l)));
  assert.deepStrictEqual(t.shown[t.shown.length - 1], ['O05A4811.jpg']);
  t.bridge.stop();
});

run();
