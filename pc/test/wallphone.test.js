'use strict';
// Sending the photo wall to the phone: only what's missing goes, a changed photo goes again, what's gone from the
// PC goes from the phone, and an old phone app (no wall yet) is left alone for a while.
const assert = require('assert');
const { makeWallPhone, phoneName } = require('../app/lib/wallphone');

assert.strictEqual(phoneName(0, '01.jpg', 1765000000123.4), '00_01~1765000000123.jpg');
assert.strictEqual(phoneName(3, 'IMG 1234 (2).JPG', 5), '03_IMG-1234-2~5.jpg');
assert.strictEqual(phoneName(12, '...png', 7), '12_photo~7.jpg');
// what the phone accepts (Wall.NAME in Wall.java)
const NAME = /^[0-9]{2,3}_[A-Za-z0-9_-]{1,60}~[0-9]{1,15}\.jpg$/;
['01.jpg', 'IMG 1234 (2).JPG', 'é-ü.webp', 'x'.repeat(200) + '.jpg'].forEach(function (id, i) { assert(NAME.test(phoneName(i, id, Date.now())), phoneName(i, id, Date.now())); });

function fakePhone(opts) {
  const phone = { files: new Map(), writes: 0, calls: [] };
  phone.run = async function (args) {
    const cmd = args[args.length - 1];
    phone.calls.push(args[2] + ' ' + cmd.split(' ')[0]);
    if (opts && opts.old) return { code: 0, out: Buffer.from('Error while accessing provider:com.caleb.focus.media\njava.io.FileNotFoundException: wall.txt'), err: '' };
    if (args[2] === 'exec-out' && /wall\.txt/.test(cmd)) return { code: 0, out: Buffer.from([...phone.files.keys()].map((n) => n + '\n').join('')), err: '' };
    if (args[2] === 'exec-in') {
      const m = /\/wall-([^']+)'/.exec(cmd);
      assert(m && NAME.test(m[1]), 'a name the phone takes: ' + cmd);
      phone.files.set(m[1], true); phone.writes++;
      return { code: 0, out: Buffer.alloc(0), err: '' };
    }
    if (args[2] === 'shell' && /wall_keep/.test(cmd)) {
      const keep = /--arg '([^']*)'/.exec(cmd)[1].split('|');
      [...phone.files.keys()].forEach((n) => { if (!keep.includes(n)) phone.files.delete(n); });
      return { code: 0, out: Buffer.from('Result: Bundle[{ok=true}]'), err: '' };
    }
    throw new Error('unexpected ' + args.join(' '));
  };
  return phone;
}

(async function () {
  let files = [{ id: '01.jpg', v: 100 }, { id: '02.jpg', v: 200 }, { id: '03.jpg', v: 300 }];
  let live = true, converted = 0;
  const logs = [];
  const phone = fakePhone();
  const w = makeWallPhone({
    run: phone.run, serial: async () => ({ serial: 'P1' }), live: () => live, files: () => files, dir: '/wall',
    convert: async (f) => { converted++; return Buffer.from('jpeg of ' + f); }, log: (m) => logs.push(m)
  });
  assert.strictEqual(await w.sync(false), 'synced:3');
  assert.deepStrictEqual([...phone.files.keys()].sort(), ['00_01~100.jpg', '01_02~200.jpg', '02_03~300.jpg']);
  assert.strictEqual(await w.sync(false), 'same', 'nothing new: it doesn\'t even ask the phone');
  // a photo changed and one went: only the changed one goes, the gone one goes from the phone
  files = [{ id: '01.jpg', v: 100 }, { id: '02.jpg', v: 250 }];
  assert.strictEqual(await w.sync(false), 'synced:1');
  assert.deepStrictEqual([...phone.files.keys()].sort(), ['00_01~100.jpg', '01_02~250.jpg']);
  assert.strictEqual(converted, 4);
  // the phone was wiped (reinstalled): a forced look sends them all again
  phone.files.clear();
  assert.strictEqual(await w.sync(true), 'synced:2');
  // not connected: nothing happens
  live = false;
  files = [{ id: '09.jpg', v: 1 }];
  assert.strictEqual(await w.sync(false), 'not-live');
  live = true;
  // no photos left on the PC: the phone's go too
  files = [];
  assert.strictEqual(await w.sync(false), 'synced:0');
  assert.strictEqual(phone.files.size, 0);

  // an old phone app: said once, then left alone
  const old = fakePhone({ old: true });
  const logs2 = [];
  const w2 = makeWallPhone({ run: old.run, serial: async () => ({ serial: 'P1' }), live: () => true, files: () => [{ id: 'a.jpg', v: 1 }], dir: '/w',
    convert: async () => Buffer.from('x'), log: (m) => logs2.push(m) });
  assert.strictEqual(await w2.sync(false), 'old-phone');
  assert.strictEqual(await w2.sync(false), 'old-phone');
  assert.strictEqual(old.calls.length, 1, 'it asked the old phone only once');
  assert.strictEqual(logs2.length, 1);
  console.log('wallphone: ok');
})().catch((e) => { console.error(e); process.exit(1); });
