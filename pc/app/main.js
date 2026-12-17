'use strict';
// Focus for Windows: tray app, windows, program blocking, the phone link and the extension endpoint.
// Loaded by bootstrap.js (from the installed copy or from an update in %APPDATA%/Focus/app).
const fs = require('fs');
const path = require('path');
const electron = require('electron');
const { app, BrowserWindow, Tray, Menu, ipcMain, globalShortcut, clipboard, shell, Notification, nativeImage, screen, safeStorage, powerMonitor } = electron;

const S = require('./lib/schedule');
const P = require('./lib/policy');
const fc = require('./lib/crypto');
const { Store } = require('./lib/store');
const { Link } = require('./lib/link');
const { Watcher } = require('./lib/watcher');
const { startServer } = require('./lib/server');
const { makeUpdater, readVersion } = require('./lib/updater');
const { makeLog } = require('./lib/log');
const { makeDesktop } = require('./lib/desktop');
const { makePhone } = require('./lib/phone');
const { makePhoneControl } = require('./lib/phonecontrol');
const { PhoneMouse } = require('./lib/phonemouse');
const { makePhoneBridge } = require('./lib/phonebridge');
const { makeCalibrate } = require('./lib/calibrate');
const { PcMedia } = require('./lib/media');
const { makeMusic } = require('./lib/music');
const { makeYTMusic } = require('./lib/ytmusic');
const { makeAdbRun } = require('./lib/adbrun');
const { makeWallPhone } = require('./lib/wallphone');
const voiceStudio = require('./lib/voicestudio');
let voiceTold = 0;
let wallPhone = null;
const { DeskInput } = require('./lib/deskinput');
const { makeClouds } = require('./lib/clouds');
const { makeFlights } = require('./lib/flights');
const { makeEarthMaps } = require('./lib/earthmaps');

// The desktop layer sits under the icons, where Chromium would think it's covered and stop drawing it.
try { app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); } catch (e) { }

const BOOT = global.FOCUS_BOOT || { version: 1, appDir: __dirname, bundledDir: __dirname, userDir: path.join(app.getPath('appData'), 'Focus') };
const APP_DIR = __dirname;
const USER_DIR = BOOT.userDir;
const AUMID = 'com.caleb.focus.pc';
const log = makeLog(USER_DIR);
const VERSION = readVersion(APP_DIR) || { version: 0, name: '0' };
const HIDDEN_START = process.argv.indexOf('--hidden') >= 0;

process.on('uncaughtException', function (e) { log('uncaught: ' + (e && e.stack || e)); });
process.on('unhandledRejection', function (e) { log('unhandled: ' + (e && e.stack || e)); });

function res(...p) {
  const a = path.join(APP_DIR, 'res', ...p);
  return fs.existsSync(a) ? a : path.join(BOOT.bundledDir, 'res', ...p);
}
function ui(name) { return path.join(APP_DIR, 'ui', name); }
const PRELOAD = path.join(APP_DIR, 'preload.js');

let store, model, link, watcher, server, updater, tray, desktop, phone, clouds, flights, earthMaps;
let mainWin = null, widgetWin = null, notnowWin = null, phoneBridge = null, calib = null, music = null, ytm = null;
let quitting = false;
let lastFg = null;
let notnowShowing = null;     // { exe, hwnd, at }
let lastMinimize = {};        // hwnd -> time
let lastBlockKey = '';
let pendingUpdate = null;
let pushTimer = null;
let broadcastTimer = null;

function now() { return Date.now(); }
function safe(fn) { return function () { try { return fn.apply(this, arguments); } catch (e) { log('error: ' + (e && e.stack || e)); } }; }

// ---------- notifications ----------

function notify(title, body) {
  try {
    if (Notification.isSupported()) {
      new Notification({ title: title, body: body || '', icon: res('img', 'icon.png'), silent: true }).show();
      return;
    }
  } catch (e) { log('notify: ' + e.message); }
  try { if (tray && process.platform === 'win32') tray.displayBalloon({ title: title, content: body || ' ', iconType: 'none' }); } catch (e) { }
}

// ---------- the shared week ----------

function schedChanged() {
  model.sched.editedAt = now();
  store.save();
  broadcast();
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushState, 900); // typing in Today shouldn't flood the relay
}

function pushState() {
  if (!link || !link.key) return;
  link.send('state', { sched: S.wire(model.sched) }).then(function (ok) { if (!ok) log('state push failed'); });
}

/** The blocks of a week (times, titles, presets; not notes), as a short fingerprint. */
function weekSig(days) {
  const n = S.normalize({ v: 2, days: days, names: {}, editedAt: 0 });
  return require('crypto').createHash('sha1').update(JSON.stringify(S.DAY_KEYS.map(function (k) {
    return n.days[k].map(function (b) { return [b.start, b.end, b.title, b.preset]; });
  }))).digest('hex').slice(0, 16);
}

// The week Focus shipped with before December 2026, and when the reworked plan came out. A week still exactly
// like the old one moves to the new plan once; dated to the plan's release, so a week you've edited since on the
// phone still wins when they sync.
const OLD_PLAN_SIG = '407f908beb679d75';
const PLAN_AT = Date.parse('2026-12-07T15:00:00Z');

function planWeek() { return JSON.parse(fs.readFileSync(res('week.json'), 'utf8')); }

function upgradePlan() {
  if ((model.settings.planAt || 0) >= PLAN_AT) return;
  model.settings.planAt = PLAN_AT;
  try {
    if (weekSig(model.sched.days) === OLD_PLAN_SIG && (model.sched.editedAt || 0) < PLAN_AT) {
      const next = S.normalize({ v: 2, days: planWeek(), names: model.sched.names, editedAt: PLAN_AT }, model.sched);
      next.editedAt = PLAN_AT;
      model.sched = next;
      log('schedule: moved the untouched starting week to the new plan');
      setTimeout(pushState, 5000);
    }
  } catch (e) { log('schedule: ' + e.message); }
  store.save();
}

/** Takes the phone's week if it's version 2 and newer. Never sends anything back. */
function applyRemote(sc) {
  if (!S.isV2(sc)) { if (sc) log('ignored a state in the old one-day format'); return false; }
  const at = Number(sc.editedAt) || 0;
  if (at <= (model.sched.editedAt || 0)) return false;
  const next = S.normalize(sc, model.sched);
  next.editedAt = at;
  model.sched = next;
  store.save();
  broadcast();
  return true;
}

function onPhoneMessage(env) {
  try {
    const t = env.t;
    if (t === 'hello') pushState();
    else if (t === 'state') { if (applyRemote(env.sched)) notify('Focus', 'Your week was updated from your phone.'); }
    else if (t === 'clip') {
      const text = String(env.text || '').slice(0, 2000);
      Promise.resolve().then(function () { return clipboard.writeText(text); }).catch(function () { });
      notify('Copied from your phone', text.length > 120 ? text.slice(0, 117) + '…' : text);
    } else if (t === 'open') {
      const url = String(env.url || '');
      if (/^https?:\/\//i.test(url)) {
        try { new URL(url); shell.openExternal(url); } catch (e) { log('bad url from phone'); }
      }
    } else if (t === 'bible') {
      const book = Math.max(0, Math.min(65, Number(env.book) | 0));
      const chapter = Math.max(1, Number(env.chapter) | 0 || 1);
      showMain('bible', { book: book, chapter: chapter });
    } else if (t === 'note') notify('From your phone', String(env.text || '').slice(0, 300));
    broadcast();
  } catch (e) { log('message: ' + e.message); }
}

function startLink() {
  if (fc.normalizeCode(model.pair.code).length !== 16) { model.pair.code = fc.newCode(); model.pair.lastId = ''; store.save(); }
  link.start(model.pair.code);
}

/**
 * Rewords notes the user never changed, from res/notes-upgrade.json (e.g. new meal notes). A note is only
 * replaced when it still reads exactly as before; each upgrade runs once.
 */
function upgradeNotes() {
  try {
    const up = JSON.parse(fs.readFileSync(res('notes-upgrade.json'), 'utf8'));
    if (!up || !up.id) return;
    const mark = path.join(USER_DIR, 'upgraded-' + String(up.id).replace(/[^a-z0-9-]/gi, '') + '.txt');
    if (fs.existsSync(mark)) return;
    let n = 0;
    (up.changes || []).forEach(function (c) {
      (model.sched.days[c.day] || []).forEach(function (b) {
        if (b.start === c.start && b.title === c.title && (b.note || '') === (c.from || '')) { b.note = c.to; n++; }
      });
    });
    fs.writeFileSync(mark, new Date().toISOString() + ' changed ' + n + '\r\n');
    if (n) { log('updated ' + n + ' notes (' + up.id + ')'); schedChanged(); }
  } catch (e) { log('notes upgrade: ' + e.message); }
}

// ---------- what the windows see ----------

function snapshot() {
  const t = now();
  const sc = model.sched;
  const cur = S.current(sc, t);
  const day = S.dayKey(t);
  const seen = Object.keys(model.seen).sort(function (a, b) { return (model.seen[b].t || 0) - (model.seen[a].t || 0); }).slice(0, 80)
    .map(function (k) { return { exe: k, title: model.seen[k].title || '' }; });
  return {
    now: t,
    sched: sc,
    cur: cur,
    today: S.dayOf(t),
    slots: S.slots(sc, t),
    upcoming: S.upcoming(sc, t, 3),
    nextFree: S.nextFree(sc, t),
    pc: model.pc,
    ytUsedMin: Math.floor(P.ytUsedSec(model, t) / 60),
    steps: model.steps[day] || [false, false, false],
    settings: model.settings,
    wall: wallInfo(),
    paused: model.pausedUntil > t ? model.pausedUntil : 0,
    pair: { code: fc.formatCode(model.pair.code), status: link ? link.status : 'off', lastMessage: link ? link.lastMessage : 0, lastHeard: link ? link.lastHeard : 0 },
    version: { name: VERSION.name, version: VERSION.version, fellBack: !!BOOT.fellBack, pending: pendingUpdate ? pendingUpdate.name : '' },
    seen: seen,
    reasons: store.recentReasons(8),
    desk: desktop ? desktop.status() : { mode: 'off', why: '' },
    platform: process.platform
  };
}

function broadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(safe(function () {
    const snap = snapshot();
    [mainWin, widgetWin, phone ? phone.window() : null].concat(desktop ? desktop.windows() : []).forEach(function (w) { if (w && !w.isDestroyed()) w.webContents.send('state', snap); });
    updateTray(snap);
  }), 30);
}

// ---------- windows ----------

function baseWeb() { return { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true }; }

function windowIcon() { return nativeImage.createFromPath(process.platform === 'win32' ? res('img', 'icon.ico') : res('img', 'icon.png')); }

function createMain(show) {
  mainWin = new BrowserWindow({
    width: 1100, height: 720, minWidth: 920, minHeight: 640, frame: false, show: false, backgroundColor: '#07090E',
    title: 'Focus', icon: windowIcon(), webPreferences: baseWeb()
  });
  mainWin.removeMenu();
  mainWin.loadFile(ui('index.html'));
  mainWin.once('ready-to-show', function () { if (show) { mainWin.show(); mainWin.focus(); } });
  mainWin.on('close', function (e) { if (!quitting) { e.preventDefault(); if (mainWin.isFullScreen()) mainWin.setFullScreen(false); mainWin.hide(); } });
  mainWin.on('closed', function () { mainWin = null; });
  mainWin.on('enter-full-screen', function () { mainWin.webContents.send('fullscreen', true); });
  mainWin.on('leave-full-screen', function () { mainWin.webContents.send('fullscreen', false); });
  mainWin.webContents.setWindowOpenHandler(function (d) { if (/^https?:/i.test(d.url)) shell.openExternal(d.url); return { action: 'deny' }; });
  mainWin.webContents.on('will-navigate', function (e) { e.preventDefault(); });
  mainWin.webContents.on('render-process-gone', function (e, d) { log('main renderer gone: ' + d.reason); });
}

function showMain(view, extra) {
  if (!mainWin || mainWin.isDestroyed()) createMain(true);
  const w = mainWin;
  const go = function () {
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    if (view) w.webContents.send('nav', Object.assign({ view: view }, extra || {}));
  };
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go();
}

function widgetBounds() {
  const saved = model.settings.widget;
  if (saved) {
    const ok = screen.getAllDisplays().some(function (d) {
      const b = d.workArea;
      return saved.x >= b.x - 200 && saved.y >= b.y - 50 && saved.x < b.x + b.width - 60 && saved.y < b.y + b.height - 40;
    });
    if (ok) return { x: saved.x, y: saved.y, width: 300, height: 110 };
  }
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - 320, y: wa.y + wa.height - 130, width: 300, height: 110 };
}

function setWidget(on) {
  if (on) {
    if (widgetWin && !widgetWin.isDestroyed()) { widgetWin.showInactive(); return; }
    widgetWin = new BrowserWindow(Object.assign(widgetBounds(), {
      frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: false, backgroundColor: '#00000000', title: 'Focus widget',
      icon: windowIcon(), webPreferences: baseWeb()
    }));
    widgetWin.setAlwaysOnTop(true, 'floating');
    widgetWin.loadFile(ui('widget.html'));
    widgetWin.once('ready-to-show', function () { widgetWin.showInactive(); });
    widgetWin.on('closed', function () { widgetWin = null; });
  } else if (widgetWin && !widgetWin.isDestroyed()) {
    widgetWin.destroy();
    widgetWin = null;
  }
}

function ensureNotNow() {
  if (notnowWin && !notnowWin.isDestroyed()) return notnowWin;
  notnowWin = new BrowserWindow({
    width: 800, height: 600, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: false, backgroundColor: '#00000000',
    title: 'Not now', icon: windowIcon(), webPreferences: baseWeb()
  });
  notnowWin.setAlwaysOnTop(true, 'screen-saver');
  notnowWin.loadFile(ui('notnow.html'));
  notnowWin.on('closed', function () { notnowWin = null; notnowShowing = null; });
  return notnowWin;
}

function displayFor(rect) {
  try {
    if (rect && rect.length === 4 && rect[2] > rect[0]) {
      let r = { x: rect[0], y: rect[1], width: rect[2] - rect[0], height: rect[3] - rect[1] };
      if (process.platform === 'win32' && screen.screenToDipRect) r = screen.screenToDipRect(null, r);
      return screen.getDisplayMatching(r);
    }
  } catch (e) { }
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

const LABELS = {
  discord: 'Discord', steam: 'Steam', steamwebhelper: 'Steam', epicgameslauncher: 'Epic Games', robloxplayerbeta: 'Roblox',
  roblox: 'Roblox', 'ac2-win64-shipping': 'Assetto Corsa Competizione', chrome: 'Chrome', msedge: 'Edge', opera: 'Opera',
  firefox: 'Firefox', spotify: 'Spotify', telegram: 'Telegram', code: 'VS Code', excel: 'Excel', winword: 'Word', outlook: 'Outlook'
};
function labelFor(exe) {
  if (LABELS[exe]) return LABELS[exe];
  return exe ? exe.charAt(0).toUpperCase() + exe.slice(1) : 'This program';
}

function showNotNow(info) {
  const w = ensureNotNow();
  const d = displayFor(info.rect);
  const t = now();
  const cur = S.current(model.sched, t);
  const free = S.nextFree(model.sched, t);
  const data = {
    kind: info.kind, exe: info.exe, hwnd: info.hwnd, label: labelFor(info.exe),
    presetId: cur.preset, presetName: model.sched.names[cur.preset] || cur.preset,
    blockTitle: cur.index < 0 ? 'Open time' : cur.title, blockNote: cur.note || '', blockEnd: S.clock(cur.end),
    nextFree: free ? S.clock(free) : '', ytLimit: model.pc.ytLimit
  };
  notnowShowing = { exe: info.exe, hwnd: info.hwnd, at: t };
  const go = function () {
    w.setBounds(d.bounds);
    w.webContents.send('notnow:show', data);
    w.show();
    w.focus();
  };
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go();
}

function hideNotNow() {
  notnowShowing = null;
  if (notnowWin && !notnowWin.isDestroyed()) notnowWin.hide();
}

// ---------- blocking programs ----------

function recordSeen(exe, title) {
  const k = P.exeKey(exe);
  if (!k || P.SYSTEM.indexOf(k) >= 0) return;
  const prev = model.seen[k];
  model.seen[k] = { t: now(), title: String(title || '').slice(0, 80) };
  if (!prev) {
    const keys = Object.keys(model.seen);
    if (keys.length > 150) {
      keys.sort(function (a, b) { return model.seen[a].t - model.seen[b].t; }).slice(0, keys.length - 150).forEach(function (x) { delete model.seen[x]; });
    }
    store.save();
    broadcast();
  }
}

function evaluate() {
  const fg = lastFg;
  if (!fg || fg.min) return;
  const t = now();
  const d = P.decideExe(model, fg.exe, t);
  if (d.mode === P.ALLOW) return;
  const exe = P.exeKey(fg.exe);
  if (!lastMinimize[fg.hwnd] || t - lastMinimize[fg.hwnd] > 2500) {
    lastMinimize[fg.hwnd] = t;
    watcher.minimize(fg.hwnd);
    log('blocked ' + exe + ' (' + (d.entertainment ? 'entertainment' : d.mode === P.REASON ? 'reason' : 'blocked') + ' in ' + d.presetId + ')');
  }
  const showing = notnowShowing && notnowShowing.exe === exe && notnowWin && notnowWin.isVisible();
  if (!showing) showNotNow({ kind: d.entertainment ? 'entertainment' : d.mode === P.REASON ? 'reason' : 'block', exe: exe, hwnd: fg.hwnd, rect: fg.rect });
}

function tick() {
  const t = now();
  // Passes that ran out, a block that changed, a pause that ended: re-check what's in front.
  evaluate();
  const cur = S.current(model.sched, t);
  const key = cur.title + '|' + cur.start + '|' + cur.end + '|' + (model.pausedUntil > t ? 'p' : '');
  if (key !== lastBlockKey) {
    lastBlockKey = key;
    broadcast();
  }
  for (const h in lastMinimize) if (t - lastMinimize[h] > 60000) delete lastMinimize[h];
  // photos put in or taken out of the wall folder
  if (++wallTicks % 6 === 0) {
    const w = wallInfo(), k = w.on + ':' + w.sig;
    if (lastWallKey && k !== lastWallKey) wallChanged();
    lastWallKey = k;
  }
  if (desktop) desktop.tick();
}
let wallTicks = 0, lastWallKey = '';

// ---------- the wallpaper ----------

const WALL_NAME = 'theme-photo.jpg';          // the name from the Fall theme; it can hold any picture type

/** What kind of picture these bytes are. */
function imageMime(buf) {
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0x42 && buf[1] === 0x4D) return 'image/bmp';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.slice(4, 12).toString('latin1').indexOf('ftypavi') === 0) return 'image/avif';
  return 'image/jpeg';
}

function wallPath() { return path.join(USER_DIR, WALL_NAME); }

function writeWall(buf) {
  const WALL = wallPath();
  fs.writeFileSync(WALL + '.tmp', buf);
  fs.renameSync(WALL + '.tmp', WALL);
  model.settings.themePhotoAt = Date.now();
  store.save();
}

/**
 * A photo as a JPEG in true colours, at most 3840 across. Drawn by Chromium, which honours the photo's colour
 * profile (a camera's ProPhoto or Adobe RGB look green and washed out to anything that ignores it, like Electron's
 * own image tools), onto an sRGB canvas.
 */
async function trueColourJpeg(file, max) {
  max = max || 3840;
  const w = new BrowserWindow({ show: false, width: 200, height: 200, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await w.loadFile(ui('convert.html'));
    const url = require('url').pathToFileURL(file).href;
    const out = await w.webContents.executeJavaScript('(async function () {' +
      'const img = new Image(); img.src = ' + JSON.stringify(url) + '; await img.decode();' +
      'const bmp = await createImageBitmap(img);' +
      'const k = Math.min(1, ' + Number(max) + ' / Math.max(bmp.width, bmp.height));' +
      'const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));' +
      'const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();' +
      'return c.toDataURL("image/jpeg", 0.93); })()');
    const m = /^data:image\/jpeg;base64,(.+)$/.exec(String(out || ''));
    return m ? Buffer.from(m[1], 'base64') : null;
  } finally { if (!w.isDestroyed()) w.destroy(); }
}

/**
 * Once: the wallpaper set from a picture off the phone (Focus 1.22's "Make it my wallpaper") was saved without its
 * colour profile and came out green. Redo it from the original, which is still in clip-files, in true colours.
 */
async function fixWallColours() {
  const mark = path.join(USER_DIR, 'upgraded-wall-colours.txt');
  if (fs.existsSync(mark)) return;
  fs.writeFileSync(mark, new Date().toISOString());
  const at = model.settings.themePhotoAt || 0;
  if (!at) return;
  const dir = path.join(USER_DIR, 'clip-files');
  let best = null;
  try {
    fs.readdirSync(dir).filter(function (d) { return d.indexOf('from-phone-') === 0; }).forEach(function (d) {
      fs.readdirSync(path.join(dir, d)).forEach(function (f) {
        if (!/\.(jpe?g|png|webp|heic)$/i.test(f)) return;
        const full = path.join(dir, d, f), st = fs.statSync(full);
        // the picture that was taken as the wallpaper a moment after it arrived
        if (st.mtimeMs <= at && at - st.mtimeMs < 5 * 60000 && (!best || st.mtimeMs > best.t)) best = { file: full, t: st.mtimeMs };
      });
    });
  } catch (e) { return; }
  if (!best) return;
  const jpg = await trueColourJpeg(best.file);
  if (!jpg) return;
  writeWall(jpg);
  if (desktop) { desktop.wallChanged(); desktop.tick(); }
  broadcast();
  log('desktop: wallpaper redone in its true colours from ' + path.basename(best.file));
}

/** Takes a picture file (the first one that's readable) as Focus's wallpaper. Returns true if it did. */
function adoptWall() {
  for (let i = 0; i < arguments.length; i++) {
    const src = arguments[i];
    try {
      if (!src || !fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
      const buf = fs.readFileSync(src);
      if (buf.length < 100 || buf.length > 80 * 1024 * 1024) continue;
      writeWall(buf);
      broadcast();
      if (desktop) desktop.tick();
      return true;
    } catch (e) { log('wallpaper: couldn\'t read ' + src + ': ' + e.message); }
  }
  return false;
}

/** First run without a wallpaper: start from the one you had in Windows before Focus took over the desktop. */
function ensureWall() {
  if (fs.existsSync(wallPath())) return;
  const o = model.settings.origWall;
  if (o && (o.file || o.path)) adoptWall(o.file, o.path);
}

/** What the still desktop picture shows; when this changes, it's redrawn. */
function deskKey() {
  const t = now();
  const cur = S.current(model.sched, t);
  return S.dayKey(t) + '|' + cur.preset + '|' + cur.title + '|' + cur.start + '|' + (cur.note || '') + '|' +
    S.upcoming(model.sched, t, 5).map(function (x) { return x.start + x.title + x.preset; }).join(',') + '|' + (clouds ? clouds.info().at : 0) +
    '|' + model.settings.themePhotoAt + '|' + JSON.stringify(model.settings.photoFrame || null) + '|' + JSON.stringify(wallInfo());
}

// ---------- the photo wall ----------
// Several photos pinned up beside the schedule instead of one wallpaper. They live in your Focus folder
// (wall-photos, never uploaded); small copies for the wall are kept in wall-photos/.thumbs. Drop pictures in the
// folder or add them from Settings. On by itself once there are two or more, unless you've turned it off.
const WALL_DIR = path.join(USER_DIR, 'wall-photos');
const WALL_EXT = /\.(jpe?g|png|webp)$/i;
let wallCache = { at: 0, files: [] };
function wallFiles() {
  if (Date.now() - wallCache.at < 2000) return wallCache.files;
  let files = [];
  try {
    files = fs.readdirSync(WALL_DIR).filter(function (f) { return f[0] !== '.' && WALL_EXT.test(f); })
      .map(function (f) { const st = fs.statSync(path.join(WALL_DIR, f)); return { id: f, v: Math.round(st.mtimeMs), size: st.size }; })
      .filter(function (f) { return f.size > 100 && f.size < 80 * 1024 * 1024; })
      .sort(function (a, b) { return a.id.localeCompare(b.id, undefined, { numeric: true }); })
      .slice(0, 40);
  } catch (e) { files = []; }
  wallCache = { at: Date.now(), files: files };
  return files;
}
function wallInfo() {
  const files = wallFiles();
  const want = model.settings.deskWall;
  const on = files.length > 0 && (want === true || (want !== false && files.length >= 2));
  const sig = require('crypto').createHash('sha1').update(files.map(function (f) { return f.id + ':' + f.v; }).join('|')).digest('hex').slice(0, 12);
  return { on: on, n: files.length, sig: sig };
}
function wallChanged() {
  wallCache.at = 0;
  if (wallPhone) setTimeout(function () { wallPhone.sync(false); }, 3000);
  if (desktop) { desktop.wallChanged(); desktop.tick(); }
  broadcast();
}
/** The small copy of a wall photo, made the first time it's asked for (in true colours, like the wallpaper). */
async function wallThumb(f) {
  const dir = path.join(WALL_DIR, '.thumbs');
  const out = path.join(dir, f.id.replace(WALL_EXT, '') + '.jpg');
  try { if (fs.statSync(out).mtimeMs >= f.v - 1000) return fs.readFileSync(out); } catch (e) { }
  const jpg = await trueColourJpeg(path.join(WALL_DIR, f.id), 800);
  if (!jpg) return null;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out, jpg);
  return jpg;
}

// ---------- "Fit your photo" ----------
// The desktop page full screen on the main screen (?framing=1), to drag and zoom the photo clear of the schedule.
let frameWin = null;
function openFraming() {
  if (frameWin && !frameWin.isDestroyed()) { frameWin.show(); frameWin.focus(); return; }
  const d = screen.getPrimaryDisplay();
  frameWin = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, frame: false, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, backgroundColor: '#111214', title: 'Fit your photo', webPreferences: baseWeb()
  });
  frameWin.setAlwaysOnTop(true, 'screen-saver');
  frameWin.loadFile(ui('desktop.html'), { query: { framing: '1' } });
  frameWin.once('ready-to-show', function () { frameWin.setBounds(d.bounds); frameWin.show(); frameWin.focus(); });
  frameWin.on('closed', function () { frameWin = null; });
  if (mainWin && !mainWin.isDestroyed()) mainWin.hide();
}
function closeFraming() {
  if (frameWin && !frameWin.isDestroyed()) frameWin.close();
  if (mainWin && !mainWin.isDestroyed()) mainWin.show();
}

// ---------- tray ----------

async function sendClipboard() {
  // Electron's clipboard answers later (a promise) as of Electron 45
  let text = '';
  try { text = String((await clipboard.readText()) || ''); } catch (e) { }
  if (!text.trim()) { notify('Nothing to send', 'Your clipboard is empty.'); return; }
  if (!link.key) { notify('Pair with your phone first', 'Open Focus → Settings.'); showMain('settings'); return; }
  link.send('clip', { text: text.slice(0, 2000) }).then(function (ok) {
    notify(ok ? 'Sent to your phone' : 'Couldn\'t reach your phone', ok ? (text.length > 80 ? text.slice(0, 77) + '…' : text) : 'Check your internet connection.');
  });
}

function trayImage() {
  if (process.platform === 'win32') return nativeImage.createFromPath(res('img', 'icon.ico'));
  return nativeImage.createFromPath(res('img', 'tray.png'));
}

function updateTray(snap) {
  if (!tray) return;
  snap = snap || snapshot();
  const cur = snap.cur;
  const left = S.minutesLeft(cur, snap.now);
  try { tray.setToolTip('Focus · ' + (cur.index < 0 ? 'Open time' : cur.title) + ' · ' + S.hm(left) + ' left' + (snap.paused ? ' · paused' : '')); } catch (e) { }
  const menu = Menu.buildFromTemplate([
    { label: 'Open Focus', click: function () { showMain('home'); } },
    { label: widgetWin ? 'Hide widget' : 'Show widget', click: function () { model.settings.showWidget = !widgetWin; store.save(); setWidget(model.settings.showWidget); broadcast(); } },
    { label: 'Send clipboard to phone', accelerator: 'Ctrl+Alt+P', click: sendClipboard },
    { label: 'YouTube Music', click: function () { if (ytm) ytm.open(); } },
    { label: 'Time with God', click: function () { showMain('god'); } },
    { type: 'separator' },
    snap.paused
      ? { label: 'Blocking paused until ' + S.clock(snap.paused) + ' · Resume', click: function () { model.pausedUntil = 0; store.save(); broadcast(); } }
      : { label: 'Pause blocking for 10 minutes…', click: function () { showMain('pause'); } },
    { type: 'separator' },
    { label: 'Quit', click: quit }
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  try {
    tray = new Tray(trayImage());
    tray.on('click', function () { showMain('home'); });
    updateTray();
  } catch (e) { log('tray: ' + e.message); }
}

// ---------- settings ----------

function applyLoginItem() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    app.setLoginItemSettings({ openAtLogin: !!model.settings.startWithWindows, path: process.execPath, args: ['--hidden'] });
  } catch (e) { log('login item: ' + e.message); }
}

function ensureShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Focus.lnk');
    const opts = { target: process.execPath, appUserModelId: AUMID, description: 'Focus for Windows', icon: res('img', 'icon.ico'), iconIndex: 0 };
    shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', opts);
  } catch (e) { log('shortcut: ' + e.message); }
}

// ---------- journal (PC only, encrypted with Windows' DPAPI via safeStorage) ----------

const JOURNAL = function () { return path.join(USER_DIR, 'journal.bin'); };

function journalRead() {
  if (!safeStorage.isEncryptionAvailable()) return { error: 'Windows encryption isn\'t available, so the journal stays locked.' };
  try {
    if (!fs.existsSync(JOURNAL())) return { entries: [] };
    const json = safeStorage.decryptString(fs.readFileSync(JOURNAL()));
    const arr = JSON.parse(json);
    return { entries: Array.isArray(arr) ? arr : [] };
  } catch (e) {
    log('journal read: ' + e.message);
    return { error: 'The journal couldn\'t be opened on this account.' };
  }
}

function journalWrite(entries) {
  if (!safeStorage.isEncryptionAvailable()) return { error: 'Windows encryption isn\'t available.' };
  if (!Array.isArray(entries)) return { error: 'bad entries' };
  const clean = entries.slice(0, 5000).map(function (e) {
    return { t: Number(e.t) || now(), kind: ['Request', 'Thanks', 'Confession'].indexOf(e.kind) >= 0 ? e.kind : 'Request', text: String(e.text || '').slice(0, 5000), answered: Number(e.answered) || 0 };
  });
  try {
    fs.mkdirSync(USER_DIR, { recursive: true });
    const tmp = JOURNAL() + '.tmp';
    fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(clean)));
    fs.renameSync(tmp, JOURNAL());
    return { ok: true };
  } catch (e) {
    log('journal write: ' + e.message);
    return { error: 'Couldn\'t save the journal.' };
  }
}

// ---------- updates ----------

async function checkForUpdates(manual) {
  try {
    const r = await updater.check();
    if (!r.available) return { status: 'current', name: VERSION.name };
    if (pendingUpdate && pendingUpdate.version === r.info.version) return { status: 'ready', name: r.info.name };
    // Never loop on an update that won't take: three tries, then only by hand.
    const tries = model.updAttempt && model.updAttempt.v === r.info.version ? model.updAttempt.n : 0;
    if (tries >= 3 && !manual) return { status: 'error', message: 'Focus ' + r.info.name + ' didn\'t install after 3 tries.' };
    model.updAttempt = { v: r.info.version, n: tries + 1 };
    store.flush();
    const v = await updater.install(r.info);
    pendingUpdate = v;
    broadcast();
    if (manual) setTimeout(function () { restartNow(false); }, 2500);
    return { status: 'ready', name: v.name || String(v.version), notes: r.info.notes || '' };
  } catch (e) {
    log('update: ' + e.message);
    return { status: 'error', message: e.message };
  }
}

function restartNow(hidden) {
  quitting = true;
  try { music && music.stop(); } catch (e) { }
  try { phoneBridge && phoneBridge.stop(); } catch (e) { }
  try { phone && phone.quit(); } catch (e) { }
  try { desktop && desktop.quit(); } catch (e) { }
  try { store.flush(); } catch (e) { }
  try { watcher.stop(); } catch (e) { }
  const args = process.argv.slice(1).filter(function (a) { return a !== '--hidden'; });
  if (hidden) args.push('--hidden');
  app.relaunch({ args: args });
  app.exit(0);
}

/** A downloaded update starts on its own once you're away from the PC (a restart redraws the desktop, which you'd
 *  see as a blink): nothing touched for a few minutes, or the PC locked; and Focus just sitting in the tray. */
function restartWhenIdle() {
  if (!pendingUpdate) return;
  let away = false;
  try { away = powerMonitor.getSystemIdleState(180) !== 'active'; } catch (e) { away = true; }
  const busy = !away || (phone && phone.isOpen()) || (mainWin && !mainWin.isDestroyed() && mainWin.isVisible()) || (notnowWin && !notnowWin.isDestroyed() && notnowWin.isVisible());
  if (!busy) { log('restarting into update ' + (pendingUpdate.name || pendingUpdate.version)); restartNow(true); }
}

function quit() {
  quitting = true;
  try { music && music.stop(); } catch (e) { }
  try { phoneBridge && phoneBridge.stop(); } catch (e) { }
  try { phone && phone.quit(); } catch (e) { }
  try { desktop && desktop.quit(); } catch (e) { }
  try { store.flush(); } catch (e) { }
  try { link.stop(); } catch (e) { }
  try { watcher.stop(); } catch (e) { }
  try { server.close(); } catch (e) { }
  app.quit();
}

// ---------- IPC ----------

function handle(name, fn) {
  ipcMain.handle(name, async function (e, arg) {
    try { return await fn(arg, e); } catch (err) { log('ipc ' + name + ': ' + (err && err.stack || err)); return { error: String(err && err.message || err) }; }
  });
}

function setupIpc() {
  handle('state:get', function () { return snapshot(); });
  handle('sched:plan', function () { try { return planWeek(); } catch (e) { return null; } });
  handle('sched:set', function (a) {
    a = a || {};
    const days = Object.assign({}, model.sched.days, a.days && typeof a.days === 'object' ? a.days : {});
    model.sched = S.normalize({ v: 2, days: days, names: a.names || model.sched.names, editedAt: model.sched.editedAt }, model.sched);
    schedChanged();
    return snapshot();
  });
  handle('pc:set', function (pc) {
    const { sanitize } = require('./lib/store');
    model.pc = sanitize({ pc: pc }).pc;
    store.save();
    broadcast();
    return snapshot();
  });
  handle('steps:set', function (a) {
    const day = S.dayKey(now());
    const arr = (model.steps[day] || [false, false, false]).slice();
    arr[a.i | 0] = !!a.on;
    // keep a month of checklists
    const keys = Object.keys(model.steps);
    if (keys.length > 40) keys.slice(0, keys.length - 40).forEach(function (k) { delete model.steps[k]; });
    model.steps[day] = arr;
    store.save();
    return arr;
  });
  handle('settings:set', function (a) {
    if (typeof a.startWithWindows === 'boolean') { model.settings.startWithWindows = a.startWithWindows; applyLoginItem(); }
    if (typeof a.phoneBeside === 'boolean') model.settings.phoneBeside = a.phoneBeside;
    if (typeof a.phoneClipboard === 'boolean') model.settings.phoneClipboard = a.phoneClipboard;
    if (a.phoneSide === 'left' || a.phoneSide === 'right') model.settings.phoneSide = a.phoneSide;
    if (['top', 'middle', 'bottom', 'side'].indexOf(a.phoneSpot) >= 0) model.settings.phoneSpot = a.phoneSpot;
    if (Number.isFinite(a.phoneSpeed) && a.phoneSpeed >= 0.4 && a.phoneSpeed <= 3) model.settings.phoneSpeed = a.phoneSpeed;
    if (phoneBridge && ('phoneBeside' in a || 'phoneSide' in a || 'phoneSpot' in a)) phoneBridge.refresh();
    if (typeof a.showWidget === 'boolean') { model.settings.showWidget = a.showWidget; if (!a.showWidget && phone) phone.collapse(); setWidget(a.showWidget); }
    let desk = false;
    if (typeof a.desktop === 'boolean') { model.settings.desktop = a.desktop; desk = true; }
    if (a.deskSide === 'left' || a.deskSide === 'right') { model.settings.deskSide = a.deskSide; desk = true; }
    if (a.deskStyle === 'live' || a.deskStyle === 'picture') { model.settings.deskStyle = a.deskStyle; desk = true; }
    if (a.deskSecond === 'day' || a.deskSecond === 'same') { model.settings.deskSecond = a.deskSecond; desk = true; }
    if (typeof a.phoneWifi === 'boolean') model.settings.phoneWifi = a.phoneWifi;
    let wallMoved = 'deskSide' in a;
    if (typeof a.deskWall === 'boolean') { model.settings.deskWall = a.deskWall; wallMoved = true; }
    if (typeof a.bibleVoice === 'string') model.settings.bibleVoice = a.bibleVoice.slice(0, 200);
    if (typeof a.bibleRate === 'number' && a.bibleRate >= 0.6 && a.bibleRate <= 2) model.settings.bibleRate = Math.round(a.bibleRate * 100) / 100;
    store.save();
    if (desk && desktop) desktop.apply();
    if (wallMoved && desktop) desktop.wallChanged();
    broadcast();
    return snapshot();
  });
  handle('pair:new', function () {
    model.pair.code = fc.newCode();
    model.pair.lastId = '';
    store.flush();
    link.start(model.pair.code);
    broadcast();
    return snapshot();
  });
  handle('clip:send', function () { sendClipboard(); return true; });
  handle('bible:text', function () { return fs.readFileSync(res('kjv.txt'), 'utf8'); });
  // reading it aloud with VoiceStudio (lib/voicestudio.js)
  handle('voice:voices', async function () {
    try { return { ok: true, voices: await voiceStudio.voices() }; }
    catch (e) { return { ok: false, off: e.code === 'off', error: e.message }; }
  });
  handle('voice:speak', async function (a) {
    const text = a && typeof a.text === 'string' ? a.text : '';
    if (!text.trim()) return { ok: false, error: 'nothing to read' };
    try { return { ok: true, audio: await voiceStudio.speak(text, model.settings.bibleVoice || '') }; }
    catch (e) {
      if (!voiceTold || Date.now() - voiceTold > 60000) { log('voice: ' + e.message); voiceTold = Date.now(); }
      return { ok: false, off: e.code === 'off', error: e.message };
    }
  });
  handle('bible:phone', async function (a) {
    if (!link.key) return { error: 'Pair with your phone first (Settings).' };
    const ok = await link.send('bible', { book: Math.max(0, Math.min(65, a.book | 0)), chapter: Math.max(1, a.chapter | 0) });
    return ok ? { ok: true } : { error: 'Couldn\'t reach your phone.' };
  });
  handle('journal:unlock', function () { return journalRead(); });
  handle('journal:save', function (entries) { return journalWrite(entries); });
  handle('pause:start', function (a) {
    const why = String(a && a.reason || '').trim();
    if (!P.reasonOk(why)) return { error: 'Write at least four words.' };
    model.pausedUntil = now() + 10 * S.MIN;
    store.logReason({ t: now(), exe: '(pause all)', why: why });
    store.save();
    hideNotNow();
    broadcast();
    log('paused blocking for 10 minutes');
    return { ok: true, until: model.pausedUntil };
  });
  handle('pause:end', function () { model.pausedUntil = 0; store.save(); broadcast(); return true; });
  handle('update:check', function () { return checkForUpdates(true); });
  handle('update:restart', function () { setTimeout(function () { restartNow(false); }, 300); return true; });
  handle('procs:refresh', function () { if (watcher) watcher.listProcesses(); return true; });
  handle('log:open', function () { shell.openPath(path.join(USER_DIR, 'log.txt')); return true; });
  handle('win:minimize', function (a, e) { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.minimize(); return true; });
  handle('win:close', function (a, e) { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.close(); return true; });
  handle('win:fullscreen', function (on, e) { const w = BrowserWindow.fromWebContents(e.sender); if (w && w === mainWin && w.isFullScreen() !== !!on) w.setFullScreen(!!on); return true; });
  handle('widget:move', function (a, e) {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || w !== widgetWin) return false;
    w.setPosition(Math.round(a.x), Math.round(a.y));
    if (a.done) { const p = w.getPosition(); model.settings.widget = { x: p[0], y: p[1] }; store.save(); }
    return true;
  });
  const DESK_IMAGES = { 'earth_day.jpg': 'image/jpeg', 'earth_night.jpg': 'image/jpeg', 'earth_water.png': 'image/png', 'earth_clouds.jpg': 'image/jpeg', 'milkyway.jpg': 'image/jpeg',
    'planets/saturn_ring.png': 'image/png' };
  ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'].forEach(function (w) { DESK_IMAGES['planets/' + w + '.jpg'] = 'image/jpeg'; });
  handle('desk:image', function (name) {
    const type = DESK_IMAGES[name];
    if (!type) return '';
    // the clouds: the latest live map when there is one, else the made-up map that ships with Focus;
    // the Earth: this month's 8K maps once they've been fetched
    const MAPS = { 'earth_day.jpg': 'day', 'earth_night.jpg': 'night', 'earth_water.png': 'water' };
    let live = name === 'earth_clouds.jpg' && clouds ? clouds.file() : null;
    if (MAPS[name] && earthMaps) live = earthMaps.file(MAPS[name]);
    const t = live && /\.jpg$/.test(live) ? 'image/jpeg' : type;
    return 'data:' + t + ';base64,' + fs.readFileSync(live || res('img', name)).toString('base64');
  });
  // The wallpaper: one picture for the desktop and the Focus window, kept in your Focus folder (never uploaded).
  // It's whatever you pick here, or whatever you set in Windows' own settings (the desktop module notices and calls
  // adoptWall). Kept as the original bytes, so its colour profile is honoured when it's drawn.
  // Picking reads the file and hands it to the settings page, which scales it with Chromium's own decoder.
  // That decoder honours the photo's colour profile (many cameras and phones save Adobe RGB or Display P3);
  // nativeImage ignores it, which made photos look washed out.
  handle('theme:pick', async function () {
    const owner = BrowserWindow.getFocusedWindow() || undefined;
    const r = await electron.dialog.showOpenDialog(owner, { title: 'Choose a wallpaper', properties: ['openFile'],
      filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp'] }] });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { canceled: true };
    const f = r.filePaths[0], size = fs.statSync(f).size;
    if (size > 80 * 1024 * 1024) return { error: 'That picture is too big (over 80 MB).' };
    const ext = path.extname(f).slice(1).toLowerCase();
    const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp' }[ext] || 'image/jpeg';
    return { photo: 'data:' + mime + ';base64,' + fs.readFileSync(f).toString('base64') };
  });
  handle('theme:save', function (dataUrl) {
    const m = /^data:image\/jpeg;base64,(.+)$/.exec(String(dataUrl || ''));
    if (!m) return { error: 'That picture couldn\'t be saved.' };
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 100 || buf[0] !== 0xFF || buf[1] !== 0xD8) return { error: 'That picture couldn\'t be saved.' };
    writeWall(buf);
    if (desktop) { desktop.wallChanged(); desktop.tick(); }
    broadcast();
    return snapshot();
  });
  handle('frame:open', function () { openFraming(); return true; });
  handle('frame:close', function () { closeFraming(); return true; });
  handle('frame:save', function (f) {
    const n = function (v, lo, hi) { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null; };
    const z = n(f && f.z, 1, 3), cx = n(f && f.cx, 0, 1), cy = n(f && f.cy, 0, 1);
    if (z != null && cx != null && cy != null) {
      model.settings.photoFrame = { at: model.settings.themePhotoAt || 0, z: Math.round(z * 1000) / 1000, cx: Math.round(cx * 10000) / 10000, cy: Math.round(cy * 10000) / 10000 };
      store.save();
      broadcast();
      log('desktop: photo fitted ' + JSON.stringify(model.settings.photoFrame));
    }
    closeFraming();
    return true;
  });
  handle('wall:list', function () { return { photos: wallFiles().map(function (f) { return { id: f.id, v: f.v }; }) }; });
  handle('wall:photo', async function (a) {
    const f = wallFiles().filter(function (x) { return a && x.id === a.id; })[0];
    if (!f) return '';
    try {
      if (a.full) {
        const buf = fs.readFileSync(path.join(WALL_DIR, f.id));
        return 'data:' + imageMime(buf) + ';base64,' + buf.toString('base64');
      }
      const jpg = await wallThumb(f);
      return jpg ? 'data:image/jpeg;base64,' + jpg.toString('base64') : '';
    } catch (e) { log('wall: ' + f.id + ': ' + e.message); return ''; }
  });
  // Adding photos: each is redrawn in true colours (a camera's colour profile honoured) at most 2560 across.
  handle('wall:add', async function () {
    const owner = BrowserWindow.getFocusedWindow() || undefined;
    const r = await electron.dialog.showOpenDialog(owner, { title: 'Pin up photos', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp'] }] });
    if (r.canceled || !r.filePaths || !r.filePaths.length) return { canceled: true };
    fs.mkdirSync(WALL_DIR, { recursive: true });
    let added = 0;
    const stamp = Date.now();
    for (const f of r.filePaths.slice(0, 40)) {
      try {
        if (fs.statSync(f).size > 80 * 1024 * 1024) continue;
        const jpg = await trueColourJpeg(f, 2560);
        if (!jpg) continue;
        fs.writeFileSync(path.join(WALL_DIR, stamp + '-' + String(added + 1).padStart(2, '0') + '.jpg'), jpg);
        added++;
      } catch (e) { log('wall: couldn\'t add ' + f + ': ' + e.message); }
    }
    if (added && model.settings.deskWall !== true) { model.settings.deskWall = true; store.save(); }
    log('wall: added ' + added + ' photo' + (added === 1 ? '' : 's'));
    wallChanged();
    return { added: added, state: snapshot() };
  });
  handle('wall:folder', function () {
    fs.mkdirSync(WALL_DIR, { recursive: true });
    shell.openPath(WALL_DIR);
    // anything you put in or take out there shows up on the wall a moment later
    setTimeout(wallChanged, 1500);
    return true;
  });
  handle('theme:photo', function () {
    try {
      const buf = fs.readFileSync(wallPath());
      return 'data:' + imageMime(buf) + ';base64,' + buf.toString('base64');
    } catch (e) { return ''; }
  });
  handle('desk:cloudinfo', function () { return clouds ? clouds.info() : { live: false, at: 0 }; });
  handle('flights:get', function (known) { return flights && model.settings.desktop ? flights.get(known) : {}; });
  handle('flights:detail', function (a) { return flights ? flights.detail(a && a.hex, a && a.callsign, !!(a && a.liveOnly)) : { error: 'off' }; });
  handle('phonebeside:state', function () { return phoneBridge ? phoneBridge.state() : null; });
  handle('calib:start', function () {
    if (!calib) return { error: 'Not ready yet.' };
    const r = calib.start();
    if (r.ok && mainWin && !mainWin.isDestroyed()) mainWin.hide();
    return r;
  });
  handle('music:get', function () { return music ? music.view() : null; });
  handle('music:do', function (a) { return music ? music.control(a) : false; });
  handle('music:open', function () { if (ytm) ytm.open(); return true; });
  handle('calib:forget', function () { if (calib) calib.forget(); broadcast(); return true; });
  handle('desk:action', function (a) {
    a = a || {};
    if (a.what === 'phone') { if (phone) phone.open(); }
    else if (a.what === 'music') { if (ytm) ytm.open(); }
    else if (a.what === 'bible') showMain('bible', { book: Math.max(0, Math.min(65, a.book | 0)), chapter: Math.max(1, a.chapter | 0) });
    else showMain(['god', 'today', 'home'].indexOf(a.what) >= 0 ? a.what : 'home');
    return true;
  });
  handle('widget:open', function () { if (phone) phone.open(); else showMain('home'); return true; });
  handle('notnow:pass', function (a) {
    const why = String(a && a.reason || '').trim();
    const exe = P.exeKey(a && a.exe);
    if (!exe || !P.reasonOk(why)) return { error: 'Write at least four words.' };
    const d = P.decideExe(model, exe, now());
    if (d.entertainment) return { error: 'Entertainment waits for Free time.' };
    model.passes[exe] = now() + 10 * S.MIN;
    store.logReason({ t: now(), exe: exe, why: why });
    store.save();
    hideNotNow();
    if (watcher && a.hwnd) watcher.restore(a.hwnd);
    return { ok: true };
  });
  handle('notnow:close', function () { hideNotNow(); return true; });
  handle('notnow:back', function () {
    hideNotNow();
    const cur = S.current(model.sched, now());
    showMain(cur.preset === 'god' ? 'god' : 'home');
    return true;
  });
}

// ---------- start ----------

function init() {
  store = new Store(USER_DIR, log);
  model = store.data;
  log('Focus ' + VERSION.name + ' starting from ' + APP_DIR + (BOOT.fellBack ? ' (fell back from a broken update)' : ''));

  link = new Link({
    fetch: function (u, o) { return electron.net.fetch(u, o); },
    getLastId: function () { return model.pair.lastId; },
    setLastId: function (id) { model.pair.lastId = id; store.save(); },
    log: log
  });
  link.on('message', onPhoneMessage);
  link.on('status', function () { broadcast(); });

  updater = makeUpdater({ fetch: function (u, o) { return electron.net.fetch(u, o); }, current: VERSION, userDir: USER_DIR, bundledDir: BOOT.bundledDir, bootstrapVersion: BOOT.version, log: log });

  watcher = new Watcher(log, USER_DIR);
  watcher.on('foreground', safe(function (fg) {
    lastFg = fg;
    if (desktop) desktop.foreground(fg);
    recordSeen(fg.exe, fg.title);
    evaluate();
  }));
  watcher.on('procs', safe(function (list) { list.forEach(function (p) { recordSeen(p.exe, p.title); }); }));

  setupIpc();
  createTray();
  createMain(!HIDDEN_START);
  if (model.settings.showWidget) setWidget(true);
  applyLoginItem();
  ensureShortcut();
  startLink();
  upgradeNotes();
  watcher.start();
  ensureWall();
  upgradePlan();
  desktop = makeDesktop({
    electron: electron, watcher: watcher, log: log, baseWeb: baseWeb, uiFile: ui, resFile: res, userDir: USER_DIR,
    model: model, save: function () { store.save(); }, schedKey: deskKey, broadcast: broadcast,
    input: new DeskInput(log, USER_DIR), adoptWall: adoptWall, wallInfo: wallInfo, wallFile: function () { return fs.existsSync(wallPath()) ? wallPath() : null; }
  });
  desktop.apply();
  // The night sky (Earth, clouds, flights) is no longer on the desktop, so nothing is downloaded for it.
  clouds = makeClouds({
    fetch: function (u, o) { return electron.net.fetch(u, o); }, userDir: USER_DIR, log: log,
    enabled: function () { return false; },
    onNew: function () {
      const i = clouds.info();
      desktop.windows().forEach(function (w) { if (!w.isDestroyed()) w.webContents.send('desk:clouds', i); });
      desktop.tick();
    }
  });
  clouds.start();
  earthMaps = makeEarthMaps({
    fetch: function (u, o) { return electron.net.fetch(u, o); }, userDir: USER_DIR, log: log,
    enabled: function () { return false; },
    onNew: function () { desktop.windows().forEach(function (w) { if (!w.isDestroyed()) w.webContents.send('desk:maps', true); }); }
  });
  earthMaps.start();
  flights = makeFlights({ fetch: function (u, o) { return electron.net.fetch(u, o); }, userDir: USER_DIR, log: log, home: { lat: 40.19, lon: -92.58 } });
  phone = makePhone({
    electron: electron, watcher: watcher, log: log, baseWeb: baseWeb, uiFile: ui, model: model, save: function () { store.save(); }, userDir: USER_DIR,
    widget: function () { return widgetWin && !widgetWin.isDestroyed() ? widgetWin : null; },
    widgetSpot: function () {
      const wa = screen.getPrimaryDisplay().workArea;
      return { x: wa.x + wa.width - 320, y: wa.y + wa.height - 130, width: 300, height: 110 };
    },
    setWidgetVisible: function (v) {
      if (!widgetWin || widgetWin.isDestroyed()) return;
      if (v) { if (model.settings.showWidget) widgetWin.showInactive(); } else widgetWin.hide();
    }
  });
  setTimeout(safe(function () { phone.prepare(); }), 3000);
  // The phone beside the monitor: the mouse and keyboard carry over to it, and its new files pop up beside it.
  const phoneControl = makePhoneControl({
    scrcpy: phone.find, adb: phone.files.adb, serial: phone.files.serial, log: log,
    settings: function () { return model.settings; }, save: function () { store.save(); }
  });
  phoneBridge = makePhoneBridge({
    electron: electron, control: phoneControl, mouse: new PhoneMouse(log, USER_DIR), files: phone.files, log: log, userDir: USER_DIR,
    settings: function () { return model.settings; }, baseWeb: baseWeb, uiFile: ui
  });
  phoneBridge.start();
  // "Line up your screens" (Settings): monitors in Windows' arrangement, and where the phone's pointer lands.
  calib = makeCalibrate({
    electron: electron, bridge: phoneBridge, log: log,
    settings: function () { return model.settings; }, save: function () { store.save(); }, baseWeb: baseWeb, uiFile: ui,
    onDone: function (msg) {
      if (mainWin && !mainWin.isDestroyed()) { mainWin.webContents.send('calib:done', msg); mainWin.show(); }
      broadcast();
    }
  });
  // The YouTube Music player: what's playing on this PC or the phone beside it, on the desktop, in Focus and on the
  // phone's home screen; its open buttons open your installed YouTube Music app.
  ytm = makeYTMusic({ electron: electron, log: log, settings: function () { return model.settings; }, save: function () { store.save(); } });
  const pcMedia = new PcMedia(log, USER_DIR);
  pcMedia.on('meta', function (m) { if (m.sessions) ytm.seen(m.sessions); });
  music = makeMusic({
    media: pcMedia, serial: phone.files.serial, run: makeAdbRun(phone.files.adb), nativeImage: nativeImage, log: log,
    live: function () { return !!(phoneControl && phoneControl.state() === 'live'); },
    onChange: function (v) {
      [mainWin].concat(desktop ? desktop.windows() : []).forEach(function (w) { if (w && !w.isDestroyed()) w.webContents.send('music', v); });
    },
    onLevel: function (l, r) {
      const lv = [Math.round(l * 1000), Math.round(r * 1000)];
      if (mainWin && !mainWin.isDestroyed() && mainWin.isVisible()) mainWin.webContents.send('music:level', lv);
      (desktop ? desktop.windows() : []).forEach(function (w) { if (!w.isDestroyed()) w.webContents.send('music:level', lv); });
    }
  });
  music.start();
  // the photo wall on the phone too: its photos go over whenever the phone's connected
  wallPhone = makeWallPhone({
    run: makeAdbRun(phone.files.adb), serial: phone.files.serial, dir: WALL_DIR, log: log,
    live: function () { return !!(phoneControl && phoneControl.state() === 'live'); },
    files: function () { return wallFiles(); },
    convert: function (f) { return trueColourJpeg(f, 2000); }
  });
  setTimeout(function () { wallPhone.sync(false); }, 20000);
  setInterval(function () { wallPhone.sync(false); }, 20000);
  ['display-added', 'display-removed', 'display-metrics-changed'].forEach(function (ev) {
    screen.on(ev, safe(function () { desktop.displaysChanged(); }));
  });
  setTimeout(function () { watcher.listProcesses(); }, 5000);
  setInterval(function () { watcher.listProcesses(); }, 10 * 60000);

  server = startServer({
    policy: function () { return P.sitePolicy(model, now()); },
    youtube: function (sec) {
      const t = now();
      const pol = P.sitePolicy(model, t);
      if (pol.yt.counting) { P.addYouTube(model, sec, t); store.save(); broadcast(); }
      return P.sitePolicy(model, t);
    },
    sendPage: async function (url) {
      if (!/^https?:\/\//i.test(url)) return { error: 'Only web links can be sent.' };
      if (!link.key) { notify('Pair with your phone first', 'Open Focus → Settings.'); return { error: 'not paired' }; }
      const ok = await link.send('open', { url: url.slice(0, 2000) });
      notify(ok ? 'Sent to your phone' : 'Couldn\'t reach your phone', ok ? url.slice(0, 100) : 'Check your internet connection.');
      return { ok: ok };
    },
    show: function (view) { showMain(['god', 'home', 'bible', 'today'].indexOf(view) >= 0 ? view : 'home'); return { ok: true }; }
  }, log);

  try {
    globalShortcut.register('Control+Alt+P', sendClipboard) || log('Ctrl+Alt+P is taken by another program');
  } catch (e) { log('shortcut: ' + e.message); }

  setInterval(safe(tick), 1500);
  setTimeout(function () { checkForUpdates(false); }, 60000);
  setInterval(function () { checkForUpdates(false); }, 6 * 3600000);
  setInterval(safe(restartWhenIdle), 60000);
  setTimeout(safe(ensureNotNow), 4000); // ready before the first Not now
  setTimeout(function () { fixWallColours().catch(function (e) { log('desktop: ' + e.message); }); }, 8000);
  try {
    powerMonitor.on('resume', safe(function () { startLink(); broadcast(); }));
    powerMonitor.on('unlock-screen', safe(function () { broadcast(); if (desktop) desktop.lock(false); }));
    powerMonitor.on('lock-screen', safe(function () { if (desktop) desktop.lock(true); }));
    powerMonitor.on('suspend', safe(function () { if (desktop) desktop.lock(true); }));
    powerMonitor.on('resume', safe(function () { if (desktop) { desktop.lock(false); desktop.displaysChanged(); } }));
  } catch (e) { }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', function () { showMain('home'); });
  if (process.platform === 'win32') app.setAppUserModelId(AUMID);
  app.on('window-all-closed', function () { /* lives in the tray */ });
  app.on('before-quit', function () { quitting = true; try { store && store.flush(); } catch (e) { } });
  app.on('will-quit', function () { try { globalShortcut.unregisterAll(); } catch (e) { } });
  app.whenReady().then(safe(init));
}

module.exports = { snapshot: function () { return snapshot(); } };
