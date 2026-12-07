'use strict';
// Files and pictures on the shared clipboard, against a pretend phone (a fake adb that keeps the phone's
// ClipProvider folders in a temp dir and plays ClipActivity's part).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./harness');
const { makeClipFiles, phoneName, firstPath, psList } = require('../app/lib/clipfiles');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-cf-'));
const phone = path.join(tmp, 'phone');
fs.mkdirSync(path.join(phone, 'in'), { recursive: true });
fs.mkdirSync(path.join(phone, 'out'), { recursive: true });
const calls = path.join(tmp, 'calls.txt');
const adb = path.join(tmp, 'adb');
// The pretend phone. "content write/read" work on its folders; "am start ... op grab" copies whatever is in
// phone/clip (the phone's clipboard, when it holds a file) to out/ and writes latest.json, like ClipActivity.
fs.writeFileSync(adb, `#!/bin/bash
echo "$@" >> "${calls}"
P="${phone}"
if [ "$1" = "-s" ]; then shift 2; fi
mode="$1"; shift
cmd="$*"
dec() { python3 -c 'import sys,urllib.parse;print(urllib.parse.unquote(sys.argv[1]))' "$1"; }
uri=$(echo "$cmd" | sed -n "s/.*--uri '\\{0,1\\}content:\\/\\/com.caleb.focus.clip\\/\\([a-z]*\\)\\/\\([^']*\\)'\\{0,1\\}.*/\\1|\\2/p")
case "$cmd" in
  "content write"*) d=\${uri%%|*}; n=$(dec "\${uri#*|}"); cat > "$P/$d/$n" ;;
  "content read"*) d=\${uri%%|*}; n=$(dec "\${uri#*|}"); cat "$P/$d/$n" 2>/dev/null || exit 1 ;;
  *"op set"*) echo "$cmd" > "$P/lastset" ;;
  *"op grab"*)
    t=$(echo "$cmd" | sed -n 's/.*--es token \\([0-9a-f]*\\).*/\\1/p')
    if [ -f "$P/clip/name" ]; then
      n=$(cat "$P/clip/name"); cp "$P/clip/data" "$P/out/$n"
      printf '{"token":"%s","status":"new","items":[{"name":"%s","mime":"%s","size":3}]}' "$t" "$n" "$(cat $P/clip/mime)" > "$P/out/latest.json"
      rm -f "$P/clip/name"
    else printf '{"token":"%s","status":"same"}' "$t" > "$P/out/latest.json"; fi ;;
esac
`);
fs.chmodSync(adb, 0o755);

function fakeImage(bytes) {
  return { isEmpty: () => !bytes, toBitmap: () => Buffer.from(bytes || ''), toPNG: () => Buffer.from('PNG' + bytes) };
}
const pc = { fileNameW: null, image: null, written: null };
const clipboard = {
  readBuffer: (f) => (f === 'FileNameW' && pc.fileNameW ? Buffer.from(pc.fileNameW + '\0', 'utf16le') : Buffer.alloc(0)),
  readImage: () => pc.image || fakeImage(''),
  writeImage: (img) => { pc.written = img; pc.image = img; pc.fileNameW = null; }
};
const logs = [];
const cf = makeClipFiles({
  adb: async () => adb, serial: async () => ({ serial: '192.168.1.174:5555' }), clipboard,
  nativeImage: { createFromPath: (p) => Object.assign(fakeImage(fs.readFileSync(p, 'utf8')), { from: p }) },
  userDir: tmp, log: (m) => logs.push(m), enabled: () => true
});

test('names and paths', () => {
  assert.strictEqual(phoneName('../a/b.png'), '.._a_b.png'.replace(/^\.+/, ''));
  assert.strictEqual(phoneName('.hidden'), 'hidden');
  assert.strictEqual(firstPath(Buffer.from('C:\\x\\a b.pdf\0junk', 'utf16le')), 'C:\\x\\a b.pdf');
  assert.strictEqual(psList(["C:\\it's.txt", 'D:\\b']), "@('C:\\it''s.txt','D:\\b')");
});

test('a picture copied on the PC is on the phone\'s clipboard once the mouse crosses, and only once', async () => {
  cf.settle();
  pc.image = fakeImage('pixels');
  await cf.toPhone();
  const sent = fs.readdirSync(path.join(phone, 'in'));
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0], /^Copied picture .*\.png$/);
  assert.strictEqual(fs.readFileSync(path.join(phone, 'in', sent[0]), 'utf8'), 'PNGpixels', 'the picture, byte for byte');
  assert.match(fs.readFileSync(path.join(phone, 'lastset'), 'utf8'), /ClipActivity --es op set --es names 'Copied picture .*\.png'/);
  fs.unlinkSync(path.join(phone, 'lastset'));
  await cf.toPhone();
  assert.ok(!fs.existsSync(path.join(phone, 'lastset')), 'crossing again doesn\'t send it again');
});

test('a file copied on the PC goes across with its name', async () => {
  const f = path.join(tmp, 'Quote.pdf');
  fs.writeFileSync(f, '%PDF');
  pc.image = null; pc.fileNameW = f;
  await cf.toPhone();
  assert.strictEqual(fs.readFileSync(path.join(phone, 'in', 'Quote.pdf'), 'utf8'), '%PDF');
  assert.match(fs.readFileSync(path.join(phone, 'lastset'), 'utf8'), /--es names 'Quote.pdf'/);
  assert.match(fs.readFileSync(calls, 'utf8'), /exec-in content write --uri 'content:\/\/com.caleb.focus.clip\/in\/Quote.pdf'/);
});

test('a picture copied on the phone is ready to paste on the PC, and isn\'t sent back', async () => {
  fs.mkdirSync(path.join(phone, 'clip'), { recursive: true });
  fs.writeFileSync(path.join(phone, 'clip', 'data'), 'cat');
  fs.writeFileSync(path.join(phone, 'clip', 'name'), 'cat photo.jpg');
  fs.writeFileSync(path.join(phone, 'clip', 'mime'), 'image/jpeg');
  await cf.fromPhone();
  assert.ok(pc.written, logs.join('\n'));
  assert.strictEqual(path.basename(pc.written.from), 'cat photo.jpg');
  assert.ok(logs.some((l) => /picture from the phone is ready to paste/.test(l)));
  fs.unlinkSync(path.join(phone, 'lastset'));
  await cf.toPhone();
  assert.ok(!fs.existsSync(path.join(phone, 'lastset')), 'the phone\'s own picture isn\'t sent back to it');
});

test('nothing new on the phone: nothing changes on the PC', async () => {
  pc.written = null;
  await new Promise((r) => setTimeout(r, 6100));   // it waits a little between looks
  await cf.fromPhone();
  assert.strictEqual(pc.written, null);
});

run();
