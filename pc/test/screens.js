'use strict';
// Renders every window and view in Chromium with a stubbed IPC (backed by the real logic modules)
// and saves one screenshot per view. Usage: node test/screens.js <outDir>
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const S = require('../app/lib/schedule');
const P = require('../app/lib/policy');
const { defaults } = require('../app/lib/store');

const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist', 'shots'));
fs.mkdirSync(OUT, { recursive: true });
const UI = path.join(__dirname, '..', 'app', 'ui');
const KJV = fs.readFileSync(path.join(__dirname, '..', 'app', 'res', 'kjv.txt'), 'utf8');

// Each page runs at a fixed clock time (Monday 2026-11-02 unless said otherwise), in the default week.
const MON = (h, m) => new Date(2026, 10, 2, h, m || 0).getTime();

function backend(T) {
  const model = defaults();
  model.sched.editedAt = T;
  if (process.env.WALL) model.settings.themePhotoAt = 1;
  if (process.env.FRAME) { const f = process.env.FRAME.split(',').map(Number); model.settings.photoFrame = { at: 1, z: f[0], cx: f[1], cy: f[2] }; }
  model.pc.presets.work.modes = { excel: P.ALLOW, chrome: P.REASON, spotify: P.BLOCK };
  model.pc.presets.work.sites = ['news.ycombinator.com'];
  model.seen = { chrome: { t: 3, title: 'Google Chrome' }, excel: { t: 2, title: 'Book1 - Excel' }, code: { t: 4, title: 'VS Code' }, spotify: { t: 1, title: 'Spotify' }, obs64: { t: 0, title: 'OBS' } };
  model.yt = { day: S.dayKey(T), usedSec: 7 * 60 };
  let journal = [
    { t: Date.now() - 86400000 * 3, kind: 'Request', text: 'Wisdom for the store and the Ledger build', answered: 0 },
    { t: Date.now() - 86400000 * 5, kind: 'Thanks', text: 'Thank You for a steady week of sales', answered: 0 },
    { t: Date.now() - 86400000 * 10, kind: 'Request', text: 'Patience on the long work nights', answered: Date.now() - 86400000 * 2 }
  ];
  const snap = () => {
    const t = T;
    return {
      now: t, sched: model.sched, cur: S.current(model.sched, t), today: S.dayOf(t), slots: S.slots(model.sched, t), upcoming: S.upcoming(model.sched, t, 3),
      nextFree: S.nextFree(model.sched, t), pc: model.pc, ytUsedMin: 7, steps: [true, false, false], settings: model.settings, paused: 0,
      pair: { code: 'K7QM-2XPA-9RTB-HW4E', status: 'live', lastMessage: t - 120000, lastHeard: t }, version: { name: '1.0', version: 1, pending: '' },
      wall: process.env.WALLDIR ? { on: true, sig: 'test', n: fs.readdirSync(process.env.WALLDIR).filter((f) => /\.jpg$/.test(f)).length } : { on: false, sig: '', n: 0 },
      seen: Object.keys(model.seen).map((k) => ({ exe: k, title: model.seen[k].title })), reasons: [{ t: t - 600000, exe: 'chrome', why: 'look up the supplier invoice portal' }], platform: 'win32', desk: { mode: 'live', why: '' }
    };
  };
  return async function (name, arg) {
    switch (name) {
      case 'state:get': return snap();
      case 'sched:set': model.sched = S.normalize({ v: 2, days: Object.assign({}, model.sched.days, arg.days || {}), names: arg.names || model.sched.names, editedAt: T }, model.sched); return snap();
      case 'pc:set': model.pc = arg; return snap();
      case 'bible:text': return KJV;
      case 'voice:voices': return { ok: true, voices: [{ id: 'v1', name: 'Warm narrator · kokoro' }, { id: 'v2', name: 'Grandpa' }] };
      case 'voice:speak': spokenLines.push(arg.text); return { ok: true, audio64: fs.readFileSync(path.join(__dirname, 'quiet.mp3')).toString('base64') };
      case 'music:get': {
        const art = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(__dirname, '..', 'app', 'res', 'img', 'desk_dawn.jpg')).toString('base64');
        if (process.env.MUSIC === 'none') return { pc: null, phone: null, phoneAllowed: false, phoneApp: true };
        return { pc: { device: 'pc', title: 'Way Maker', artist: 'Leeland', album: 'Better Word', playing: true, position: 83000, duration: 301000, at: Date.now(), art: art },
          phone: process.env.MUSIC === 'both' ? { device: 'phone', title: 'Goodness of God', artist: 'Bethel Music', album: 'Victory', playing: false, position: 20000, duration: 296000, at: Date.now(), art: '' } : null,
          phoneAllowed: true, phoneApp: true };
      }
      case 'wall:list': return { photos: fs.readdirSync(process.env.WALLDIR).filter((f) => /\.jpg$/.test(f)).sort().map((f) => ({ id: f, v: 1 })) };
      case 'wall:photo': return 'data:image/jpeg;base64,' + fs.readFileSync(path.join(process.env.WALLDIR, arg.full ? '' : '.thumbs', arg.id)).toString('base64');
      case 'theme:photo': return process.env.WALL ? 'data:image/jpeg;base64,' + fs.readFileSync(process.env.WALL).toString('base64') : '';
      case 'desk:image': return 'data:' + (/png$/.test(arg) ? 'image/png' : 'image/jpeg') + ';base64,' + fs.readFileSync(path.join(__dirname, '..', 'app', 'res', 'img', arg)).toString('base64');
      case 'journal:unlock': return { entries: journal };
      case 'journal:save': journal = arg; return { ok: true };
      case 'steps:set': return [true, !!arg.on, false];
      case 'pause:start': return P.reasonOk(arg.reason) ? { ok: true, until: Date.now() + 600000 } : { error: 'Write at least four words.' };
      default: return true;
    }
  };
}

const spokenLines = [];
const STUB = function () {
  const handlers = {};
  window.focusApp = {
    invoke: function (n, a) {
      return window.__invoke(n, a === undefined ? null : a).then(function (r) {
        // (bytes come back from Electron as a Uint8Array; through here they come as base64)
        if (r && r.audio64) { const s = atob(r.audio64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); r.audio = u; delete r.audio64; }
        return r;
      });
    },
    on: function (n, cb) { (handlers[n] = handlers[n] || []).push(cb); }
  };
  window.__emit = function (n, d) { (handlers[n] || []).forEach(function (cb) { cb(d); }); };
};

async function shot(page, name) {
  await page.waitForTimeout(1600);
  await page.screenshot({ path: path.join(OUT, name + '.png') });
  console.log('  ' + name);
}

(async function () {
  const browser = await chromium.launch();
  const errors = [];
  let lastCtx = null;
  const leftSideW = async (pg) => { await pg.evaluate(async () => { const s = await window.__invoke('state:get'); s.settings = Object.assign({}, s.settings, { deskSide: 'left' }); window.__emit('state', s); }); await pg.waitForTimeout(300); };
  async function open(file, size, T) {
    // one page at a time: the desktop pages animate space, and old ones would keep drawing in the background
    if (lastCtx) await lastCtx.close().catch(function () { });
    const ctx = lastCtx = await browser.newContext({ viewport: size, deviceScaleFactor: size.width <= 300 ? 2 : 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(file + ': ' + (e.stack || e.message).split('\n').slice(0, 3).join(' | ')));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(file + ' console: ' + m.text()); });
    await page.exposeFunction('__invoke', backend(T));
    await page.clock.setFixedTime(T);
    await page.addInitScript(STUB);
    // the PC's volume meter for the music visualizer: a beat with some swing
    await page.addInitScript(function () {
      let i = 0;
      setInterval(function () {
        if (!window.__emit) return;
        i++;
        const v = 420 + 380 * Math.abs(Math.sin(i / 3.1)) * (0.6 + 0.4 * Math.sin(i / 11));
        window.__emit('music:level', [Math.round(v), Math.round(v * 0.93)]);
      }, 33);
    });
    const q = file.indexOf('?');
    await page.goto('file://' + path.join(UI, q < 0 ? file : file.slice(0, q)) + (q < 0 ? '' : file.slice(q)));
    return page;
  }

  // Main window, in Ledger deep work
  if (process.env.WALLDIR) {
    // The photo wall: clear of the schedule, a print lifts under the pointer, and a click brings it up close
    let w = await open('desktop.html', { width: 1920, height: 1080 }, new Date(2026, 11, 15, 21, 11).getTime());
    await w.waitForTimeout(1500); await shot(w, '40-wall-1080p');
    const boxes = await w.evaluate(() => { const c = document.querySelector('.col').getBoundingClientRect(); return { col: c.left, prints: [...document.querySelectorAll('.print')].map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom]) }; });
    if (boxes.prints.length !== 10) throw new Error('expected 10 prints, got ' + boxes.prints.length);
    boxes.prints.forEach((r) => { if (r[2] > boxes.col - 8 || r[0] < 0 || r[1] < 0 || r[3] > 1080 - 40) throw new Error('a print is off the wall or under the schedule: ' + r + ' col ' + boxes.col); });
    // brushing past a pinned print swings it about its pin (the pin stays put); a taped one lifts its bottom edge
    const kinds = await w.evaluate(() => [...document.querySelectorAll('.print')].map((e) => e.classList.contains('pinned') ? 'pin' : 'tape'));
    const pi = kinds.indexOf('pin'), ti = kinds.indexOf('tape');
    const pb = boxes.prints[pi], tb = boxes.prints[ti];
    const pinAt = () => w.evaluate((i) => { const r = document.querySelectorAll('.print')[i].querySelector('.pin').getBoundingClientRect(); return [r.x, r.y]; }, pi);
    const turn = () => w.evaluate((i) => getComputedStyle(document.querySelectorAll('.print')[i].querySelector('.paper')).transform, pi);
    const pin0 = await pinAt();
    const midY = (pb[1] + pb[3]) / 2 + 60;
    await w.mouse.move(pb[0] - 40, midY); await w.mouse.move(pb[0] + 30, midY, { steps: 2 });
    const trace = [];
    let shotTaken = false, pin1 = pin0;
    for (let k = 0; k < 14; k++) {
      await w.waitForTimeout(50);
      const t = await turn(), mm = /matrix\(([^)]+)\)/.exec(t);
      const v = mm ? Math.atan2(+mm[1].split(',')[1], +mm[1].split(',')[0]) * 180 / Math.PI : 0;
      trace.push(v);
      if (!shotTaken && v < -2.5) {
        shotTaken = true; pin1 = await pinAt();
        await w.screenshot({ path: path.join(OUT, '41a-wall-pin-swing.png'), clip: { x: pb[0] - 60, y: pb[1] - 40, width: pb[2] - pb[0] + 120, height: pb[3] - pb[1] + 80 } });
      }
    }
    console.log('swing (degrees, every 50 ms): ' + trace.map((v) => v.toFixed(1)).join(' '));
    const deg = Math.min(...trace.slice(0, 8));
    if (!(deg < -2)) throw new Error('brushed to the right, the bottom should swing right (a negative turn) first: ' + deg.toFixed(2));
    if (!(Math.max(...trace) > 0.3)) throw new Error('it should swing back the other way');
    if (Math.hypot(pin1[0] - pin0[0], pin1[1] - pin0[1]) > 0.5) throw new Error('the pin moved: ' + pin0 + ' -> ' + pin1);
    await w.waitForTimeout(3000);
    if ((await turn()) !== 'none' && !/matrix\(1, 0, 0, 1, 0, 0\)/.test(await turn())) throw new Error('it didn\'t settle: ' + await turn());
    console.log('pinned print swung ' + deg.toFixed(1) + ' degrees about its pin and settled');
    await w.mouse.move((tb[0] + tb[2]) / 2, (tb[1] + tb[3]) / 2); await w.waitForTimeout(800);
    await w.screenshot({ path: path.join(OUT, '41b-wall-tape-lift.png'), clip: { x: tb[0] - 60, y: tb[1] - 40, width: tb[2] - tb[0] + 120, height: tb[3] - tb[1] + 80 } });
    // it bends as one sheet: drawn on its canvas, fully lifted while pointed at, flat again after
    const lift = await w.evaluate((i) => { const pr = document.querySelectorAll('.print')[i]; return { t: pr._curl && pr._curl.t, canvas: !!pr.querySelector('canvas.curl') }; }, ti);
    if (!lift.canvas || !(lift.t > 0.95)) throw new Error('the taped print didn\'t bend: ' + JSON.stringify(lift));
    await shot(w, '41-wall-hover');
    const c = boxes.prints[3];
    await w.mouse.click((c[0] + c[2]) / 2, (c[1] + c[3]) / 2); await w.waitForTimeout(900); await shot(w, '42-wall-up-close');
    // never a blank moment: mid-step both photos are there, and putting it back the photo is always visible somewhere
    const seen = async () => w.evaluate(() => {
      const imgs = [...document.querySelectorAll('.vframe .vimg')].map((e) => +getComputedStyle(e).opacity); window.__cls = [...document.querySelectorAll('.vframe .vimg')].map((e) => e.className + ':' + e.complete + ':' + e.naturalWidth);
      const fr = +getComputedStyle(document.querySelector('.vframe')).opacity;
      const away = [...document.querySelectorAll('.print.away')].length;
      return { frame: fr, imgs: imgs, top: Math.max(0, ...imgs), away: away, cls: window.__cls };
    });
    await w.click('.vbtn.next');
    for (const ms of [40, 120, 200, 320]) { await w.waitForTimeout(ms === 40 ? 40 : 80); const v = await seen(); if (!(v.frame > 0.99 && v.top > 0)) throw new Error('blank while stepping at ' + ms + 'ms: ' + JSON.stringify(v)); }
    await w.screenshot({ path: path.join(OUT, '43a-wall-mid-step.png') });
    await w.waitForTimeout(900); await shot(w, '43-wall-next');
    await w.mouse.click(200, 200);
    for (let k = 0; k < 14; k++) {
      await w.waitForTimeout(50);
      const v = await seen();
      // either the flying photo is showing, or the print is back on the wall (or both)
      if (!(v.frame > 0.5 || v.away === 0)) throw new Error('the photo vanished on the way back at ' + (k * 50) + 'ms: ' + JSON.stringify(v));
      if (k === 4) await w.screenshot({ path: path.join(OUT, '44a-wall-flying-back.png') });
    }
    await w.waitForTimeout(600); await shot(w, '44-wall-back');
    if ((await seen()).away !== 0) throw new Error('a print stayed hidden after going back');
    w = await open('desktop.html', { width: 1920, height: 1080 }, MON(6, 55)); await shot(w, '45-wall-god');
    w = await open('desktop.html', { width: 1366, height: 768 }, MON(13, 20)); await leftSideW(w); await shot(w, '46-wall-laptop-left');
    w = await open('desktop.html', { width: 2560, height: 1440 }, MON(19, 50)); await shot(w, '47-wall-1440p');
    w = await open('desktop.html?still=1&bare=1', { width: 1920, height: 1080 }, MON(10, 20)); await shot(w, '48-wall-bare');
    if (errors.length) { console.log(errors.join('\n')); process.exit(1); }
    await browser.close();
    return;
  }
  let p = await open('index.html', { width: 1100, height: 720 }, MON(10, 20));
  await shot(p, '01-home-work');
  await p.click('[data-go=today]'); await p.waitForTimeout(400); await shot(p, '02-today');
  // click the block you're in: the editor opens
  await p.click('.wk-col.today .wk-b:not(.tail) >> nth=2'); await shot(p, '02b-today-edit');
  await p.fill('#bsNote', 'The hardest Ledger task first. Phone in the other room.'); await p.click('#bsSave'); await p.waitForTimeout(300);
  // drag the bottom edge of Tuesday's lunch down half an hour, mid-drag
  {
    const h = await p.locator('.wk-col[data-day=tue] .wk-b', { hasText: 'Lunch' }).first().locator('.wk-h.bot');
    const bx = await h.boundingBox();
    await p.mouse.move(bx.x + bx.width / 2, bx.y + 3); await p.mouse.down();
    await p.mouse.move(bx.x + bx.width / 2, bx.y + 20, { steps: 4 }); await p.mouse.move(bx.x + bx.width / 2, bx.y + 38, { steps: 4 });
    await shot(p, '02c-week-drag');
    await p.mouse.up(); await p.waitForTimeout(300); await shot(p, '02c2-week-after-drag');
  }
  await p.click('#addBlock'); await p.fill('#bsTitle', 'Late bake'); await p.fill('#bsStart', '23:30'); await p.fill('#bsEnd', '00:30'); await shot(p, '02d-today-new-past-midnight');
  await p.click('#bsCancel');
  await p.hover('.wk-dh >> nth=1'); await p.click('.wk-dh >> nth=1 >> .wk-more'); await p.click('#dmWeekdays'); await shot(p, '02e-today-copy-menu');
  await p.click('#dmCopy'); await p.waitForTimeout(300);
  await p.click('[data-go=presets]'); await shot(p, '03-presets');
  await p.click('[data-go=bible]'); await shot(p, '04-bible');
  // reading aloud: Listen reads verse by verse (each lit as it's read), the chapter named first; Pause, then Stop
  await p.click('#bibleListen');
  await p.waitForTimeout(1500);
  const now1 = await p.evaluate(() => { const n = document.querySelector('#reading p.now'); return n ? Number(n.id.slice(1)) : 0; });
  if (!(now1 >= 2)) throw new Error('reading aloud didn\'t move on from verse 1: ' + now1 + ' ' + JSON.stringify(spokenLines));
  if (!/^Genesis, chapter 1\. In the beginning God created/.test(spokenLines[0])) throw new Error('first line read: ' + spokenLines[0]);
  if ((await p.textContent('#listenText')) !== 'Pause') throw new Error('the button should say Pause while reading');
  await shot(p, '04a-bible-reading');
  await p.click('#bibleListen');
  const held = await p.evaluate(() => document.querySelector('#reading p.now').id);
  await p.waitForTimeout(1200);
  if ((await p.evaluate(() => document.querySelector('#reading p.now').id)) !== held || (await p.textContent('#listenText')) !== 'Resume') throw new Error('pausing didn\'t hold it');
  await p.click('#bibleStop');
  if (await p.$('#reading p.now')) throw new Error('stop should take the light off');
  console.log('read aloud: ' + spokenLines.length + ' verses asked for, reached verse ' + now1);
  await p.fill('#bibleSearch', 'prayed'); await p.press('#bibleSearch', 'Enter'); await shot(p, '05-bible-search');
  await p.click('.res >> nth=2'); await shot(p, '06-bible-verse');
  await p.click('[data-go=journal]'); await shot(p, '07-journal-locked');
  await p.click('#jUnlock'); await shot(p, '08-journal-open');
  await p.click('[data-go=settings]'); await shot(p, '09-settings');
  await p.waitForTimeout(800); await (await p.$('#bibleVoice')).evaluate((e) => e.closest('.card').scrollIntoView({ block: 'center' })); await p.waitForTimeout(500);
  await (await p.$('#bibleVoice')).evaluate((e) => e.closest('.card').id = 'voiceCard'); await (await p.$('#voiceCard')).screenshot({ path: path.join(OUT, '09b-settings-voice.png') });
  if ((await p.$$eval('#bibleVoice option', (o) => o.length)) !== 3) throw new Error('the voice list should have VoiceStudio\'s default and its 2 voices');
  await p.evaluate(() => window.__emit('nav', { view: 'pause' })); await p.fill('#pauseReason', 'need to finish the supplier order'); await shot(p, '10-pause');
  await p.click('#pauseCancel');

  // Late Monday night: the next blocks run past midnight
  p = await open('index.html', { width: 1100, height: 720 }, MON(22, 0));
  await shot(p, '11-home-night');
  p = await open('index.html', { width: 920, height: 640 }, MON(13, 20));
  await shot(p, '11b-home-small-window');
  await p.click('[data-go=today]'); await shot(p, '11c-today-small-window');

  // In the morning devotion
  p = await open('index.html', { width: 1100, height: 720 }, MON(6, 55));
  await shot(p, '12-home-god');
  await p.click('#homeActions .goldbtn'); await shot(p, '13-god');
  await p.click('#putDown'); await shot(p, '14-rest');
  await p.click('#restWake'); await p.waitForTimeout(400);
  await p.click('.godchips [data-go=bible]'); await shot(p, '15-bible-from-god');

  // Full-screen Time with God on a 1080p screen
  p = await open('index.html', { width: 1920, height: 1080 }, MON(6, 55));
  await p.evaluate(() => window.__emit('nav', { view: 'god' })); await shot(p, '16-god-1080p');

  // Your day on the desktop
  const leftSide = async (pg) => { await pg.evaluate(async () => { const s = await window.__invoke('state:get'); s.settings = Object.assign({}, s.settings, { deskSide: 'left' }); window.__emit('state', s); }); };
  p = await open('desktop.html', { width: 1920, height: 1080 }, MON(10, 20)); await p.waitForTimeout(1200); await shot(p, '23-desktop-work-1080p');
  p = await open('desktop.html', { width: 1920, height: 1080 }, MON(6, 55)); await shot(p, '24-desktop-god-1080p');
  p = await open('desktop.html?framing=1', { width: 1920, height: 1080 }, MON(10, 20)); await p.waitForTimeout(800); await shot(p, '23b-desktop-fit-photo');
  if (process.env.WALL) {
    // drag the photo left and zoom in: it moves, stays covering the screen, and Done sends where it ended up
    const pos = () => p.evaluate(() => [getComputedStyle(document.getElementById('wall')).backgroundPosition, getComputedStyle(document.getElementById('wall')).backgroundSize]);
    await p.evaluate(() => { const a = window.focusApp, o = a.invoke; a.invoke = function (n, x) { if (n === 'frame:save') window.__saved = x; return o.call(a, n, x); }; });
    const before = await pos();
    await p.mouse.move(600, 600); await p.mouse.wheel(0, -400); await p.waitForTimeout(100);
    const zoomed = await pos();
    await p.mouse.move(700, 500); await p.mouse.down(); await p.mouse.move(300, 500, { steps: 6 }); await p.mouse.up();
    const dragged = await pos();
    await p.mouse.move(700, 500); await p.mouse.down(); await p.mouse.move(-4000, 500, { steps: 6 }); await p.mouse.up();
    const far = await pos();
    await p.click('#frameDone');
    const saved = await p.evaluate(() => window.__saved);
    const px = (s) => s.split(' ').map(parseFloat);
    if (before[1] === zoomed[1]) throw new Error('scrolling didn\'t zoom: ' + before + ' / ' + zoomed);
    if (dragged[0] === zoomed[0]) throw new Error('dragging didn\'t move the photo');
    const [fx, fy] = px(far[0]), [fw] = px(far[1]);
    if (fx + fw < 1920 - 1) throw new Error('dragged too far, the photo left a gap: ' + far);
    if (!saved || !(saved.z > 1) || !(saved.cx > 0.5)) throw new Error('Done didn\'t send the frame: ' + JSON.stringify(saved));
    console.log('fit photo: zoom ' + saved.z.toFixed(2) + ', centre ' + saved.cx.toFixed(3) + ',' + saved.cy.toFixed(3) + ' (no gaps)');
  }
  p = await open('desktop.html', { width: 1920, height: 1080 }, MON(22, 40)); await shot(p, '25-desktop-night-1080p');
  p = await open('desktop.html', { width: 2560, height: 1440 }, MON(19, 50)); await shot(p, '26-desktop-1440p');
  p = await open('desktop.html', { width: 1366, height: 768 }, MON(13, 20)); await leftSide(p); await shot(p, '27-desktop-laptop-left');
  p = await open('desktop.html', { width: 1280, height: 1024 }, MON(14, 5)); await shot(p, '28b-desktop-5x4');
  p = await open('desktop.html?still=1', { width: 1920, height: 1080 }, MON(10, 20)); await shot(p, '28-desktop-still-picture');
  p = await open('desktop.html', { width: 1920, height: 1200 }, new Date(2026, 10, 7, 12, 50).getTime()); await shot(p, '29-desktop-saturday-1920x1200');

  // The second screen's day map
  p = await open('daymap.html', { width: 1920, height: 1080 }, MON(10, 20)); await shot(p, '30-daymap-morning');
  p = await open('daymap.html', { width: 1920, height: 1080 }, MON(21, 50)); await shot(p, '31-daymap-evening-god');
  p = await open('daymap.html', { width: 1920, height: 1080 }, new Date(2026, 10, 1, 15, 0).getTime()); await shot(p, '32-daymap-sunday');

  // Widget
  p = await open('widget.html', { width: 300, height: 110 }, MON(10, 20));
  await p.addStyleTag({ content: 'html{background:#3a4660 !important}' }); await shot(p, '17-widget');
  p = await open('widget.html', { width: 300, height: 110 }, MON(6, 55));
  await p.addStyleTag({ content: 'html{background:#d9dde6 !important}' }); await shot(p, '18-widget-god-light-desktop');

  // Not now overlay
  p = await open('notnow.html', { width: 1366, height: 768 }, MON(10, 20));
  await p.addStyleTag({ content: 'html{background:linear-gradient(135deg,#2b5876,#4e4376) !important}' });
  await p.evaluate(() => window.__emit('notnow:show', { kind: 'reason', exe: 'chrome', hwnd: 1, label: 'Chrome', presetId: 'work', presetName: 'Work', blockTitle: 'Ledger: deep work', blockNote: 'The hardest Ledger task, the one you wrote down yesterday. Phone in the other room.', blockEnd: '11:00 AM', nextFree: '8:40 PM', ytLimit: 15 }));
  await p.fill('#reason', 'look up the supplier invoice portal'); await shot(p, '19-notnow-reason');
  await p.evaluate(() => window.__emit('notnow:show', { kind: 'entertainment', exe: 'steam', hwnd: 1, label: 'Steam', presetId: 'god', presetName: 'Time with God', blockTitle: 'Morning devotion', blockNote: '', blockEnd: '7:15 AM', nextFree: '8:40 PM', ytLimit: 15 }));
  await shot(p, '20-notnow-entertainment');

  // Extension "Not now" page (chrome.* stubbed)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const ep = await ctx.newPage();
  ep.on('pageerror', (e) => errors.push('extension: ' + e.message));
  await ep.addInitScript(function () {
    window.chrome = { runtime: { sendMessage: function (m, cb) { if (cb) setTimeout(function () { cb({ policy: { preset: 'work', presetName: 'Work', block: { title: 'Work', endLabel: '7:00 PM' }, nextFreeLabel: '8:00 PM', yt: { limitMin: 15, usedSec: 900 } } }); }, 50); } }, tabs: { getCurrent: function (cb) { cb(null); }, remove: function () { } } };
  });
  await ep.goto('file://' + path.join(__dirname, '..', 'extension', 'notnow.html') + '?k=youtube&h=youtube.com');
  await shot(ep, '21-extension-notnow');
  const pp = await ctx.newPage();
  await pp.setViewportSize({ width: 312, height: 230 });
  await pp.addInitScript(function () {
    window.chrome = { runtime: { sendMessage: function (m, cb) { if (cb) setTimeout(function () { cb({ policy: { preset: 'work', presetName: 'Work', paused: false, block: { title: 'Work', endLabel: '7:00 PM' }, yt: { limitMin: 15, usedSec: 420 } } }); }, 50); } }, tabs: { query: function () { } } };
  });
  pp.on('pageerror', (e) => errors.push('popup: ' + e.message));
  await pp.goto('file://' + path.join(__dirname, '..', 'extension', 'popup.html'));
  await shot(pp, '22-extension-popup');

  await browser.close();
  if (errors.length) { console.log('\nPage errors:\n' + errors.join('\n')); process.exit(1); }
  console.log('\nno page errors');
})().catch((e) => { console.error(e); process.exit(1); });
