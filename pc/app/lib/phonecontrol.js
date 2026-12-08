'use strict';
// A quiet, always-ready line to the phone for the mouse and keyboard: scrcpy's own server, started on the phone
// with no video and no audio, just its control channel. Through it Focus gives the phone a virtual USB mouse and
// keyboard (Android's UHID), so the phone draws its own pointer exactly as with a real mouse plugged in.
//
// The protocol is scrcpy's (app/src/control_msg.c in scrcpy 3.x): the server version must match the
// scrcpy-server file it runs, which sits next to scrcpy.exe.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const DEVICE_JAR = '/data/local/tmp/focus-scrcpy-server.jar';
const T_UHID_CREATE = 12, T_UHID_INPUT = 13, T_UHID_DESTROY = 14;
const ID_KEYBOARD = 1, ID_MOUSE = 2;

// scrcpy's mouse: 5 buttons, X, Y, wheel (relative, -127..127), horizontal pan.
const MOUSE_DESC = Buffer.from([
  0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
  0x05, 0x09, 0x19, 0x01, 0x29, 0x05, 0x15, 0x00, 0x25, 0x01, 0x95, 0x05, 0x75, 0x01, 0x81, 0x02,
  0x95, 0x01, 0x75, 0x03, 0x81, 0x01,
  0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
  0x05, 0x0C, 0x0A, 0x38, 0x02, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x01, 0x81, 0x06,
  0xC0, 0xC0
]);
// A standard keyboard: modifiers, a reserved byte, LEDs out, six keys.
const KEYBOARD_DESC = Buffer.from([
  0x05, 0x01, 0x09, 0x06, 0xA1, 0x01,
  0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02,
  0x95, 0x01, 0x75, 0x08, 0x81, 0x01,
  0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x91, 0x02,
  0x95, 0x01, 0x75, 0x03, 0x91, 0x01,
  0x95, 0x06, 0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x81, 0x00,
  0xC0
]);

function uhidCreate(id, name, desc) {
  const n = Buffer.from(String(name).slice(0, 60), 'utf8');
  const b = Buffer.alloc(1 + 2 + 2 + 2 + 1 + n.length + 2 + desc.length);
  let i = 0;
  b[i++] = T_UHID_CREATE;
  b.writeUInt16BE(id, i); i += 2;
  b.writeUInt16BE(0, i); i += 2;       // vendor
  b.writeUInt16BE(0, i); i += 2;       // product
  b[i++] = n.length; n.copy(b, i); i += n.length;
  b.writeUInt16BE(desc.length, i); i += 2;
  desc.copy(b, i);
  return b;
}
function uhidInput(id, data) {
  const b = Buffer.alloc(5 + data.length);
  b[0] = T_UHID_INPUT; b.writeUInt16BE(id, 1); b.writeUInt16BE(data.length, 3);
  Buffer.from(data).copy(b, 5);
  return b;
}
function uhidDestroy(id) { const b = Buffer.alloc(3); b[0] = T_UHID_DESTROY; b.writeUInt16BE(id, 1); return b; }

const clamp8 = function (v) { return Math.max(-127, Math.min(127, Math.round(v))) & 0xFF; };

/** Mouse reports for a movement: split into steps of at most 127 each way. */
function mouseReports(buttons, dx, dy, wheel, pan) {
  const out = [];
  dx = Math.round(dx || 0); dy = Math.round(dy || 0);
  do {
    const sx = Math.max(-127, Math.min(127, dx)), sy = Math.max(-127, Math.min(127, dy));
    out.push([buttons & 0x1F, sx & 0xFF, sy & 0xFF, out.length ? 0 : clamp8(wheel || 0), out.length ? 0 : clamp8(pan || 0)]);
    dx -= sx; dy -= sy;
  } while (dx || dy);
  return out;
}

// Clipboard messages (scrcpy 3.x). To the phone: GET_CLIPBOARD (type, copy key: none) and SET_CLIPBOARD (type,
// sequence u64 (0: no reply wanted), paste flag, u32 length, UTF-8). From the phone: CLIPBOARD (0, u32 length, UTF-8),
// ACK_CLIPBOARD (1, u64) and UHID_OUTPUT (2, id u16, size u16, data: the keyboard's caps-lock light and such).
const T_GET_CLIPBOARD = 8, T_SET_CLIPBOARD = 9;
const CLIP_MAX = (1 << 18) - 14;

function setClipboardMsg(text) {
  let t = Buffer.from(String(text || ''), 'utf8');
  if (t.length > CLIP_MAX) t = t.slice(0, CLIP_MAX);
  const b = Buffer.alloc(14 + t.length);
  b[0] = T_SET_CLIPBOARD;                 // bytes 1-8: sequence 0, byte 9: don't paste
  b.writeUInt32BE(t.length, 10);
  t.copy(b, 14);
  return b;
}

/** Splits what the phone sent into whole messages; keeps a partial one for next time. */
function readDeviceMessages(buf) {
  const clips = [];
  let i = 0;
  for (;;) {
    if (buf.length - i < 1) break;
    const type = buf[i];
    if (type === 0) {
      if (buf.length - i < 5) break;
      const n = buf.readUInt32BE(i + 1);
      if (buf.length - i < 5 + n) break;
      clips.push(buf.slice(i + 5, i + 5 + n).toString('utf8'));
      i += 5 + n;
    } else if (type === 1) {
      if (buf.length - i < 9) break;
      i += 9;
    } else if (type === 2) {
      if (buf.length - i < 5) break;
      const n = buf.readUInt16BE(i + 3);
      if (buf.length - i < 5 + n) break;
      i += 5 + n;
    } else { i = buf.length; break; }   // something unknown: drop it rather than misread everything after
  }
  return { clips: clips, rest: buf.slice(i) };
}

function makePhoneControl(o) {
  // o: { scrcpy(): Promise<string|null>, serial(): Promise<{serial}|{error}>, adb(): Promise<string|null>, log, settings(), save() }
  let shell = null, sock = null, state = 'off', starting = null, scid = '', version = '', using = '';
  const listeners = [], clipListeners = [];
  let inbox = Buffer.alloc(0);

  function run(exe, args, ms) {
    return new Promise(function (resolve) {
      let out = '', c;
      try { c = spawn(exe, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, out: e.message }); return; }
      const t = setTimeout(function () { try { c.kill(); } catch (e) { } }, ms || 15000);
      c.stdout.on('data', function (d) { out += d; });
      c.stderr.on('data', function (d) { out += d; });
      c.on('error', function (e) { out += e.message; });
      c.on('exit', function (code) { clearTimeout(t); resolve({ code: code, out: out }); });
    });
  }

  /** scrcpy's version, which its server insists on hearing back. */
  async function scrcpyVersion(exe) {
    const st = o.settings();
    let stamp = '';
    try { stamp = String(fs.statSync(exe).mtimeMs); } catch (e) { }
    if (st.scrcpyVersion && st.scrcpyVersionOf === exe + '|' + stamp) return st.scrcpyVersion;
    const r = await run(exe, ['--version'], 8000);
    const m = /scrcpy\s+v?(\d+\.\d+(?:\.\d+)?)/i.exec(r.out);
    if (!m) return '';
    st.scrcpyVersion = m[1]; st.scrcpyVersionOf = exe + '|' + stamp;
    if (o.save) o.save();
    return m[1];
  }

  // Every 30s: is this still the device to be on? (Your phone back on Wi-Fi after being reached by cable, or a
  // connection made to some other device before Focus knew which phone is yours.) If not, move over.
  setInterval(async function () {
    if (state !== 'live') return;
    try {
      const s = await o.serial();
      if (s.error || !s.serial || s.serial === using || state !== 'live') return;
      o.log('phone control: moving from ' + using + ' to ' + s.serial);
      stop();
      start();
    } catch (e) { }
  }, 30000).unref();

  function setState(s, why) {
    if (state === s) return;
    state = s;
    listeners.forEach(function (f) { try { f(s, why || ''); } catch (e) { } });
  }

  function stop() {
    const sh = shell, so = sock;
    shell = null; sock = null;
    if (so) { try { so.destroy(); } catch (e) { } }
    if (sh) { try { sh.kill(); } catch (e) { } }
    setState('off');
  }

  /** Connects (once at a time). Resolves true when the phone has its virtual mouse and keyboard. */
  function start() {
    if (state === 'live') return Promise.resolve(true);
    if (starting) return starting;
    starting = (async function () {
      try {
        setState('starting');
        const exe = await o.scrcpy();
        if (!exe) { setState('off', 'no scrcpy'); return false; }
        const jar = path.join(path.dirname(exe), 'scrcpy-server');
        if (!fs.existsSync(jar)) { setState('off', 'no scrcpy-server next to scrcpy'); return false; }
        const adb = await o.adb();
        if (!adb) { setState('off', 'no adb'); return false; }
        version = await scrcpyVersion(exe);
        if (!version) { setState('off', 'unknown scrcpy version'); return false; }
        const s = await o.serial();
        if (s.error) { setState('off', s.error); return false; }
        const serial = s.serial;
        let r = await run(adb, ['-s', serial, 'push', jar, DEVICE_JAR], 30000);
        if (r.code !== 0) { setState('off', 'push failed: ' + r.out.trim().split('\n').pop()); return false; }
        scid = ('0000000' + Math.floor(Math.random() * 0x7FFFFFFF).toString(16)).slice(-8);
        r = await run(adb, ['-s', serial, 'forward', 'tcp:0', 'localabstract:scrcpy_' + scid], 10000);
        const port = parseInt(String(r.out).trim(), 10);
        if (!(port > 0)) { setState('off', 'forward failed: ' + r.out.trim()); return false; }
        const cmd = 'CLASSPATH=' + DEVICE_JAR + ' app_process / com.genymobile.scrcpy.Server ' + version +
          ' scid=' + scid + ' log_level=info video=false audio=false control=true tunnel_forward=true' +
          ' send_device_meta=false cleanup=true power_on=false clipboard_autosync=true';
        const sh = spawn(adb, ['-s', serial, 'shell', cmd], { windowsHide: true });
        shell = sh;
        let said = '';
        sh.stdout.on('data', function (d) { said = (said + d).slice(-2000); });
        sh.stderr.on('data', function (d) { said = (said + d).slice(-2000); });
        sh.on('exit', function () {
          if (shell !== sh) return;
          o.log('phone control: the phone side stopped' + (said.trim() ? ': ' + said.trim().split('\n').slice(-3).join(' | ') : ''));
          stop();
        });
        // the server takes a moment to listen; the first byte it sends says it's there
        let so = null;
        for (let i = 0; i < 40 && shell === sh && !so; i++) {
          so = await connectOnce(port);
          if (!so) await new Promise(function (res) { setTimeout(res, 150); });
        }
        if (!so) { o.log('phone control: no answer from the phone' + (said.trim() ? ': ' + said.trim().split('\n').pop() : '')); stop(); return false; }
        sock = so;
        inbox = Buffer.alloc(0);
        so.on('data', function (d) {              // the phone's messages: its clipboard (the rest aren't needed)
          inbox = Buffer.concat([inbox, d]);
          const r = readDeviceMessages(inbox);
          inbox = r.rest;
          r.clips.forEach(function (t) { clipListeners.forEach(function (f) { try { f(t); } catch (e) { } }); });
        });
        so.on('error', function () { });
        so.on('close', function () { if (sock === so) { o.log('phone control: connection closed'); stop(); } });
        mouseOn = false; pending = null;          // the mouse is plugged in when the pointer first crosses over
        so.write(uhidCreate(ID_KEYBOARD, 'Focus keyboard', KEYBOARD_DESC));
        using = serial;
        setState('live');
        o.log('phone control: ready (' + serial + ', scrcpy ' + version + ')');
        return true;
      } catch (e) {
        o.log('phone control: ' + (e && e.stack || e));
        stop();
        return false;
      } finally { starting = null; }
    })();
    return starting;
  }

  function connectOnce(port) {
    return new Promise(function (resolve) {
      const so = net.connect(port, '127.0.0.1');
      let done = false;
      const fin = function (ok) { if (done) return; done = true; clearTimeout(t); if (!ok) { try { so.destroy(); } catch (e) { } resolve(null); } else resolve(so); };
      const t = setTimeout(function () { fin(false); }, 1500);
      so.once('data', function (d) {
        // the dummy byte; anything after it belongs to the stream
        if (d.length > 1) so.unshift(d.slice(1));
        fin(true);
      });
      so.once('error', function () { fin(false); });
      so.once('close', function () { fin(false); });
    });
  }

  function send(buf) { if (sock && state === 'live') { try { sock.write(buf); return true; } catch (e) { } } return false; }

  let buttons = 0, mouseOn = false, readyAt = 0, pending = null, flushTimer = null;
  // The virtual mouse is plugged in the first time the pointer crosses over (so the phone shows no pointer before
  // then). A new mouse takes a moment to be noticed, so movement in that moment is saved up.
  const PLUG_MS = 200;
  function sendMouse(dx, dy, wheel, pan) {
    mouseReports(buttons, dx, dy, wheel, pan).forEach(function (r) { send(uhidInput(ID_MOUSE, r)); });
  }
  function flush() {
    flushTimer = null;
    const q = pending || []; pending = null;
    q.forEach(function (m) { sendMouse(m[0], m[1], m[2], m[3]); });
  }
  const api = {
    start: start,
    stop: stop,
    state: function () { return state; },
    onState: function (f) { listeners.push(f); },
    /** Text copied on the phone (sent by the phone as it's copied, and when asked for with getClipboard). */
    onClipboard: function (f) { clipListeners.push(f); },
    /** Puts text on the phone's clipboard. */
    setClipboard: function (text) { return send(setClipboardMsg(text)); },
    /** Asks the phone for what's on its clipboard (the answer comes to onClipboard). */
    getClipboard: function () { return send(Buffer.from([T_GET_CLIPBOARD, 0])); },
    /** Relative movement, buttons (bit 0 left, 1 right, 2 middle, 3 back, 4 forward), wheel notches. */
    mouse: function (dx, dy, btns, wheel, pan) {
      if (btns != null) buttons = btns;
      if (!mouseOn) {
        if (!send(uhidCreate(ID_MOUSE, 'Focus mouse', MOUSE_DESC))) return;
        mouseOn = true; readyAt = Date.now() + PLUG_MS;
      }
      if (Date.now() < readyAt || pending) {
        // kept as separate moves: a jump to a corner and then a measured move from it mustn't be added together
        (pending = pending || []).push([dx || 0, dy || 0, wheel || 0, pan || 0]);
        if (!flushTimer) flushTimer = setTimeout(flush, Math.max(0, readyAt - Date.now()));
        return;
      }
      sendMouse(dx, dy, wheel, pan);
    },
    /** A keyboard report: modifier bits and up to six HID key codes. */
    keys: function (mods, codes) {
      const r = [mods & 0xFF, 0, 0, 0, 0, 0, 0, 0];
      (codes || []).slice(0, 6).forEach(function (c, i) { r[2 + i] = c & 0xFF; });
      send(uhidInput(ID_KEYBOARD, r));
    },
    /** Lets go of everything (leaving the phone mid-press must not leave a key or button stuck). */
    release: function () { buttons = 0; if (mouseOn) send(uhidInput(ID_MOUSE, [0, 0, 0, 0, 0])); send(uhidInput(ID_KEYBOARD, [0, 0, 0, 0, 0, 0, 0, 0])); },
    /** Wakes the screen (KEYCODE_WAKEUP does nothing if it's already on). */
    wake: async function () {
      const adb = await o.adb(), s = await o.serial();
      if (adb && s.serial) run(adb, ['-s', s.serial, 'shell', 'input keyevent 224'], 5000);
    }
  };
  return api;
}

module.exports = { makePhoneControl, setClipboardMsg, readDeviceMessages, uhidCreate, uhidInput, uhidDestroy, mouseReports, MOUSE_DESC, KEYBOARD_DESC, ID_MOUSE, ID_KEYBOARD };
