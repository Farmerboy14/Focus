'use strict';
// The mouse and keyboard on the phone: scrcpy's control messages byte for byte, a whole session against a fake
// phone (fake adb + a socket standing in for scrcpy's server), and the key and edge logic in phonebridge.js.
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { test, run } = require('./harness');
const C = require('../app/lib/phonecontrol');
const B = require('../app/lib/phonebridge');

test('UHID create, input and destroy are laid out like scrcpy 3.x', () => {
  const c = C.uhidCreate(2, 'Focus mouse', Buffer.from([1, 2, 3]));
  assert.deepStrictEqual([...c.slice(0, 8)], [12, 0, 2, 0, 0, 0, 0, 11]);
  assert.strictEqual(c.slice(8, 19).toString(), 'Focus mouse');
  assert.deepStrictEqual([...c.slice(19)], [0, 3, 1, 2, 3]);
  assert.deepStrictEqual([...C.uhidInput(2, [1, 0xFF, 5, 0, 0])], [13, 0, 2, 0, 5, 1, 0xFF, 5, 0, 0]);
  assert.deepStrictEqual([...C.uhidDestroy(1)], [14, 0, 1]);
});

test('the mouse descriptor is scrcpy\'s (5-byte reports); the keyboard sends 8-byte reports', () => {
  assert.strictEqual(C.MOUSE_DESC[0], 0x05);
  assert.strictEqual(C.MOUSE_DESC[C.MOUSE_DESC.length - 1], 0xC0);
  assert.strictEqual(C.KEYBOARD_DESC.length > 40, true);
});

test('big movements are split into steps the phone accepts', () => {
  const r = C.mouseReports(1, 300, -20, 2, 0);
  assert.deepStrictEqual(r.map((x) => [x[1] << 24 >> 24, x[2] << 24 >> 24]), [[127, -20], [127, 0], [46, 0]]);
  assert.ok(r.every((x) => x[0] === 1), 'buttons held through every step');
  assert.strictEqual(r[0][3], 2); assert.strictEqual(r[1][3], 0, 'the wheel only once');
  assert.deepStrictEqual(C.mouseReports(0, 0, 0, -1, 0), [[0, 0, 0, 0xFF, 0]]);
});

test('keys: letters, shift, the numpad Enter, and letting go', () => {
  const kb = B.makeKeyboard();
  assert.deepStrictEqual(kb.event(0xA0, false, true), { mods: 0x02, keys: [] });          // left shift
  assert.deepStrictEqual(kb.event(0x41, false, true), { mods: 0x02, keys: [0x04] });      // A
  assert.deepStrictEqual(kb.event(0x31, false, true), { mods: 0x02, keys: [0x04, 0x1E] }); // 1
  assert.deepStrictEqual(kb.event(0x41, false, false), { mods: 0x02, keys: [0x1E] });
  assert.deepStrictEqual(kb.event(0xA0, false, false), { mods: 0, keys: [0x1E] });
  assert.deepStrictEqual(kb.event(0x0D, true, true).keys, [0x1E, 0x58], 'numpad Enter');
  assert.deepStrictEqual(kb.event(0x12, true, true).mods, 0x40, 'right Alt');
  assert.strictEqual(kb.event(0xFF, false, true), null, 'unknown keys are ignored');
  kb.reset();
  assert.deepStrictEqual(kb.event(0x30, false, true), { mods: 0, keys: [0x27] });         // 0
});

test('the edge beside the phone: the rightmost screen\'s right edge, the bottom of it', () => {
  const displays = [{ bounds: { x: -1920, y: 0, width: 1920, height: 1080 } }, { bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];
  const z = B.zoneFor(displays, 'right', 'bottom', (r) => r);
  assert.deepStrictEqual([z.edgeX, z.y1, z.y2, z.cx, z.cy], [1919, 486, 1079, 960, 540]);
  const l = B.zoneFor(displays, 'left', 'side', (r) => r);
  assert.deepStrictEqual([l.edgeX, l.y1, l.y2], [-1920, 0, 1079]);
  const scaled = B.zoneFor([{ bounds: { x: 0, y: 0, width: 1536, height: 864 } }], 'right', 'top', (r) => ({ x: r.x * 1.25, y: r.y * 1.25, width: r.width * 1.25, height: r.height * 1.25 }));
  assert.deepStrictEqual([scaled.edgeX, scaled.y1, scaled.y2], [1919, 0, 593], 'in real pixels at 125%');
});

test('leaving tucks the phone\'s pointer into the far bottom corner; crossing brings it back into view', () => {
  const { EventEmitter } = require('events');
  const calls = [];
  const control = {
    state: () => 'live', onState: () => {}, wake: () => calls.push('wake'), release: () => calls.push('release'),
    mouse: (dx, dy, b) => calls.push(['mouse', dx, dy, b]), keys: () => {}, start: () => {}, stop: () => {}
  };
  const mouse = new EventEmitter();
  Object.assign(mouse, { zone: () => {}, arm: () => {}, alive: () => {}, leave: () => {}, start: () => {}, stop: () => {} });
  const disp = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const electron = {
    screen: { getAllDisplays: () => [disp], getPrimaryDisplay: () => disp, on: () => {} },
    BrowserWindow: function () { throw new Error('no window expected'); },
    ipcMain: { handle: () => {} }
  };
  const settings = { phoneSide: 'right', phoneSpot: 'bottom' };
  const bridge = B.makePhoneBridge({ electron, control, mouse, files: null, log: () => {}, settings: () => settings, baseWeb: () => ({}), uiFile: (f) => f });
  const plat = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { bridge.start(); } finally { Object.defineProperty(process, 'platform', plat); }
  mouse.emit('line', 'enter 0.500');
  assert.deepStrictEqual(calls.slice(0, 2), ['wake', ['mouse', -4000, -400, 0]], 'to the near (left) edge and up out of the corner');
  mouse.emit('line', 'm 5 2');
  mouse.emit('line', 'leave edge');
  assert.deepStrictEqual(calls.slice(-2), ['release', ['mouse', 4000, 8000, 0]], 'buttons let go, then off to the bottom-right corner');
  bridge.stop();
});

test('a whole session against a fake phone: server pushed and started, then a virtual mouse and keyboard', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-pc-'));
  const got = [];
  let conns = 0;
  const server = net.createServer(function (so) {
    conns++;
    if (conns < 2) { so.destroy(); return; }            // not listening yet the first time, like the real server
    so.write(Buffer.from([0]));                         // the dummy byte
    server.phone = so;
    so.on('data', (d) => got.push(d));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const calls = path.join(tmp, 'calls.txt');
  const adb = path.join(tmp, 'adb');
  fs.writeFileSync(adb, `#!/bin/bash
echo "$@" >> "${calls}"
if [ "$1" = "-s" ]; then shift 2; fi
case "$1" in
  push) exit 0 ;;
  forward) echo ${port} ;;
  shell) case "$2" in input*) exit 0 ;; *) sleep 30 ;; esac ;;
esac
`);
  fs.chmodSync(adb, 0o755);
  const scrcpy = path.join(tmp, 'scrcpy');
  fs.writeFileSync(scrcpy, '#!/bin/bash\necho "scrcpy 3.3.4 <https://github.com/Genymobile/scrcpy>"\n');
  fs.chmodSync(scrcpy, 0o755);
  fs.writeFileSync(path.join(tmp, 'scrcpy-server'), 'jar');
  const settings = {};
  const logs = [];
  const ctl = C.makePhoneControl({
    scrcpy: async () => scrcpy, adb: async () => adb, serial: async () => ({ serial: '192.168.1.172:5555' }),
    log: (m) => logs.push(m), settings: () => settings, save: () => {}
  });
  const states = [];
  ctl.onState((s) => states.push(s));
  assert.strictEqual(await ctl.start(), true, logs.join('\n'));
  assert.strictEqual(settings.scrcpyVersion, '3.3.4', 'learned the version');
  const c = fs.readFileSync(calls, 'utf8');
  assert.ok(/push .*scrcpy-server \/data\/local\/tmp\/focus-scrcpy-server\.jar/.test(c), c);
  assert.ok(/forward tcp:0 localabstract:scrcpy_[0-9a-f]{8}/.test(c));
  assert.ok(/com\.genymobile\.scrcpy\.Server 3\.3\.4 scid=[0-9a-f]{8} .*video=false audio=false control=true tunnel_forward=true/.test(c), c);
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(Buffer.concat(got).indexOf(Buffer.from('Focus mouse')), -1, 'no mouse (and no pointer) until it crosses over');
  ctl.mouse(-4000, 0, 0);                               // crossing over: plugged in, then pinned to the edge
  ctl.mouse(10, -5, 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(Buffer.concat(got).indexOf(Buffer.from([13, 0, 2])), -1, 'movement waits while the phone notices the new mouse');
  await new Promise((r) => setTimeout(r, 250));
  ctl.keys(0x02, [0x04]);
  ctl.release();
  await new Promise((r) => setTimeout(r, 100));
  const all = Buffer.concat(got);
  // keyboard (id 1) at once, then the mouse (id 2)
  assert.strictEqual(all[0], 12); assert.strictEqual(all.readUInt16BE(1), 1);
  const m = all.indexOf(Buffer.from('Focus mouse')) - 8;
  assert.strictEqual(all[m], 12); assert.strictEqual(all.readUInt16BE(m + 1), 2);
  const first = all.indexOf(Buffer.from([13, 0, 2, 0, 5]));
  assert.ok(first > m, 'reports only after the mouse exists');
  const steps = [];
  for (let i = first; i >= 0 && i < all.length; i = all.indexOf(Buffer.from([13, 0, 2, 0, 5]), i + 1)) steps.push([...all.slice(i + 5, i + 10)]);
  const moved = steps.slice(0, 33).reduce((a, r) => a + (r[1] << 24 >> 24), 0);
  assert.strictEqual(moved, -3990, 'the saved-up movement all arrives: -4000 then +10');
  assert.strictEqual(steps[0][0], 1, 'with the left button held');
  assert.ok(all.indexOf(Buffer.from([13, 0, 1, 0, 8, 0x02, 0, 0x04, 0, 0, 0, 0, 0])) > 0, 'shift + A');
  assert.ok(all.indexOf(Buffer.from([13, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0])) > 0, 'and everything let go');
  assert.strictEqual(all.indexOf(Buffer.from('Focus mouse'), m + 20), -1, 'plugged in once');
  assert.deepStrictEqual(states.slice(0, 2), ['starting', 'live']);
  assert.ok(/clipboard_autosync=true/.test(c), 'the phone sends what\'s copied on it');
  // the phone's clipboard, arriving in two pieces after a caps-lock light message
  const clips = [];
  ctl.onClipboard((t) => clips.push(t));
  const msg = Buffer.concat([Buffer.from([2, 0, 1, 0, 1, 2]), Buffer.from([0, 0, 0, 0, 10]), Buffer.from('from phone')]);
  server.phone.write(msg.slice(0, 9)); await new Promise((r) => setTimeout(r, 50)); server.phone.write(msg.slice(9));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepStrictEqual(clips, ['from phone']);
  got.length = 0;
  ctl.setClipboard('to phone ✓');
  ctl.getClipboard();
  await new Promise((r) => setTimeout(r, 100));
  const sent = Buffer.concat(got);
  const t = Buffer.from('to phone ✓');
  assert.deepStrictEqual([...sent.slice(0, 14)], [9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, t.length], 'set clipboard: no reply wanted, don\'t paste');
  assert.strictEqual(sent.slice(14, 14 + t.length).toString(), 'to phone ✓');
  assert.deepStrictEqual([...sent.slice(14 + t.length)], [8, 0], 'and asking for the phone\'s');
  ctl.stop();
  server.close();
});

run();
