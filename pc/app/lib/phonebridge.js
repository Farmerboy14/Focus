'use strict';
// The phone beside the monitor, as if it were another screen. Push the mouse past the edge where the phone sits and
// the pointer carries on across the phone (phonemouse.js watches the mouse; phonecontrol.js drives the phone's
// virtual mouse and keyboard). The line to the phone stays open in the background, so crossing over is instant.
// New photos, screenshots and downloads on the phone pop up in a small stack in that corner of the screen, ready to
// drag onto the PC (fresh.html).
const path = require('path');
const { makeClipFiles, windowsClipboard } = require('./clipfiles');

// Windows virtual-key codes to USB HID keyboard usages.
const VK = {};
for (let i = 0; i < 26; i++) VK[0x41 + i] = 0x04 + i;                 // A-Z
for (let i = 1; i <= 9; i++) VK[0x30 + i] = 0x1D + i;                 // 1-9
VK[0x30] = 0x27;                                                       // 0
for (let i = 0; i < 12; i++) VK[0x70 + i] = 0x3A + i;                 // F1-F12
for (let i = 1; i <= 9; i++) VK[0x60 + i] = 0x58 + i;                 // numpad 1-9
Object.assign(VK, {
  0x0D: 0x28, 0x1B: 0x29, 0x08: 0x2A, 0x09: 0x2B, 0x20: 0x2C, 0xBD: 0x2D, 0xBB: 0x2E, 0xDB: 0x2F, 0xDD: 0x30, 0xDC: 0x31,
  0xBA: 0x33, 0xDE: 0x34, 0xC0: 0x35, 0xBC: 0x36, 0xBE: 0x37, 0xBF: 0x38, 0x14: 0x39, 0x2C: 0x46, 0x91: 0x47, 0x13: 0x48,
  0x2D: 0x49, 0x24: 0x4A, 0x21: 0x4B, 0x2E: 0x4C, 0x23: 0x4D, 0x22: 0x4E, 0x27: 0x4F, 0x25: 0x50, 0x28: 0x51, 0x26: 0x52,
  0x90: 0x53, 0x6F: 0x54, 0x6A: 0x55, 0x6D: 0x56, 0x6B: 0x57, 0x60: 0x62, 0x6E: 0x63, 0x5D: 0x65, 0xE2: 0x64
});
// Modifier keys: their bit in the report's first byte.
const MOD = { 0xA2: 0x01, 0xA0: 0x02, 0xA4: 0x04, 0x5B: 0x08, 0xA3: 0x10, 0xA1: 0x20, 0xA5: 0x40, 0x5C: 0x80, 0x11: 0x01, 0x10: 0x02, 0x12: 0x04 };

/** Keeps track of held keys and turns each key event into the next keyboard report. */
function makeKeyboard() {
  let mods = 0, keys = [];
  return {
    event: function (vk, ext, isDown) {
      if (MOD[vk] != null) {
        // the generic Ctrl/Alt with the extended flag are the right-hand ones
        let bit = MOD[vk];
        if ((vk === 0x11 || vk === 0x12) && ext) bit <<= 4;
        mods = isDown ? (mods | bit) : (mods & ~bit);
        return { mods: mods, keys: keys.slice() };
      }
      let code = VK[vk];
      if (vk === 0x0D && ext) code = 0x58;                 // the numpad's Enter
      if (code == null) return null;
      const at = keys.indexOf(code);
      if (isDown && at < 0) { keys.push(code); if (keys.length > 6) keys.shift(); }
      if (!isDown && at >= 0) keys.splice(at, 1);
      return { mods: mods, keys: keys.slice() };
    },
    reset: function () { mods = 0; keys = []; }
  };
}

/** The strip of the screen's edge beside the phone, in real pixels. */
function zoneFor(displays, side, spot, toPhysical, cal) {
  if (!displays.length) return null;
  const d = displays.slice().sort(function (a, b) {
    return side === 'left' ? a.bounds.x - b.bounds.x : (b.bounds.x + b.bounds.width) - (a.bounds.x + a.bounds.width);
  })[0];
  const p = toPhysical(d.bounds);
  const band = { top: [0, 0.55], middle: [0.25, 0.75], bottom: [0.45, 1], side: [0, 1] }[spot] || [0.45, 1];
  const c = calFits(cal, side, p) ? cal : null;
  return {
    side: side === 'left' ? 'left' : 'right',
    edgeX: side === 'left' ? p.x : p.x + p.width - 1,
    // lined up: exactly where the phone's screen is; otherwise the part of the edge picked in Settings
    y1: c ? Math.round(p.y + c.top) : Math.round(p.y + p.height * band[0]),
    y2: c ? Math.round(p.y + c.bottom) : Math.round(p.y + p.height * band[1]) - 1,
    cx: Math.round(p.x + p.width / 2), cy: Math.round(p.y + p.height / 2),
    display: d, phys: p, cal: c
  };
}

/** Whether a saved calibration still belongs to this screen and side (a different screen there needs a new one). */
function calFits(cal, side, p) {
  return !!(cal && cal.side === (side === 'left' ? 'left' : 'right') && cal.disp && cal.disp.width === p.width && cal.disp.height === p.height &&
    Number.isFinite(cal.a) && cal.a > 0 && Number.isFinite(cal.b) && cal.bottom > cal.top);
}

/** How far down from the phone's top edge to move its pointer (in mouse counts, from a corner) for a height on the PC. */
function countsAt(cal, yRel) { return Math.max(0, Math.min(30000, Math.round(cal.a * yRel + cal.b))); }

/** The lined-up monitors beside the main one, as the mouse helper wants them: the height mapping and where each
 *  monitor is now (real pixels). A monitor that's been swapped for another size, or moved to the other side, drops out. */
function seamsFor(displays, primary, cals, toPhysical) {
  if (!Array.isArray(cals) || !primary) return [];
  const mp = toPhysical(primary.bounds), m = primary.bounds;
  const out = [];
  cals.forEach(function (c) {
    if (!c || mp.width !== c.mainSize.width || mp.height !== c.mainSize.height) return;
    const n = displays.filter(function (d) {
      if (d.id === primary.id) return false;
      const b = d.bounds, p = toPhysical(b);
      const beside = c.side === 'left' ? b.x + b.width === m.x : b.x === m.x + m.width;
      return beside && p.width === c.otherSize.width && p.height === c.otherSize.height;
    })[0];
    if (n) out.push({ a: c.a, b: c.b, main: mp, other: toPhysical(n.bounds) });
  });
  return out;
}

function makePhoneBridge(o) {
  // o: { electron, control, mouse (PhoneMouse), files (phonefiles), log, settings(), baseWeb(), uiFile() }
  const { screen, BrowserWindow, ipcMain } = o.electron;
  const kb = makeKeyboard();
  let on = false, zone = null, retry = null, aliveTimer = null, onPhone = false, rx = 0, ry = 0, wheelRest = 0, panRest = 0;
  let fresh = null, freshTimer = null, seen = 0, freshItems = [];

  function settings() { return o.settings(); }
  // Windows, and Linux under X11 (phonemouse-x11.py)
  const canCross = process.platform === 'win32' || process.platform === 'linux';
  function wanted() { return canCross && settings().phoneBeside !== false; }
  function physical(r) { try { return screen.dipToScreenRect ? screen.dipToScreenRect(null, r) : r; } catch (e) { return r; } }

  function placeZone() {
    zone = zoneFor(screen.getAllDisplays(), settings().phoneSide || 'right', settings().phoneSpot || 'bottom', physical, settings().phoneCal);
    if (zone) o.mouse.zone({ side: zone.side, edgeX: zone.edgeX, y1: zone.y1, y2: zone.y2, cx: zone.cx, cy: zone.cy, phoneW: 1280 });
  }

  function speed() { const s = Number(settings().phoneSpeed); return s > 0.2 && s < 4 ? s : 1; }

  o.mouse.on('line', function (line) {
    const p = line.split(' ');
    switch (p[0]) {
      case 'enter':
        onPhone = true; rx = 0; ry = 0; wheelRest = 0; panRest = 0;
        kb.reset();
        o.control.wake();
        if (clipFiles) clipFiles.toPhone();      // a file or picture copied on the PC, ready to paste on the phone
        // start at the phone's near edge, so the pointer seems to carry straight on from the PC
        if (zone && zone.cal) {
          // lined up: from the phone's top corner, down to the height level with where the mouse left the PC
          const f = Math.max(0, Math.min(1, Number(p[1]) || 0));
          place(countsAt(zone.cal, (zone.y1 - zone.phys.y) + f * (zone.y2 - zone.y1)));
        } else {
          // (and up out of the corner it was tucked into when it last left)
          o.control.mouse(zone && zone.side === 'left' ? 4000 : -4000, -400, 0);
        }
        clearInterval(aliveTimer);
        aliveTimer = setInterval(function () { if (o.control.state() === 'live') o.mouse.alive(); else o.mouse.leave(); }, 700);
        o.mouse.alive();
        break;
      case 'm': {
        const k = speed();
        rx += Number(p[1]) * k; ry += Number(p[2]) * k;
        const dx = Math.trunc(rx), dy = Math.trunc(ry);
        rx -= dx; ry -= dy;
        if (dx || dy) o.control.mouse(dx, dy);
        break;
      }
      case 'b': o.control.mouse(0, 0, Number(p[1]) | 0); break;
      case 'w': {
        wheelRest += Number(p[1]) / 120;
        const n = Math.trunc(wheelRest);
        if (n) { wheelRest -= n; o.control.mouse(0, 0, null, n, 0); }
        break;
      }
      case 'h': {
        panRest += Number(p[1]) / 120;
        const n = Math.trunc(panRest);
        if (n) { panRest -= n; o.control.mouse(0, 0, null, 0, n); }
        break;
      }
      case 'k': {
        const r = kb.event(Number(p[1]), p[2] === '1', p[3] === 'd');
        if (r) o.control.keys(r.mods, r.keys);
        break;
      }
      case 'drag':                              // "drag up": you let go on the PC
        dragLetGo = true;
        if (carrying) setTimeout(function () { carrying = null; showFresh(); }, 1500);
        break;
      case 'leave':
        if (p[1] === 'drag') { dragOff(); break; }
        onPhone = false;
        clearInterval(aliveTimer); aliveTimer = null;
        kb.reset();
        o.control.release();
        // The phone keeps showing its pointer even with the mouse gone, so it's tucked into the far bottom corner,
        // where only the arrow's tip fits and the screen's rounded corner hides that.
        park();
        if (clipOn()) {
          // anything copied on the phone, ready to paste on the PC: text comes straight back; if none does, the
          // phone's clipboard holds a file or picture (or nothing), which takes Focus on the phone to fetch
          const asked = Date.now();
          o.control.getClipboard();
          if (clipFiles) setTimeout(function () { if (phoneSaidAt < asked && !onPhone) clipFiles.fromPhone(); }, 500);
        }
        if (p[1] && p[1] !== 'edge') o.log('phone mouse: back on the PC (' + p[1] + ')');
        showFresh();
        break;
    }
  });

  o.control.onState(function (s, why) {
    o.mouse.arm(s === 'live' && !calibrating);
    if (s === 'live') { startFresh(); startClip(); }
    if (s === 'off') {
      stopFresh(); stopClip();
      if (on) { clearTimeout(retry); retry = setTimeout(connect, why === 'no scrcpy' || why === 'no adb' ? 120000 : 20000); }
    }
  });

  /** The phone's pointer at its near edge, this many counts down from its top corner. */
  function place(counts) {
    const near = zone && zone.side === 'left' ? 4000 : -4000;
    o.control.mouse(near, -8000, 0);
    if (counts > 0) o.control.mouse(0, counts, 0);
  }
  /** The phone's pointer out of sight in its far bottom corner. */
  function park() { o.control.mouse(zone && zone.side === 'left' ? -4000 : 4000, 8000, 0); }

  let calibrating = false;
  function connect() { if (on) o.control.start(); }

  // The mouse helper runs while either the phone is beside the screen or monitors have been lined up.
  let mouseOn = false;
  function seamList() { return seamsFor(screen.getAllDisplays(), screen.getPrimaryDisplay(), settings().screenCal, physical); }
  function syncMouse() {
    const seams = process.platform === 'win32' ? seamList() : [];
    const need = canCross && (wanted() || seams.length > 0);
    if (need && !mouseOn) { mouseOn = true; o.mouse.start(); }
    if (!need && mouseOn) { mouseOn = false; o.mouse.stop(); }
    if (mouseOn && o.mouse.seams) o.mouse.seams(seams);
  }

  function start() {
    syncMouse();
    if (!wanted() || on) return;
    on = true;
    if (!mouseOn) { mouseOn = true; o.mouse.start(); }
    placeZone();
    setTimeout(connect, 4000);   // let Focus finish starting first
  }
  /** Stops the phone side (the mouse helper carries on for lined-up monitors). */
  function stopPhone() {
    if (!on) return;
    on = false;
    clearTimeout(retry);
    clearInterval(aliveTimer); aliveTimer = null; onPhone = false;
    o.mouse.arm(false);
    o.control.stop();
    stopFresh(); stopClip();
  }
  function stop() {
    stopPhone();
    if (mouseOn) { mouseOn = false; o.mouse.stop(); }
  }

  // ---------- one clipboard: copy on either, paste on the other ----------
  // Text only (it's what the phone's connection carries). Copies a password manager marks as private on the PC
  // stay on the PC. `shared` is the text both sides have, so a copy isn't bounced back to where it came from.

  const clip = o.electron.clipboard;   // Electron's: text only, and every call answers later (a promise)
  let clipTimer = null, shared = null, phoneSaidAt = 0, lastSeq = null, polling = false;
  // What's on the PC's clipboard and when it changed, from the mouse helper (Windows); null if it can't say.
  function pcInfo() { return o.mouse.clipInfo ? o.mouse.clipInfo() : Promise.resolve(null); }
  // files and pictures (clipfiles.js): sent across as the mouse crosses
  const clipPC = o.clipPC || (process.platform === 'win32' ? windowsClipboard(pcInfo) : null);
  const clipFiles = clip && o.files && o.userDir && clipPC ? makeClipFiles({
    adb: o.files.adb, serial: o.files.serial, pc: clipPC, userDir: o.userDir, log: o.log,
    enabled: function () { return clipOn(); }
  }) : null;
  function clipOn() { return !!clip && settings().phoneClipboard !== false && o.control.state() === 'live'; }
  async function pcText() { try { return String((await clip.readText()) || ''); } catch (e) { return ''; } }
  async function startClip() {
    clearInterval(clipTimer);
    if (!clip) return;
    // what's already on the PC when the phone connects stays put
    shared = await pcText();
    const i = await (clipPC ? clipPC.info() : pcInfo());
    lastSeq = i ? i.seq : null;
    if (clipFiles) clipFiles.settle();
    clipTimer = setInterval(pollClip, 600);
  }
  async function pollClip() {
    if (polling || !clipOn()) return;
    polling = true;
    try {
      const i = await (clipPC ? clipPC.info() : pcInfo());
      if (i) {
        if (i.seq === lastSeq) return;      // nothing new copied
        lastSeq = i.seq;
        if (i.private || !i.text) return;   // a password manager's private copy, or not text
      }
      const t = await pcText();
      if (!t || t === shared || t.length > 250000) return;
      shared = t;
      o.control.setClipboard(t);
    } catch (e) { } finally { polling = false; }
  }
  function stopClip() { clearInterval(clipTimer); clipTimer = null; }
  if (o.control.onClipboard) o.control.onClipboard(function (t) {
    phoneSaidAt = Date.now();
    if (clipFiles) clipFiles.phoneText();
    if (!clip || settings().phoneClipboard === false || typeof t !== 'string' || !t || t === shared) return;
    shared = t;
    Promise.resolve().then(function () { return clip.writeText(t); }).catch(function () { });
  });

  // ---------- dragging something off the phone ----------
  // Pushed off the phone holding something: Focus there opens a drop spot and the phone's button is let go over it;
  // what landed comes across and its card appears under the pointer. Still holding the button? It's pressed on the
  // card, so the drag carries on across the PC. Let go already? The card waits in the corner like any new file.
  let carrying = null, dragLetGo = false;
  async function dragOff() {
    onPhone = false;
    clearInterval(aliveTimer); aliveTimer = null;
    kb.reset();
    dragLetGo = false;
    let released = false;
    const release = function () { if (!released) { released = true; o.control.release(); } };
    carrying = [{ id: 'pending', name: 'Bringing it over…', size: 0, kind: 'file', thumb: '', pending: true, at: Date.now() }];
    showCarry();
    let r = null;
    try { r = clipFiles ? await clipFiles.dropFromPhone(release) : null; } catch (e) { o.log('drag: ' + e.message); }
    release();
    park();
    if (r && r.text && clip) { shared = r.text; Promise.resolve().then(function () { return clip.writeText(r.text); }).catch(function () { }); }
    const items = r ? r.files.map(function (f) { return o.files.adopt ? o.files.adopt(f.path, f.mime) : null; }).filter(Boolean) : [];
    if (!items.length) { carrying = null; showFresh(); return; }
    items.forEach(function (it) {
      freshItems = freshItems.filter(function (f) { return f.id !== it.id; });
      freshItems.unshift(Object.assign({ at: Date.now() }, it));
    });
    freshItems = freshItems.slice(0, 4);
    carrying = items.map(function (it) { return Object.assign({ at: Date.now() }, it); });
    const card = showCarry();
    if (!dragLetGo && card && o.mouse.press) {
      const pt = physicalPoint(card);
      const pressed = await o.mouse.press(pt.x, pt.y);
      if (!pressed) { carrying = null; showFresh(); }
    } else { carrying = null; showFresh(); }
  }
  function physicalPoint(p) { try { return screen.dipToScreenPoint ? screen.dipToScreenPoint(p) : p; } catch (e) { return p; } }
  /** The cards being carried, under the pointer. Returns the middle of the first card (screen point), or null. */
  function showCarry() {
    if (!carrying) return null;
    const w = freshWin();
    const c = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(c).workArea;
    const h = 24 + carrying.length * 92;
    const x = Math.max(wa.x, Math.min(wa.x + wa.width - 300, c.x - 150));
    const y = Math.max(wa.y, Math.min(wa.y + wa.height - h, c.y - 52));
    w.setBounds({ x: x, y: y, width: 300, height: h });
    const go = function () { w.webContents.send('fresh:items', carrying || freshItems); w.showInactive(); };
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go();
    return { x: x + 150, y: y + 12 + 40 };
  }

  // ---------- new files from the phone, in that corner of the screen ----------

  function startFresh() {
    clearInterval(freshTimer);
    seen = 0;
    look();
    freshTimer = setInterval(look, 6000);
  }
  function stopFresh() { clearInterval(freshTimer); freshTimer = null; }

  let looking = false;
  async function look() {
    if (looking || !o.files || o.control.state() !== 'live') return;
    looking = true;
    try {
      const r = await o.files.list();
      if (!r.items || !r.items.length) return;
      const newest = r.items[0].mtime;
      if (!seen) { seen = newest; return; }             // what was already there when Focus connected isn't news
      const fresh2 = r.items.filter(function (it) { return it.mtime > seen; });
      if (!fresh2.length) return;
      seen = newest;
      for (const it of fresh2.slice(0, 4).reverse()) {
        const f = await o.files.fetch(it.id);
        if (f.item) addFresh(f.item);
      }
    } catch (e) { o.log('phone files: ' + e.message); }
    finally { looking = false; }
  }

  function freshWin() {
    if (fresh && !fresh.isDestroyed()) return fresh;
    fresh = new BrowserWindow({
      width: 300, height: 120, show: false, frame: false, transparent: true, resizable: false, alwaysOnTop: true, skipTaskbar: true,
      focusable: false, hasShadow: false, backgroundColor: '#00000000', title: 'From your phone', webPreferences: o.baseWeb()
    });
    fresh.setAlwaysOnTop(true, 'pop-up-menu');
    fresh.loadFile(o.uiFile('fresh.html'));
    fresh.on('closed', function () { fresh = null; });
    return fresh;
  }

  function placeFresh() {
    const w = freshWin();
    const d = zone ? zone.display : screen.getPrimaryDisplay();
    const wa = d.workArea;
    const n = Math.max(1, freshItems.length);
    const h = Math.min(wa.height - 40, 24 + n * 92);
    const x = (settings().phoneSide === 'left') ? wa.x + 16 : wa.x + wa.width - 300 - 16;
    w.setBounds({ x: x, y: wa.y + wa.height - h - 16, width: 300, height: h });
  }

  function addFresh(item) {
    freshItems = freshItems.filter(function (f) { return f.id !== item.id; });
    freshItems.unshift(Object.assign({ at: Date.now() }, item));
    freshItems = freshItems.slice(0, 4);
    if (!onPhone) showFresh();
  }

  function showFresh() {
    if (carrying) return;                     // the cards are under the pointer just now
    freshItems = freshItems.filter(function (f) { return Date.now() - f.at < 5 * 60000; });
    if (!freshItems.length) { if (fresh && !fresh.isDestroyed()) fresh.hide(); return; }
    const w = freshWin();
    placeFresh();
    const go = function () { w.webContents.send('fresh:items', freshItems); w.showInactive(); };
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go();
  }

  ipcMain.handle('fresh:dismiss', function (e, id) {
    freshItems = id ? freshItems.filter(function (f) { return f.id !== id; }) : [];
    showFresh();
    return true;
  });

  screen.on('display-metrics-changed', function () { if (on) placeZone(); syncMouse(); });
  screen.on('display-added', function () { if (on) placeZone(); syncMouse(); });
  screen.on('display-removed', function () { if (on) placeZone(); syncMouse(); });

  return {
    start: start,
    stop: stop,
    /** Settings changed: on/off, side, spot. */
    refresh: function () { if (wanted()) { start(); placeZone(); } else stopPhone(); syncMouse(); },
    state: function () { return { on: on, phone: o.control.state(), onPhone: onPhone, lined: !!(zone && zone.cal) }; },
    /** For "Line up your screens": the screen beside the phone, and moving the phone's pointer while the PC's
     *  mouse stays on the PC. */
    zone: function () { placeZone(); return zone; },
    live: function () { return on && o.control.state() === 'live'; },
    calibrating: function (yes) {
      calibrating = !!yes;
      if (yes && onPhone) o.mouse.leave();
      o.mouse.arm(!yes && on && o.control.state() === 'live');
      if (yes) o.control.wake();
    },
    place: place,
    park: park,
    wake: function () { o.control.wake(); }
  };
}

module.exports = { makePhoneBridge, makeKeyboard, zoneFor, calFits, countsAt, seamsFor, VK, MOD };
