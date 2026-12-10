'use strict';
// Files and pictures on the shared clipboard, against a pretend phone (a fake adb that keeps the phone's
// ClipProvider folders in a temp dir and plays ClipActivity's part).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./harness');
const { makeClipFiles, phoneName, psList, psSetImage, psSaveImage, psSetFiles } = require('../app/lib/clipfiles');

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
  *"DropActivity"*)
    t=$(echo "$cmd" | sed -n 's/.*--es token \\([0-9a-f]*\\).*/\\1/p')
    echo "$t" > "$P/droptoken" ;;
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

// The PC's clipboard as the mouse helper and PowerShell see it.
const pc = { seq: 1, files: [], picture: null, private: false, set: null };
const winClip = {
  info: async () => ({ seq: pc.seq, files: pc.files.length > 0, image: !!pc.picture, text: false, private: pc.private }),
  getFiles: async () => pc.files.slice(),
  saveImage: async (p) => { if (!pc.picture) return false; fs.writeFileSync(p, pc.picture); return true; },
  setImage: async (p) => { pc.set = { image: p }; pc.seq++; pc.picture = fs.readFileSync(p); pc.files = []; return true; },
  setFiles: async (ps) => { pc.set = { files: ps }; pc.seq++; pc.files = ps.slice(); pc.picture = null; return true; }
};
const copy = (what) => { pc.seq++; pc.files = what.files || []; pc.picture = what.picture || null; pc.private = !!what.private; };
const logs = [];
const cf = makeClipFiles({
  adb: async () => adb, serial: async () => ({ serial: '192.168.1.174:5555' }), pc: winClip,
  userDir: tmp, log: (m) => logs.push(m), enabled: () => true
});

test('names, and the PowerShell that reads and writes Windows\' clipboard', () => {
  assert.strictEqual(phoneName('../a/b.png'), '_a_b.png');
  assert.strictEqual(phoneName('.hidden'), 'hidden');
  assert.strictEqual(psList(["C:\\it's.txt", 'D:\\b']), "@('C:\\it''s.txt','D:\\b')");
  assert.match(psSetImage("C:\\x\\cat's.png"), /FromFile\(\$p, \$true\).*SetImage.*SetData\('PNG'.*SetDataObject\(\$d, \$true\)/, 'in true colours (its colour profile honoured)');
  assert.match(psSetImage('C:\\x\\a.png'), /\$p = 'C:\\x\\a.png'/);
  assert.match(psSaveImage('C:\\a.png'), /GetDataPresent\('PNG'\).*ContainsImage/);
  assert.match(psSetFiles(['C:\\a b.pdf']), /^Set-Clipboard -LiteralPath @\('C:\\a b.pdf'\)/);
});

test('a picture copied on the PC is on the phone\'s clipboard once the mouse crosses, and only once', async () => {
  await cf.settle();
  await cf.toPhone();
  assert.ok(!fs.existsSync(path.join(phone, 'lastset')), 'nothing new copied: nothing sent');
  copy({ picture: Buffer.from('PNGpixels') });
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
  copy({ files: [f] });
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
  assert.ok(pc.set && pc.set.image, logs.join('\n'));
  assert.strictEqual(path.basename(pc.set.image), 'cat photo.jpg');
  assert.strictEqual(fs.readFileSync(pc.set.image, 'utf8'), 'cat');
  assert.ok(logs.some((l) => /a picture from the phone ready to paste/.test(l)), logs.join('\n'));
  fs.unlinkSync(path.join(phone, 'lastset'));
  await cf.toPhone();
  assert.ok(!fs.existsSync(path.join(phone, 'lastset')), 'the phone\'s own picture isn\'t sent back to it');
});

test('a password manager\'s private copy stays on the PC', async () => {
  copy({ files: [path.join(tmp, 'Quote.pdf')], private: true });
  await cf.toPhone();
  assert.ok(!fs.existsSync(path.join(phone, 'lastset')));
});

test('nothing new on the phone: nothing changes on the PC, and it stops looking for a while', async () => {
  pc.set = null;
  await new Promise((r) => setTimeout(r, 6100));   // it waits a little between looks
  await cf.fromPhone();
  assert.strictEqual(pc.set, null);
  const looks = () => (fs.readFileSync(calls, 'utf8').match(/op grab/g) || []).length;
  const n = looks();
  await new Promise((r) => setTimeout(r, 6100));
  await cf.fromPhone();
  assert.strictEqual(looks(), n, 'the same picture: no looking again for a minute (each look opens Focus over the phone)');
  cf.phoneText();
  await cf.fromPhone();
  assert.strictEqual(looks(), n + 1, 'text copied on the phone since: looks again');
});

test('dragged off the phone: the drop spot opens, the phone lets go over it, and the file comes across', async () => {
  let released = 0;
  // the phone: when it's let go, whatever was being dragged lands on the drop spot
  const land = () => {
    released++;
    const t = fs.readFileSync(path.join(phone, 'droptoken'), 'utf8').trim();
    fs.writeFileSync(path.join(phone, 'out', 'O05A4811.jpg'), 'family');
    fs.writeFileSync(path.join(phone, 'out', 'latest.json'), JSON.stringify({ token: t, status: 'new', items: [{ name: 'O05A4811.jpg', mime: 'image/jpeg', size: 6 }] }));
  };
  const r = await cf.dropFromPhone(land);
  assert.strictEqual(released, 1, 'let go once, after the drop spot was opened');
  assert.match(fs.readFileSync(calls, 'utf8'), /am start -n com\.caleb\.focus\/\.DropActivity --es token [0-9a-f]{12}/);
  assert.strictEqual(r.files.length, 1);
  assert.strictEqual(path.basename(r.files[0].path), 'O05A4811.jpg');
  assert.strictEqual(fs.readFileSync(r.files[0].path, 'utf8'), 'family');
  // nothing dropped (an app that won't let its files go): nothing comes, and the phone is let go anyway
  let let2 = 0;
  const none = () => { let2++; const t = fs.readFileSync(path.join(phone, 'droptoken'), 'utf8').trim(); fs.writeFileSync(path.join(phone, 'out', 'latest.json'), JSON.stringify({ token: t, status: 'none' })); };
  assert.strictEqual(await cf.dropFromPhone(none), null);
  assert.strictEqual(let2, 1);
});

run();
