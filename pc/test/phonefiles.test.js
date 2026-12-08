'use strict';
// Files between the phone and the PC over adb, against a fake adb: listing the phone's newest files, copying one
// here for dragging out, and sending PC files to the phone's Download folder without clobbering anything.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./harness');
const { makePhoneFiles, parseList, freeName, kindOf } = require('../app/lib/phonefiles');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-pf-'));
const phone = path.join(tmp, 'phone');          // stands in for /sdcard
const calls = path.join(tmp, 'calls.txt');
fs.mkdirSync(path.join(phone, 'DCIM', 'Camera'), { recursive: true });
fs.mkdirSync(path.join(phone, 'Download'), { recursive: true });
fs.mkdirSync(path.join(phone, 'Pictures', 'Screenshots'), { recursive: true });
fs.writeFileSync(path.join(phone, 'DCIM', 'Camera', 'PXL_1.jpg'), Buffer.alloc(3000, 1));
fs.writeFileSync(path.join(phone, 'Pictures', 'Screenshots', 'Screenshot_2.png'), Buffer.alloc(500, 2));
fs.writeFileSync(path.join(phone, 'Download', 'menu.pdf'), Buffer.alloc(800, 3));
fs.writeFileSync(path.join(phone, 'Download', 'notes.txt'), 'hi');
fs.utimesSync(path.join(phone, 'DCIM', 'Camera', 'PXL_1.jpg'), 1000, 3000);
fs.utimesSync(path.join(phone, 'Pictures', 'Screenshots', 'Screenshot_2.png'), 1000, 2000);
fs.utimesSync(path.join(phone, 'Download', 'menu.pdf'), 1000, 1000);
fs.utimesSync(path.join(phone, 'Download', 'notes.txt'), 1000, 4000);

// A fake adb: devices, connect, shell (the listing and ls run on a fake /sdcard), pull and push.
const adb = path.join(tmp, 'adb');
fs.writeFileSync(adb, `#!/bin/bash
echo "$@" >> "${calls}"
if [ "$1" = "-s" ]; then shift 2; fi
case "$1" in
  devices) echo "List of devices attached"; cat "${tmp}/devices" 2>/dev/null || printf '192.168.1.172:5555\\tdevice\\n' ;;
  connect) echo "already connected to $2" ;;
  shell) shift; cmd="$*"; cmd="\${cmd//\\/sdcard/${phone.replace(/\//g, '\\/')}}"; bash -c "$cmd" ;;
  pull) src="\${3/\\/sdcard/${phone}}"; cp "$src" "$4" ;;
  push) dst="\${3/\\/sdcard/${phone}}"; cp "$2" "$dst" ;;
esac
`);
fs.chmodSync(adb, 0o755);
const settings = { phoneWifi: true, phoneAddr: '192.168.1.172:5555' };
const logs = [];
const pf = makePhoneFiles({ adb: async () => adb, settings: () => settings, userDir: tmp, log: (m) => logs.push(m), nativeImage: null });

test('kinds by name', () => {
  assert.strictEqual(kindOf('PXL_20261207.jpg'), 'image');
  assert.strictEqual(kindOf('clip.MP4'), 'video');
  assert.strictEqual(kindOf('menu.pdf'), 'file');
});

test('the listing parses newest first, skips hidden files and duplicates', () => {
  const items = parseList('10|5|Download/a.pdf\n30|7|DCIM/Camera/b.jpg\n30|7|DCIM/Camera/b.jpg\n20|1|Download/.pending-c\nbad line\n');
  assert.deepStrictEqual(items.map((i) => i.name), ['b.jpg', 'a.pdf']);
  assert.strictEqual(items[0].remote, '/sdcard/DCIM/Camera/b.jpg');
  assert.strictEqual(items[0].folder, 'DCIM/Camera');
});

test('names that would clobber a file on the phone get a number', () => {
  assert.strictEqual(freeName('a.jpg', []), 'a.jpg');
  assert.strictEqual(freeName('a.jpg', ['a.jpg']), 'a (2).jpg');
  assert.strictEqual(freeName('a.jpg', ['a.jpg', 'a (2).jpg']), 'a (3).jpg');
});

test('lists the phone\'s newest files over Wi-Fi', async () => {
  const r = await pf.list();
  assert.ok(r.items, JSON.stringify(r));
  assert.deepStrictEqual(r.items.map((i) => i.name), ['notes.txt', 'PXL_1.jpg', 'Screenshot_2.png', 'menu.pdf']);
  assert.ok(fs.readFileSync(calls, 'utf8').indexOf('connect 192.168.1.172:5555') >= 0, 'connects to the saved Wi-Fi address first');
  assert.ok(r.items.every((i) => !i.ready));
  assert.deepStrictEqual(pf.autoIds(r.items).length, 2, 'the two pictures are fetched on their own');
});

test('copies a file here so it can be dragged out', async () => {
  const r = await pf.list();
  const photo = r.items.find((i) => i.name === 'PXL_1.jpg');
  const f = await pf.fetch(photo.id);
  assert.ok(f.item && f.item.ready, JSON.stringify(f));
  const local = pf.local(photo.id);
  assert.ok(local && fs.readFileSync(local).length === 3000);
  assert.ok(local.indexOf(path.join(tmp, 'phone-files')) === 0, 'kept in Focus\'s own folder');
  const again = await pf.list();
  assert.ok(again.items.find((i) => i.name === 'PXL_1.jpg').ready, 'and it stays copied');
});

test('sends PC files to the phone\'s Download folder without clobbering, and tells the phone', async () => {
  const a = path.join(tmp, 'menu.pdf'); fs.writeFileSync(a, 'new menu');
  const b = path.join(tmp, 'logo.png'); fs.writeFileSync(b, 'png');
  fs.writeFileSync(calls, '');
  const r = await pf.push([a, b, path.join(tmp, 'missing.txt')]);
  assert.deepStrictEqual(r.sent, ['menu (2).pdf', 'logo.png']);
  assert.deepStrictEqual(r.failed, ['missing.txt']);
  assert.strictEqual(fs.readFileSync(path.join(phone, 'Download', 'menu (2).pdf'), 'utf8'), 'new menu');
  assert.strictEqual(fs.readFileSync(path.join(phone, 'Download', 'menu.pdf')).length, 800, 'the one already there is untouched');
  assert.ok(/MEDIA_SCANNER_SCAN_FILE/.test(fs.readFileSync(calls, 'utf8')), 'asks the phone to show it in Photos and Files');
});

test('a phone asking to allow this PC says so', async () => {
  pf.forget();
  fs.writeFileSync(path.join(tmp, 'devices'), '192.168.1.172:5555\tunauthorized\n');
  const r = await pf.list();
  assert.ok(/Allow/.test(r.error), r.error);
  fs.writeFileSync(path.join(tmp, 'devices'), '');
  pf.forget();
  const r2 = await pf.push([path.join(tmp, 'logo.png')]);
  assert.ok(/isn't connected/.test(r2.error), r2.error);
  fs.unlinkSync(path.join(tmp, 'devices'));
  pf.forget();
});

test('no adb: says where it comes from', async () => {
  const none = makePhoneFiles({ adb: async () => null, settings: () => settings, userDir: tmp, log: () => {}, nativeImage: null });
  const r = await none.list();
  assert.ok(/adb/.test(r.error), r.error);
});

test('only your phone is picked, never another device plugged into the PC', () => {
  const { pick } = require('../app/lib/phonefiles');
  const st = { phoneAddr: '192.168.1.174:5555', phoneId: '4C011JEC204821' };
  assert.strictEqual(pick(['R9TX30NEPMA', '192.168.1.174:5555'], st), '192.168.1.174:5555', 'yours over Wi-Fi first');
  assert.strictEqual(pick(['R9TX30NEPMA'], st), null, 'Wi-Fi gone and only another device plugged in: not that one');
  assert.strictEqual(pick(['R9TX30NEPMA', '4C011JEC204821'], st), '4C011JEC204821', 'yours by cable');
  assert.strictEqual(pick(['R9TX30NEPMA'], { phoneAddr: '192.168.1.174:5555' }), null, 'not learned yet: still no guessing');
  assert.strictEqual(pick(['R9TX30NEPMA'], {}), 'R9TX30NEPMA', 'never set up: whatever is plugged in');
});

run();
