'use strict';
// One player for YouTube Music on the PC and the phone beside it.
//   The PC's playback: media.js (Windows' now-playing sessions).
//   The phone's playback: Focus on the phone (Music / MediaProvider), read over the phone's adb connection about
//   every second and a half while it's connected. The same read collects anything the phone's player asked the PC
//   to do (play, pause, skip), and the PC tells the phone what it's playing, so the phone's player shows it too.
// The screens get { pc, phone, phoneAllowed, phoneApp } through onChange; art comes as data: URLs.
const crypto = require('crypto');
const fs = require('fs');

const AUTH = 'content://com.caleb.focus.media';
const CMD = /^(toggle|play|pause|next|prev|seek:\d{1,9})$/;

function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
function artIdOf(n) { return n ? crypto.createHash('sha1').update(n.title + '|' + n.artist + '|' + n.album).digest('hex').slice(0, 16) : ''; }

/** The PC's playback, as sent to the phone (small enough for a command line). */
function forPhone(n) {
  if (!n) return '{}';
  const cut = function (s) { return String(s || '').slice(0, 160); };
  return JSON.stringify({ title: cut(n.title), artist: cut(n.artist), album: cut(n.album), playing: !!n.playing,
    position: Math.round(n.position || 0), duration: Math.round(n.duration || 0), artId: n.artId || '', art: !!n.artJpg });
}

/** The phone's report (MediaProvider now.json): { allowed, phone|null, cmds[] }, or null if it isn't one. */
function parsePhone(text) {
  let j;
  try { j = JSON.parse(String(text || '')); } catch (e) { return null; }
  if (!j || typeof j !== 'object' || typeof j.allowed !== 'boolean') return null;
  const p = j.phone && j.phone.title ? {
    device: 'phone', title: String(j.phone.title), artist: String(j.phone.artist || ''), album: String(j.phone.album || ''),
    playing: !!j.phone.playing, position: Math.max(0, Number(j.phone.position) || 0), duration: Math.max(0, Number(j.phone.duration) || 0),
    artId: String(j.phone.artId || ''), at: Date.now()
  } : null;
  const cmds = Array.isArray(j.cmds) ? j.cmds.map(String).filter(function (c) { return CMD.test(c); }).slice(0, 10) : [];
  return { allowed: j.allowed, phone: p, cmds: cmds };
}

function makeMusic(o) {
  // o: { media (PcMedia) | null, adb(), serial(), live() (phone connection up), nativeImage, log, onChange(view), run(args, opts) }
  let pc = null, phone = null, phoneAllowed = false, phoneApp = null;   // phoneApp: null unknown, false too old / none
  let pcArt = '', phoneArt = '', phoneArtId = '';
  let timer = null, busy = false, lastPushed = '', lastPushAt = 0, sentArt = '';
  let failures = 0;

  function view() {
    const strip = function (n, art) { return n ? Object.assign({}, n, { art: art || '', artFile: undefined }) : null; };
    return { pc: strip(pc, pcArt), phone: strip(phone, phoneArt), phoneAllowed: phoneAllowed, phoneApp: phoneApp, at: Date.now() };
  }
  function changed() { try { o.onChange(view()); } catch (e) { } }

  function imageData(file, size) {
    try {
      // from the bytes, not the path: Windows' covers come as PNG or JPEG in a file named .img
      let img = o.nativeImage.createFromBuffer(fs.readFileSync(file));
      if (img.isEmpty()) return null;
      const s = img.getSize();
      const k = size / Math.max(s.width, s.height);
      if (k < 1) img = img.resize({ width: Math.round(s.width * k), height: Math.round(s.height * k), quality: 'good' });
      return img.toJPEG(85);
    } catch (e) { return null; }
  }

  // ---------- the PC ----------
  let meterOn = false;
  function meter(on) { if (on !== meterOn && o.media && o.media.meter) { meterOn = on; o.media.meter(on); } }

  // Between songs Windows briefly has no song, and the next song's cover comes a moment after its title: the
  // player keeps showing the last song (and its cover) through that instead of blinking.
  let pcGone = null, pcArtFor = '', phoneGone = null;
  const HOLD = 4000;
  if (o.media) {
    o.media.on('now', function (n) {
      if (!n) {
        if (pc && !pcGone) pcGone = setTimeout(function () { pcGone = null; pc = null; pcArt = ''; pcArtFor = ''; meter(false); changed(); pushToPhone(false); }, HOLD);
        return;
      }
      clearTimeout(pcGone); pcGone = null;
      n.artId = artIdOf(n);
      const prev = pc;
      if (n.artFile && pcArtFor !== n.artFile) {
        const jpg = imageData(n.artFile, 360);
        if (jpg) { pcArt = 'data:image/jpeg;base64,' + jpg.toString('base64'); pcArtFor = n.artFile; n.artJpg = jpg; }
      } else if (n.artFile && prev) n.artJpg = prev.artJpg;
      // a new song with no cover yet: the old cover stays a few seconds, then goes
      if (!n.artFile && prev && prev.artId !== n.artId) {
        n.artJpg = null;
        const id = n.artId;
        setTimeout(function () { if (pc && pc.artId === id && !pc.artFile) { pcArt = ''; pcArtFor = ''; changed(); } }, HOLD);
      }
      pc = n;
      meter(!!n.playing);
      changed();
      pushToPhone(false);
    });
    // the visualizer's levels: Windows' volume meter, read only while music plays on this PC
    o.media.on('level', function (l, r) { if (o.onLevel) o.onLevel(l, r); });
    o.media.on('meta', function (m) {
      if (m.sessions) o.log('music: Windows has media sessions for ' + (m.sessions.length ? m.sessions.join(', ') : 'nothing'));
      else if (m.error) o.log('music: ' + m.error);
      else if (m.artError) o.log('music: no cover for this song: ' + m.artError);
    });
  }

  // ---------- the phone ----------
  async function adb(args, opts) { return o.run(args, opts); }

  async function pushToPhone(force) {
    if (!o.live() || phoneApp === false) return;
    const body = forPhone(pc);
    // the phone extrapolates the position; tell it again when something changes, or every 4s so it knows the PC is there
    const key = body.replace(/"position":\d+,/, '');
    if (!force && key === lastPushed && Date.now() - lastPushAt < 4000) return;
    lastPushed = key; lastPushAt = Date.now();
    const s = await o.serial();
    if (s.error) return;
    if (pc && pc.artJpg && pc.artId && sentArt !== pc.artId) {
      const r = await adb(['-s', s.serial, 'exec-in', 'content write --uri ' + q(AUTH + '/pc-art-' + pc.artId + '.jpg')], { input: pc.artJpg });
      if (r.code === 0) sentArt = pc.artId;
    }
    await adb(['-s', s.serial, 'shell', 'content call --uri ' + AUTH + ' --method pc --arg ' + q(body)]);
  }

  async function poll() {
    if (busy) return;
    if (!o.live()) {
      if (phone) { phone = null; phoneArt = ''; changed(); }
      return;
    }
    busy = true;
    try {
      const s = await o.serial();
      if (s.error) return;
      const r = await adb(['-s', s.serial, 'exec-out', 'content read --uri ' + AUTH + '/now.json'], { ms: 8000 });
      const rep = r.code === 0 ? parsePhone(r.out.toString('utf8')) : null;
      if (!rep) {
        failures++;
        if (phoneApp !== false && failures >= 3) { phoneApp = false; o.log('music: the phone\'s Focus has no music player yet (update it to 1.9)'); changed(); }
        return;
      }
      failures = 0;
      const firstTime = phoneApp !== true;
      phoneApp = true;
      phoneAllowed = rep.allowed;
      if (rep.phone && rep.phone.artId && rep.phone.artId !== phoneArtId) {
        const a = await adb(['-s', s.serial, 'exec-out', 'content read --uri ' + AUTH + '/phone-art.jpg'], { ms: 8000 });
        if (a.code === 0 && a.out.length > 100) { phoneArt = 'data:image/jpeg;base64,' + a.out.toString('base64'); phoneArtId = rep.phone.artId; }
      }
      if (!rep.phone) {
        // the same blink between songs on the phone
        if (phone && !phoneGone) phoneGone = setTimeout(function () { phoneGone = null; phone = null; phoneArt = ''; phoneArtId = ''; changed(); }, HOLD);
        rep.cmds.forEach(function (c) { if (o.media) o.media.do(c); });
        return;
      }
      clearTimeout(phoneGone); phoneGone = null;
      phone = rep.phone;
      rep.cmds.forEach(function (c) { if (o.media) o.media.do(c); });
      changed();
      if (firstTime) pushToPhone(true); else pushToPhone(false);
    } catch (e) { o.log('music: ' + e.message); }
    finally { busy = false; }
  }

  function start() {
    if (o.media) o.media.start();
    clearInterval(timer);
    timer = setInterval(function () {
      // an old phone app: only look again now and then
      if (phoneApp === false && Date.now() % 30000 > 1500) return;
      poll();
    }, 1500);
  }
  function stop() { clearInterval(timer); timer = null; meter(false); if (o.media) o.media.stop(); }

  /** A control from a player on the PC: { device: 'pc'|'phone', cmd }. */
  async function control(a) {
    const cmd = a && String(a.cmd || '');
    if (!CMD.test(cmd)) return false;
    if (a.device === 'phone') {
      if (!o.live()) return false;
      const s = await o.serial();
      if (s.error) return false;
      const r = await adb(['-s', s.serial, 'shell', 'content call --uri ' + AUTH + ' --method do --arg ' + q(cmd)]);
      setTimeout(poll, 350);
      return r.code === 0;
    }
    if (o.media) { o.media.do(cmd); return true; }
    return false;
  }

  return { start: start, stop: stop, control: control, view: view, poll: poll };
}

module.exports = { makeMusic, parsePhone, forPhone, artIdOf };
