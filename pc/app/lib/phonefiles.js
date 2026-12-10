'use strict';
// Files between the phone and the PC, over adb (it comes with scrcpy, and the phone panel already uses it).
//   Phone to PC: the panel's tray lists the phone's newest photos, screenshots and downloads; each one is copied
//   into a cache here so it can be dragged out of the panel like any file on the PC.
//   PC to phone: files dropped on the panel or the widget go to the phone's Download folder, and the phone is told
//   about them so they show up in Photos and Files straight away. (Dropping on the mirror itself is scrcpy's own
//   feature and does the same.)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const FOLDERS = ['DCIM/Camera', 'Pictures/Screenshots', 'Download', 'Pictures', 'DCIM'];
const SHOW = 30;                       // files in the tray
const AUTO_BYTES = 25 * 1024 * 1024;   // pictures up to this size are fetched as soon as the tray opens
const AUTO_COUNT = 12;
const CACHE_BYTES = 600 * 1024 * 1024;
const IMAGE = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|dng)$/i;
const THUMBABLE = /\.(jpe?g|png|webp|gif|bmp)$/i;
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|3gp)$/i;

function kindOf(name) { return IMAGE.test(name) ? 'image' : VIDEO.test(name) ? 'video' : 'file'; }

/** The listing script run on the phone: newest files first in each folder, as "mtime|size|path" lines. */
function listScript() {
  return 'cd /sdcard 2>/dev/null || exit 3; for d in ' + FOLDERS.map(function (f) { return '"' + f + '"'; }).join(' ') + '; do ' +
    '[ -d "$d" ] || continue; ls -1t "$d" 2>/dev/null | head -n 40 | while IFS= read -r f; do ' +
    '[ -f "$d/$f" ] && stat -c "%Y|%s|%n" "$d/$f"; done; done';
}

/** Parses the listing into the newest SHOW files, newest first, without duplicates. */
function parseList(out) {
  const seen = {}, items = [];
  String(out || '').split(/\r?\n/).forEach(function (l) {
    const a = l.indexOf('|'), b = a < 0 ? -1 : l.indexOf('|', a + 1);
    if (b < 0) return;
    const mtime = Number(l.slice(0, a)), size = Number(l.slice(a + 1, b)), rel = l.slice(b + 1).trim();
    if (!rel || !Number.isFinite(mtime) || !Number.isFinite(size) || seen[rel]) return;
    const name = rel.split('/').pop();
    if (!name || name.charAt(0) === '.') return;                  // hidden and pending files
    seen[rel] = true;
    items.push({ remote: '/sdcard/' + rel, name: name, size: size, mtime: mtime, kind: kindOf(name), folder: rel.split('/').slice(0, -1).join('/') });
  });
  items.sort(function (x, y) { return y.mtime - x.mtime; });
  return items.slice(0, SHOW);
}

/** A name for a file arriving in the phone's Download folder that doesn't clobber one already there. */
function freeName(name, taken) {
  if (taken.indexOf(name) < 0) return name;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) { const n = base + ' (' + i + ')' + ext; if (taken.indexOf(n) < 0) return n; }
  return base + ' ' + Date.now() + ext;
}

/** Quotes a path for the phone's shell. */
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

/** Your phone among the devices adb has ready: over Wi-Fi, else by cable; never some other device once it's known. */
function pick(ready, st) {
  if (st.phoneAddr && ready.indexOf(st.phoneAddr) >= 0) return st.phoneAddr;
  if (st.phoneId) return ready.indexOf(st.phoneId) >= 0 ? st.phoneId : null;
  if (st.phoneAddr) return null;          // a Wi-Fi phone that isn't answering: don't guess at what's plugged in
  return ready[0] || null;                // never set up yet: the one plugged in
}

function makePhoneFiles(o) {
  // o: { adb(): Promise<string|null> (path to adb), settings(), save(), userDir, log, nativeImage }
  const cacheDir = path.join(o.userDir, 'phone-files');
  const byId = {};
  let serialCache = { at: 0, s: '' };

  function run(args, ms, onData) {
    return o.adb().then(function (exe) {
      if (!exe) return { code: -1, out: '', err: 'adb not found' };
      return new Promise(function (resolve) {
        let out = '', err = '', done = false;
        let c;
        try { c = spawn(exe, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, out: '', err: e.message }); return; }
        const t = setTimeout(function () { try { c.kill(); } catch (e) { } finish(-2); }, ms || 20000);
        function finish(code) { if (done) return; done = true; clearTimeout(t); resolve({ code: code, out: out, err: err }); }
        c.stdout.on('data', function (d) { out += d; if (onData) onData(String(d)); });
        c.stderr.on('data', function (d) { err += d; if (onData) onData(String(d)); });
        c.on('error', function (e) { err += e.message; finish(-1); });
        c.on('exit', function (code) { finish(code); });
      });
    });
  }

  /**
   * Which phone to talk to: yours over Wi-Fi if it answers, else yours plugged in by cable. "Yours" is known by its
   * own serial number (ro.serialno), learned the first time it's seen over Wi-Fi, so another Android device plugged
   * into the PC is never picked instead. Before Focus has ever reached a phone over Wi-Fi, whatever is plugged in.
   */
  async function serial() {
    if (serialCache.s && Date.now() - serialCache.at < 15000) return { serial: serialCache.s };
    const st = o.settings();
    if (st.phoneWifi !== false && st.phoneAddr) await run(['connect', st.phoneAddr], 6000);
    const r = await run(['devices'], 6000);
    if (r.code === -1) return { error: 'Focus couldn\'t find adb (it comes with scrcpy).' };
    const rows = r.out.split(/\r?\n/).slice(1).map(function (l) { return l.trim().split(/\s+/); }).filter(function (p) { return p.length >= 2; });
    const ready = rows.filter(function (p) { return p[1] === 'device'; }).map(function (p) { return p[0]; });
    const s = pick(ready, st);
    if (!s) {
      if (rows.some(function (p) { return p[1] === 'unauthorized'; })) return { error: 'Tap Allow on your phone to let this PC connect, then try again.' };
      return { error: 'Your phone isn\'t connected. Open the phone panel, or plug it in once.' };
    }
    if (s === st.phoneAddr && !st.phoneId) await learn(s);
    serialCache = { at: Date.now(), s: s };
    return { serial: s };
  }

  /** Remembers the phone's own serial number (the same one it has when plugged in by cable). */
  async function learn(addr) {
    const r = await run(['-s', addr, 'shell', 'getprop ro.serialno'], 6000);
    const id = String(r.out || '').trim();
    if (r.code === 0 && /^[A-Za-z0-9]{4,32}$/.test(id)) {
      o.settings().phoneId = id;
      if (o.save) o.save();
      o.log('phone: this is your phone (' + id + '); other devices plugged in will be left alone');
    }
  }
  function idOf(it) { return crypto.createHash('sha1').update(it.remote + '|' + it.size + '|' + it.mtime).digest('hex').slice(0, 20); }
  function localOf(it) { return it.localPath || path.join(cacheDir, it.id, it.name); }
  function cached(it) { try { return fs.statSync(localOf(it)).size === it.size; } catch (e) { return false; } }

  function thumb(it) {
    if (!THUMBABLE.test(it.name) || !cached(it) || !o.nativeImage) return '';
    try {
      const img = o.nativeImage.createFromPath(localOf(it));
      if (img.isEmpty()) return '';
      const s = img.getSize();
      const k = 200 / Math.min(s.width, s.height);
      return (k < 1 ? img.resize({ width: Math.round(s.width * k), height: Math.round(s.height * k), quality: 'good' }) : img).toJPEG(80).toString('base64');
    } catch (e) { return ''; }
  }

  function view(it) {
    return { id: it.id, name: it.name, size: it.size, mtime: it.mtime, kind: it.kind, folder: it.folder, ready: cached(it),
      thumb: it.thumb ? 'data:image/jpeg;base64,' + it.thumb : '' };
  }

  /** The phone's newest files. */
  async function list() {
    const s = await serial();
    if (s.error) return { error: s.error };
    const r = await run(['-s', s.serial, 'shell', listScript()], 20000);
    if (r.code !== 0 && !r.out) return { error: 'Couldn\'t read your phone\'s files. ' + (r.err || '').trim().split('\n').pop() };
    const items = parseList(r.out).map(function (it) {
      it.id = idOf(it);
      const old = byId[it.id];
      if (old && old.thumb) it.thumb = old.thumb;
      byId[it.id] = it;
      if (!it.thumb && cached(it)) it.thumb = thumb(it);
      return it;
    });
    return { items: items.map(view) };
  }

  /** Copies one of the phone's files here (once); returns it with its thumbnail. */
  const fetching = {};
  function fetch(id) {
    const it = byId[id];
    if (!it) return Promise.resolve({ error: 'That file is no longer on the list.' });
    if (cached(it)) { if (!it.thumb) it.thumb = thumb(it); return Promise.resolve({ item: view(it) }); }
    if (fetching[id]) return fetching[id];
    fetching[id] = (async function () {
      try {
        const s = await serial();
        if (s.error) return { error: s.error };
        fs.mkdirSync(path.dirname(localOf(it)), { recursive: true });
        const tmp = localOf(it) + '.part';
        const r = await run(['-s', s.serial, 'pull', '-a', it.remote, tmp], Math.max(60000, it.size / 1000));
        if (r.code !== 0) { try { fs.unlinkSync(tmp); } catch (e) { } return { error: 'Couldn\'t copy ' + it.name + '. ' + (r.err || r.out).trim().split('\n').pop() }; }
        fs.renameSync(tmp, localOf(it));
        it.thumb = thumb(it);
        prune();
        return { item: view(it) };
      } finally { delete fetching[id]; }
    })();
    return fetching[id];
  }

  /** A file already on the PC (dragged off the phone), as an item the cards can show, drag and open. */
  function adopt(file, mime) {
    let st;
    try { st = fs.statSync(file); } catch (e) { return null; }
    const name = path.basename(file);
    const it = { remote: '', name: name, size: st.size, mtime: Math.floor(st.mtimeMs / 1000), kind: kindOf(name), folder: 'dragged', localPath: file };
    it.id = crypto.createHash('sha1').update('drop|' + file + '|' + st.mtimeMs).digest('hex').slice(0, 20);
    it.thumb = thumb(it);
    byId[it.id] = it;
    return view(it);
  }

  /** The local copy of a fetched file, for dragging out or opening. */
  function local(id) { const it = byId[id]; return it && cached(it) ? localOf(it) : null; }
  function dragIcon(id) {
    const it = byId[id];
    if (!o.nativeImage) return null;
    try {
      if (it && it.thumb) return o.nativeImage.createFromBuffer(Buffer.from(it.thumb, 'base64')).resize({ width: 96 });
    } catch (e) { }
    return null;
  }

  /** Sends files from the PC to the phone's Download folder. */
  async function push(paths, progress) {
    const s = await serial();
    if (s.error) return { error: s.error };
    const ls = await run(['-s', s.serial, 'shell', 'ls -1 /sdcard/Download 2>/dev/null'], 10000);
    const taken = ls.out.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    const sent = [], failed = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      let stat;
      try { stat = fs.statSync(p); } catch (e) { failed.push(path.basename(p)); continue; }
      const name = freeName(path.basename(p), taken);
      taken.push(name);
      const dest = '/sdcard/Download/' + name;
      if (progress) progress({ index: i, count: paths.length, name: name });
      const r = await run(['-s', s.serial, 'push', p, dest], Math.max(60000, (stat.size || 0) / 500));
      if (r.code !== 0) { failed.push(name); o.log('phone files: push ' + name + ' failed: ' + (r.err || r.out).trim().split('\n').pop()); continue; }
      // so it shows up in Photos and Files without waiting for the phone to notice
      await run(['-s', s.serial, 'shell', 'am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ' + q('file://' + dest)], 10000);
      sent.push(name);
    }
    if (sent.length) o.log('phone files: sent ' + sent.length + ' to the phone');
    return { sent: sent, failed: failed };
  }

  /** Keeps the cache under CACHE_BYTES, oldest copies first. */
  function prune() {
    try {
      const dirs = fs.readdirSync(cacheDir).map(function (d) {
        const full = path.join(cacheDir, d);
        let size = 0, at = 0;
        try { fs.readdirSync(full).forEach(function (f) { const st = fs.statSync(path.join(full, f)); size += st.size; at = Math.max(at, st.mtimeMs); }); } catch (e) { }
        return { full: full, size: size, at: at };
      }).sort(function (a, b) { return b.at - a.at; });
      let total = 0;
      dirs.forEach(function (d) { total += d.size; if (total > CACHE_BYTES) { try { fs.rmSync(d.full, { recursive: true, force: true }); } catch (e) { } } });
    } catch (e) { }
  }

  /** Which listed files to fetch on their own: recent pictures that aren't huge. */
  function autoIds(items) {
    return items.filter(function (it) { return it.kind === 'image' && !it.ready && it.size <= AUTO_BYTES; }).slice(0, AUTO_COUNT).map(function (it) { return it.id; });
  }

  return { list: list, fetch: fetch, local: local, adopt: adopt, dragIcon: dragIcon, push: push, autoIds: autoIds, serial: serial, adb: o.adb, forget: function () { serialCache = { at: 0, s: '' }; } };
}

module.exports = { makePhoneFiles, parseList, freeName, listScript, kindOf, pick };
