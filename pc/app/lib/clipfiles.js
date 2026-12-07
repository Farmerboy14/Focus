'use strict';
// Files and pictures on the clipboard shared with the phone beside the screen (text goes by phonebridge.js).
//   PC to phone: when the mouse crosses onto the phone, whatever file(s) or picture was copied on the PC since last
//   time is sent to Focus on the phone (ClipProvider) and put on the phone's clipboard, ready to paste.
//   Phone to PC: when the mouse comes back, if the phone's clipboard holds a new file or picture (and not text),
//   Focus on the phone saves it (ClipActivity) and the PC puts it on its own clipboard: a picture as a picture,
//   anything else as a file to paste into a folder or an email.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PKG = 'com.caleb.focus';
const AUTH = 'content://com.caleb.focus.clip';
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_FILES = 10;

/** Quotes for the phone's shell. */
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
/** A name the phone accepts (ClipProvider.okName), kept readable. */
function phoneName(n) {
  let s = String(n || 'Copied').replace(/[\/\\\0]/g, '_').replace(/^\.+/, '');
  if (!s) s = 'Copied';
  if (s.length > 120) { const ext = path.extname(s); s = s.slice(0, 120 - ext.length) + ext; }
  return s;
}
/** The first path in Windows' FileNameW clipboard format (UTF-16, ends in a null). */
function firstPath(buf) {
  if (!buf || buf.length < 4) return '';
  const s = buf.toString('utf16le');
  const i = s.indexOf('\0');
  return (i < 0 ? s : s.slice(0, i)).trim();
}
/** PowerShell: a script run as -EncodedCommand (no quoting trouble with paths), output in UTF-8. */
function encoded(script) { return Buffer.from('[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' + script, 'utf16le').toString('base64'); }
function psList(paths) { return '@(' + paths.map(function (p) { return "'" + String(p).replace(/'/g, "''") + "'"; }).join(',') + ')'; }

function makeClipFiles(o) {
  // o: { adb(), serial(), clipboard, nativeImage, userDir, log, enabled() }
  const cache = path.join(o.userDir, 'clip-files');
  let lastSig = '';           // what's on the PC clipboard that the phone already has (or that came from it)
  let busy = false, lastGrab = 0;

  function run(args, opts) {
    opts = opts || {};
    return o.adb().then(function (exe) {
      if (!exe) return { code: -1, out: Buffer.alloc(0), err: 'no adb' };
      return new Promise(function (resolve) {
        let c;
        try { c = spawn(exe, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, out: Buffer.alloc(0), err: e.message }); return; }
        const out = [], err = [];
        const t = setTimeout(function () { try { c.kill(); } catch (e) { } }, opts.ms || 30000);
        c.stdout.on('data', function (d) { out.push(d); });
        c.stderr.on('data', function (d) { err.push(d); });
        c.on('error', function (e) { err.push(Buffer.from(e.message)); });
        c.on('exit', function (code) { clearTimeout(t); resolve({ code: code, out: Buffer.concat(out), err: Buffer.concat(err).toString() }); });
        if (opts.input) { const r = fs.createReadStream(opts.input); r.on('error', function () { try { c.stdin.end(); } catch (e) { } }); r.pipe(c.stdin); }
        else { try { c.stdin.end(); } catch (e) { } }
      });
    });
  }
  function ps(script, ms) {
    return new Promise(function (resolve) {
      if (process.platform !== 'win32') { resolve(''); return; }
      let out = '', c;
      try { c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded(script)], { windowsHide: true }); } catch (e) { resolve(''); return; }
      const t = setTimeout(function () { try { c.kill(); } catch (e) { } }, ms || 15000);
      c.stdout.on('data', function (d) { out += d; });
      c.on('error', function () { });
      c.on('exit', function () { clearTimeout(t); resolve(out); });
    });
  }

  /** What's on the PC clipboard, if it's files or a picture: { sig, kind, first | image }. */
  function onPC() {
    const cb = o.clipboard;
    let first = '';
    try { first = firstPath(cb.readBuffer('FileNameW')); } catch (e) { }
    if (first) {
      let m = 0;
      try { m = fs.statSync(first).mtimeMs; } catch (e) { }
      return { sig: 'f:' + first + ':' + m, kind: 'files', first: first };
    }
    let img = null;
    try { img = cb.readImage(); } catch (e) { }
    if (img && !img.isEmpty()) {
      const bmp = img.toBitmap();
      return { sig: 'i:' + crypto.createHash('sha1').update(bmp).digest('hex'), kind: 'image', image: img };
    }
    return null;
  }

  async function filesOnPC() {
    const out = await ps('Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }');
    return out.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
  }

  /** The mouse went onto the phone: send what was copied on the PC, if it's files or a picture and new. */
  async function toPhone() {
    if (busy || !o.enabled()) return;
    const c = onPC();
    if (!c || c.sig === lastSig) return;
    busy = true;
    try {
      lastSig = c.sig;
      let files = [];
      if (c.kind === 'image') {
        fs.mkdirSync(cache, { recursive: true });
        const f = path.join(cache, 'Copied picture ' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.png');
        fs.writeFileSync(f, c.image.toPNG());
        files = [f];
      } else {
        files = (await filesOnPC()).filter(function (p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
        if (!files.length && c.first) { try { if (fs.statSync(c.first).isFile()) files = [c.first]; } catch (e) { } }
      }
      files = files.slice(0, MAX_FILES);
      const total = files.reduce(function (n, p) { try { return n + fs.statSync(p).size; } catch (e) { return n; } }, 0);
      if (!files.length) return;
      if (total > MAX_BYTES) { o.log('clipboard: copied files are too big to send to the phone (' + Math.round(total / 1e6) + ' MB)'); return; }
      const s = await o.serial();
      if (s.error) return;
      const names = [], used = {};
      for (const p of files) {
        let n = phoneName(path.basename(p));
        for (let i = 2; used[n]; i++) { const ext = path.extname(n); n = phoneName(path.basename(p, ext) + ' (' + i + ')' + ext); }
        used[n] = true;
        const r = await run(['-s', s.serial, 'exec-in', 'content write --uri ' + q(AUTH + '/in/' + encodeURIComponent(n))], { input: p, ms: Math.max(30000, total / 500) });
        if (r.code !== 0) { o.log('clipboard: couldn\'t send ' + n + ' to the phone: ' + (r.err || r.out.toString()).trim().split('\n').pop()); continue; }
        names.push(n);
      }
      if (!names.length) return;
      await run(['-s', s.serial, 'shell', 'am start -n ' + PKG + '/.ClipActivity --es op set --es names ' + q(names.join('/'))], { ms: 15000 });
      o.log('clipboard: ' + names.length + ' ' + (c.kind === 'image' ? 'picture' : 'file' + (names.length > 1 ? 's' : '')) + ' on the phone\'s clipboard');
    } catch (e) { o.log('clipboard: ' + e.message); }
    finally { busy = false; }
  }

  /** The mouse came back and the phone's clipboard isn't text: bring a new file or picture over to the PC. */
  async function fromPhone() {
    if (busy || !o.enabled() || Date.now() - lastGrab < 6000) return;
    busy = true;
    lastGrab = Date.now();
    try {
      const s = await o.serial();
      if (s.error) return;
      const token = crypto.randomBytes(6).toString('hex');
      await run(['-s', s.serial, 'shell', 'am start -n ' + PKG + '/.ClipActivity --es op grab --es token ' + token], { ms: 15000 });
      let latest = null;
      for (let i = 0; i < 16 && !latest; i++) {
        await new Promise(function (r) { setTimeout(r, 300); });
        const r = await run(['-s', s.serial, 'exec-out', 'content read --uri ' + q(AUTH + '/out/latest.json')], { ms: 8000 });
        try { const j = JSON.parse(r.out.toString('utf8')); if (j.token === token) latest = j; } catch (e) { }
      }
      if (!latest || latest.status !== 'new' || !Array.isArray(latest.items) || !latest.items.length) return;
      const dir = path.join(cache, 'from-phone-' + Date.now());
      fs.mkdirSync(dir, { recursive: true });
      const got = [];
      for (const it of latest.items.slice(0, MAX_FILES)) {
        const name = phoneName(it.name);
        const r = await run(['-s', s.serial, 'exec-out', 'content read --uri ' + q(AUTH + '/out/' + encodeURIComponent(name))], { ms: 120000 });
        if (r.code !== 0 || !r.out.length) continue;
        const f = path.join(dir, name);
        fs.writeFileSync(f, r.out);
        got.push({ path: f, mime: String(it.mime || '') });
      }
      if (!got.length) return;
      if (got.length === 1 && /^image\/(png|jpeg)$/.test(got[0].mime) && o.nativeImage) {
        const img = o.nativeImage.createFromPath(got[0].path);
        if (!img.isEmpty()) {
          o.clipboard.writeImage(img);
          const now = onPC();
          lastSig = now ? now.sig : lastSig;
          o.log('clipboard: a picture from the phone is ready to paste');
          tidy();
          return;
        }
      }
      await ps('Set-Clipboard -LiteralPath ' + psList(got.map(function (g) { return g.path; })));
      const now = onPC();
      lastSig = now ? now.sig : lastSig;
      o.log('clipboard: ' + got.length + ' file' + (got.length > 1 ? 's' : '') + ' from the phone ready to paste');
      tidy();
    } catch (e) { o.log('clipboard: ' + e.message); }
    finally { busy = false; }
  }

  /** Keeps the last few copies only. */
  function tidy() {
    try {
      const dirs = fs.readdirSync(cache).filter(function (d) { return d.indexOf('from-phone-') === 0; }).sort();
      dirs.slice(0, Math.max(0, dirs.length - 5)).forEach(function (d) { try { fs.rmSync(path.join(cache, d), { recursive: true, force: true }); } catch (e) { } });
      fs.readdirSync(cache).filter(function (f) { return /^Copied picture .*\.png$/.test(f); }).sort().slice(0, -3)
        .forEach(function (f) { try { fs.unlinkSync(path.join(cache, f)); } catch (e) { } });
    } catch (e) { }
  }

  return {
    toPhone: toPhone,
    fromPhone: fromPhone,
    /** What's on the PC clipboard now counts as already shared (on connecting, so old copies aren't sent). */
    settle: function () { const c = onPC(); lastSig = c ? c.sig : ''; }
  };
}

module.exports = { makeClipFiles, phoneName, firstPath, encoded, psList };
