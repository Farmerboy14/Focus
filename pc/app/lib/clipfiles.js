'use strict';
// Files and pictures on the clipboard shared with the phone beside the screen (text goes by phonebridge.js).
//   PC to phone: when the mouse crosses onto the phone, whatever file(s) or picture was copied on the PC since last
//   time is sent to Focus on the phone (ClipProvider) and put on the phone's clipboard, ready to paste.
//   Phone to PC: when the mouse comes back, if the phone's clipboard holds a new file or picture (and not text),
//   Focus on the phone saves it (ClipActivity) and the PC puts it on its own clipboard: a picture as a picture,
//   anything else as a file to paste into a folder or an email.
// The PC's clipboard is Windows' own here (Electron's clipboard only does text): the mouse helper says what's on it
// and when it changed (phonemouse.js ClipInfo), and PowerShell reads and writes pictures and files.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PKG = 'com.caleb.focus';
const AUTH = 'content://com.caleb.focus.clip';
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_FILES = 10;
const PASTE_AS_PICTURE = /^image\/(png|jpeg|gif|bmp)$/;

/** Quotes for the phone's shell. */
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
/** A name the phone accepts (ClipProvider.okName), kept readable. */
function phoneName(n) {
  let s = String(n || 'Copied').replace(/[\/\\\0]/g, '_').replace(/^\.+/, '');
  if (!s) s = 'Copied';
  if (s.length > 120) { const ext = path.extname(s); s = s.slice(0, 120 - ext.length) + ext; }
  return s;
}
/** A PowerShell string. */
function psq(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }
function psList(paths) { return '@(' + paths.map(psq).join(',') + ')'; }

const PS_GET_FILES = 'Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }';
function psSaveImage(p) {
  return 'Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $p = ' + psq(p) + '; ' +
    '$d = [Windows.Forms.Clipboard]::GetDataObject(); ' +
    'if ($d -and $d.GetDataPresent(\'PNG\')) { $s = $d.GetData(\'PNG\'); $f = [IO.File]::Create($p); $s.CopyTo($f); $f.Close(); \'ok\' } ' +
    'elseif ([Windows.Forms.Clipboard]::ContainsImage()) { [Windows.Forms.Clipboard]::GetImage().Save($p, [Drawing.Imaging.ImageFormat]::Png); \'ok\' }';
}
function psSetImage(p) {
  // the picture as a bitmap (pastes anywhere) and, for a PNG, as PNG too (keeps see-through parts)
  return 'Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $p = ' + psq(p) + '; ' +
    '$img = [Drawing.Image]::FromFile($p, $true); $d = New-Object Windows.Forms.DataObject; $d.SetImage($img); ' +
    'if ($p -like \'*.png\') { $d.SetData(\'PNG\', (New-Object IO.MemoryStream(,[IO.File]::ReadAllBytes($p)))) }; ' +
    '[Windows.Forms.Clipboard]::SetDataObject($d, $true); \'ok\'';
}
function psSetFiles(paths) { return 'Set-Clipboard -LiteralPath ' + psList(paths) + '; \'ok\''; }

/** Runs a PowerShell script (as -EncodedCommand, so paths need no escaping on the command line). */
function powershell(script, ms) {
  return new Promise(function (resolve) {
    if (process.platform !== 'win32') { resolve(''); return; }
    const enc = Buffer.from('[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' + script, 'utf16le').toString('base64');
    let out = '', c;
    try { c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', enc], { windowsHide: true }); } catch (e) { resolve(''); return; }
    const t = setTimeout(function () { try { c.kill(); } catch (e) { } }, ms || 20000);
    c.stdout.on('data', function (d) { out += d; });
    c.on('error', function () { });
    c.on('exit', function () { clearTimeout(t); resolve(out); });
  });
}

/** The PC's clipboard for files and pictures, on Windows. info(): from the mouse helper. */
function windowsClipboard(info) {
  return {
    info: info,
    getFiles: function () { return powershell(PS_GET_FILES).then(function (o) { return o.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean); }); },
    saveImage: function (p) { return powershell(psSaveImage(p)).then(function (o) { return /ok/.test(o); }); },
    setImage: function (p) { return powershell(psSetImage(p)).then(function (o) { return /ok/.test(o); }); },
    setFiles: function (paths) { return powershell(psSetFiles(paths)).then(function (o) { return /ok/.test(o); }); }
  };
}

function makeClipFiles(o) {
  // o: { adb(), serial(), pc (windowsClipboard(...)), userDir, log, enabled() }
  const cache = path.join(o.userDir, 'clip-files');
  const pc = o.pc;
  let lastSeq = null;         // the PC clipboard's change count that the phone already has (or that came from it)
  let busy = false, lastGrab = 0, lastStatus = '';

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
        c.stdin.on('error', function () { });
        if (opts.input) { const r = fs.createReadStream(opts.input); r.on('error', function () { try { c.stdin.end(); } catch (e) { } }); r.pipe(c.stdin); }
        else { try { c.stdin.end(); } catch (e) { } }
      });
    });
  }
  function stamp() { return new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'); }

  /** The mouse went onto the phone: send what was copied on the PC, if it's files or a picture and new. */
  async function toPhone() {
    if (busy || !o.enabled() || !pc) return;
    busy = true;
    try {
      const info = await pc.info();
      if (!info || info.seq === lastSeq) return;
      lastSeq = info.seq;
      if (info.private || (!info.files && !info.image)) return;
      let files = [], kind;
      if (info.files) {
        kind = 'files';
        files = (await pc.getFiles()).filter(function (p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
      } else {
        kind = 'picture';
        fs.mkdirSync(cache, { recursive: true });
        const f = path.join(cache, 'Copied picture ' + stamp() + '.png');
        if (await pc.saveImage(f) && fs.existsSync(f)) files = [f];
      }
      files = files.slice(0, MAX_FILES);
      if (!files.length) { o.log('clipboard: couldn\'t read the ' + kind + ' copied on the PC'); return; }
      const total = files.reduce(function (n, p) { try { return n + fs.statSync(p).size; } catch (e) { return n; } }, 0);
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
      o.log('clipboard: ' + (kind === 'picture' ? 'a picture' : names.length + ' file' + (names.length > 1 ? 's' : '')) + ' on the phone\'s clipboard');
      tidy();
    } catch (e) { o.log('clipboard: ' + e.message); }
    finally { busy = false; }
  }

  /** The mouse came back and the phone's clipboard isn't text: bring a new file or picture over to the PC. */
  async function fromPhone() {
    if (busy || !o.enabled() || !pc || Date.now() - lastGrab < 6000) return;
    // Looking means briefly opening Focus over whatever's on the phone. When the last look found the same picture,
    // wait a minute before looking again (copying text on the phone in between starts it afresh).
    if (lastStatus === 'same' && Date.now() - lastGrab < 60000) return;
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
      if (!latest) { o.log('clipboard: Focus on the phone didn\'t answer (is it updated to 1.8?)'); return; }
      lastStatus = latest.status;
      if (latest.status !== 'new' || !Array.isArray(latest.items) || !latest.items.length) return;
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
      let ok = false, what;
      if (got.length === 1 && PASTE_AS_PICTURE.test(got[0].mime)) { ok = await pc.setImage(got[0].path); what = 'a picture'; }
      if (!ok) { ok = await pc.setFiles(got.map(function (g) { return g.path; })); what = got.length + ' file' + (got.length > 1 ? 's' : ''); }
      const info = await pc.info();
      if (info) lastSeq = info.seq;           // so it isn't sent straight back
      o.log(ok ? 'clipboard: ' + what + ' from the phone ready to paste' : 'clipboard: couldn\'t put what was copied on the phone on the PC\'s clipboard');
      tidy();
    } catch (e) { o.log('clipboard: ' + e.message); }
    finally { busy = false; }
  }

  /**
   * Something dragged off the phone: opens Focus's drop spot there, lets go of the phone's button over it (release()),
   * and brings what landed across. Returns { files: [{ path, mime }], text } or null.
   */
  async function dropFromPhone(release) {
    const s = await o.serial();
    if (s.error) { release(); return null; }
    const token = crypto.randomBytes(6).toString('hex');
    await run(['-s', s.serial, 'shell', 'am start -n ' + PKG + '/.DropActivity --es token ' + token], { ms: 10000 });
    // a moment for the drop spot to be on screen, then let go there
    await new Promise(function (r) { setTimeout(r, 450); });
    release();
    let latest = null;
    for (let i = 0; i < 30 && !latest; i++) {
      await new Promise(function (r) { setTimeout(r, 250); });
      const r = await run(['-s', s.serial, 'exec-out', 'content read --uri ' + q(AUTH + '/out/latest.json')], { ms: 8000 });
      try { const j = JSON.parse(r.out.toString('utf8')); if (j.token === token) latest = j; } catch (e) { }
    }
    if (!latest) { o.log('drag: Focus on the phone didn\'t answer (is it updated to 1.10?)'); return null; }
    if (latest.status !== 'new') { o.log('drag: nothing was dropped (the app you dragged from may not let its files be dragged to other apps)'); return null; }
    const dir = path.join(cache, 'from-phone-' + Date.now());
    fs.mkdirSync(dir, { recursive: true });
    const got = [];
    for (const it of (latest.items || []).slice(0, MAX_FILES)) {
      const name = phoneName(it.name);
      const r = await run(['-s', s.serial, 'exec-out', 'content read --uri ' + q(AUTH + '/out/' + encodeURIComponent(name))], { ms: 120000 });
      if (r.code !== 0 || !r.out.length) continue;
      const f = path.join(dir, name);
      fs.writeFileSync(f, r.out);
      got.push({ path: f, mime: String(it.mime || '') });
    }
    tidy();
    o.log('drag: ' + got.length + ' file' + (got.length === 1 ? '' : 's') + (latest.text ? ' and text' : '') + ' dragged off the phone');
    return { files: got, text: typeof latest.text === 'string' ? latest.text : '' };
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
    dropFromPhone: dropFromPhone,
    /** Text was copied on the phone: a picture copied after it is worth looking for straight away. */
    phoneText: function () { lastStatus = ''; },
    /** What's on the PC clipboard now counts as already shared (on connecting, so old copies aren't sent). */
    settle: async function () { const i = pc ? await pc.info() : null; lastSeq = i ? i.seq : null; }
  };
}

module.exports = { makeClipFiles, windowsClipboard, powershell, phoneName, psList, psSaveImage, psSetImage, psSetFiles, PS_GET_FILES };
