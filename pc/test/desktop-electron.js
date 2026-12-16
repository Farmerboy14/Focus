'use strict';
// Runs lib/desktop.js inside real Electron with a stand-in for the Windows calls (watcher.request),
// pretending to be on Windows. Checks the live window, re-attaching, the picture fallback and putting
// the old wallpaper back. Run: xvfb-run -a node_modules/.bin/electron --no-sandbox --disable-gpu test/desktop-electron.js
const fs = require('fs');
const os = require('os');
const path = require('path');
Object.defineProperty(process, 'platform', { value: 'win32' });
const electron = require('electron');
const { app, BrowserWindow, ipcMain } = electron;
const S = require('../app/lib/schedule');
const { defaults } = require('../app/lib/store');
const { makeDesktop } = require('../app/lib/desktop');

const APP = path.join(__dirname, '..', 'app');
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-desk-'));
const origFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'focus-pics-')), 'my-photo.jpg');
fs.writeFileSync(origFile, 'not really a jpeg');
const calls = [];
let deskReply = { mode: 'classic', why: '' };
let okReply = { ok: true };
let wall = { path: origFile, style: '2', tile: '0' };
const fails = [];
// Focus's own wallpaper file, as main.js keeps it
const wallStore = { file: null, adopted: [] };
function ok(c, m) { if (c) console.log('  ok   ' + m); else { console.log('  FAIL ' + m); fails.push(m); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const watcher = {
  ready: () => Promise.resolve(true),
  request: async function (verb, args) {
    calls.push([verb].concat(args || []));
    if (verb === 'wallget') return Object.assign({}, wall);
    if (verb === 'wallset') {
      const p = args[0] ? Buffer.from(args[0], 'base64').toString('utf8') : '';
      wall = { path: p, style: args[1] || wall.style, tile: args[2] || wall.tile };
      return { ok: true };
    }
    if (verb === 'desk') return deskReply;
    if (verb === 'deskok') return okReply;
    return null;
  }
};

app.whenReady().then(async function () {
  const model = defaults();
  model.settings.desktop = true;
  const states = [];
  ipcMain.handle('state:get', function () { const t = Date.now(); return { now: t, sched: model.sched, cur: S.current(model.sched, t), settings: model.settings }; });
  ipcMain.handle('bible:text', function () { return fs.readFileSync(path.join(APP, 'res', 'kjv.txt'), 'utf8'); });
  const actions = [];
  ipcMain.handle('desk:action', function (e, a) { actions.push(a); return true; });
  ipcMain.handle('theme:photo', function () { return wallStore.file ? 'data:image/jpeg;base64,' + fs.readFileSync(wallStore.file).toString('base64') : ''; });
  // the photo wall: a few pictures that ship with Focus stand in for photos
  const wallPics = ['desk_dawn.jpg', 'desk_night.jpg', 'earth_clouds.jpg', 'milkyway.jpg'].filter((f) => fs.existsSync(path.join(APP, 'res', 'img', f)));
  let wallOn = { on: false, n: 0, sig: '' };
  ipcMain.handle('wall:list', function () { return { photos: wallPics.map((f) => ({ id: f, v: 1 })) }; });
  ipcMain.handle('wall:photo', function (e, a) { return 'data:image/jpeg;base64,' + fs.readFileSync(path.join(APP, 'res', 'img', a.id)).toString('base64'); });
  let d;
  const broadcast = function () { states.push(d ? d.status().mode : '?'); };
  d = makeDesktop({
    electron: electron, watcher: watcher, log: function (m) { console.log('       log: ' + m); },
    baseWeb: function () { return { preload: path.join(APP, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }; },
    uiFile: function (n) { return path.join(APP, 'ui', n); }, resFile: function () { return path.join(APP, 'res', ...arguments); },
    userDir: userDir, model: model, save: function () { }, schedKey: function () { return 'k' + Math.floor(Date.now() / 1000); }, broadcast: broadcast,
    wallFile: function () { return wallStore.file; },
    wallInfo: function () { return wallOn; },
    adoptWall: function (src) {
      wallStore.adopted.push(src);
      wallStore.file = path.join(userDir, 'theme-photo.jpg');
      fs.copyFileSync(src, wallStore.file);
      model.settings.themePhotoAt = Date.now();
      return true;
    }
  });

  try {
    d.apply();
    for (let i = 0; i < 40 && d.status().mode !== 'live'; i++) await sleep(250);
    ok(d.status().mode === 'live', 'live layer attached (' + d.status().mode + ')');
    ok(model.settings.origWall && model.settings.origWall.path === origFile && fs.existsSync(model.settings.origWall.file), 'the old wallpaper was saved and copied');
    ok(path.basename(wall.path) === 'desktop-sky.jpg' && fs.existsSync(wall.path), 'a picture was set underneath');
    const desk = calls.filter((c) => c[0] === 'desk')[0];
    ok(desk && /^\d+$/.test(desk[1]) && Number(desk[4]) > 0 && Number(desk[5]) > 0, 'asked to attach window ' + (desk && desk[1]) + ' at ' + (desk && desk.slice(2).join(',')));
    const w = d.windows()[0];
    ok(w && w.isVisible() && !w.isFocusable(), 'the window is shown and never takes focus');
    await sleep(1500);
    const text = w ? await w.webContents.executeJavaScript('document.getElementById("title").textContent + "|" + document.getElementById("clock").textContent + "|" + document.getElementById("verse").textContent.slice(0, 20)') : '';
    ok(/\|\d{1,2}:\d\d/.test(text) && text.indexOf('“') >= 0, 'the page shows the block, the clock and the verse: ' + text);
    const img = w ? await w.webContents.capturePage() : null;
    if (img) fs.writeFileSync(path.join(userDir, 'live.png'), img.toPNG());

    // The mouse over the bare desktop reaches the page: click "My week"
    const btn = await w.webContents.executeJavaScript('(function(){var r=document.querySelector("[data-act=today]").getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()');
    d.input('m ' + (btn[0] - 3) + ' ' + btn[1]); await sleep(100);
    d.input('m ' + btn[0] + ' ' + btn[1]);
    let hover = false;
    for (let i = 0; i < 12 && !hover; i++) {
      await sleep(250);
      d.input('m ' + btn[0] + ' ' + btn[1]);
      hover = await w.webContents.executeJavaScript('document.querySelector("[data-act=today]").matches(":hover")');
    }
    ok(hover, 'moving over a button from the desktop hovers it');
    d.input('d ' + btn[0] + ' ' + btn[1]); await sleep(60); d.input('u ' + btn[0] + ' ' + btn[1]);
    await sleep(300);
    ok(actions.length === 1 && actions[0].what === 'today', 'clicking it through the desktop opens the week: ' + JSON.stringify(actions));
    // You set a new wallpaper in Windows' own settings: Focus takes it, puts it under the live layer, and keeps it to put back later
    const newPic = path.join(path.dirname(origFile), 'lake.jpg');
    fs.copyFileSync(path.join(APP, 'res', 'img', 'desk_dawn.jpg'), newPic);
    wall = { path: newPic, style: '10', tile: '0' };
    await d.checkWall();
    ok(wallStore.adopted[0] === newPic, 'a wallpaper set in Windows becomes Focus\'s wallpaper (' + wallStore.adopted.join(',') + ')');
    ok(path.basename(wall.path) === 'desktop-sky.jpg' && fs.readFileSync(wall.path).equals(fs.readFileSync(newPic)), 'and goes under the live layer');
    ok(model.settings.origWall && model.settings.origWall.path === newPic, 'and is the one put back when Focus is turned off');
    await d.checkWall();
    ok(wallStore.adopted.length === 1, 'Focus\'s own picture underneath isn\'t taken again');
    // the page shows it, with an accent colour from it
    for (let i = 0; i < 20; i++) {
      await sleep(250);
      const bg = await w.webContents.executeJavaScript('document.getElementById("wall").style.backgroundImage.length');
      if (bg > 100) break;
    }
    w.webContents.send('state', { now: Date.now(), sched: model.sched, cur: S.current(model.sched, Date.now()), settings: model.settings });
    let acc = '';
    for (let i = 0; i < 20 && !acc; i++) { await sleep(250); acc = await w.webContents.executeJavaScript('document.body.style.getPropertyValue("--ice-rgb")'); }
    const bgLen = await w.webContents.executeJavaScript('document.getElementById("wall").style.backgroundImage.length');
    ok(bgLen > 100 && /\d+, \d+, \d+/.test(acc), 'the desktop shows the wallpaper with an accent from it (' + acc + ')');

    // A window filling the screen pauses the animation; the desktop coming back resumes it
    d.foreground({ exe: 'chrome', title: 'YouTube', min: false, rect: [-8, -8, 1288, 1032] });
    await sleep(150);
    ok(await w.webContents.executeJavaScript('document.body.classList.contains("paused")'), 'a full-screen window pauses the page');
    d.foreground({ exe: 'explorer', title: '', min: false, rect: [0, 0, 1280, 1024] });
    await sleep(150);
    ok(!(await w.webContents.executeJavaScript('document.body.classList.contains("paused")')), 'clicking back to the desktop resumes it');

    // The photo wall: prints pinned up left of the schedule; a click through the desktop brings one up close;
    // Windows' own wallpaper underneath becomes the wall too
    wallOn = { on: true, n: wallPics.length, sig: 'w1' };
    w.webContents.send('state', { now: Date.now(), sched: model.sched, cur: S.current(model.sched, Date.now()), settings: model.settings, wall: wallOn });
    let prints = 0;
    for (let i = 0; i < 30 && prints < wallPics.length; i++) { await sleep(250); prints = await w.webContents.executeJavaScript('document.querySelectorAll(".print").length'); }
    ok(prints === wallPics.length, 'the wall shows ' + prints + ' prints');
    const geo = await w.webContents.executeJavaScript('(function(){var c=document.querySelector(".col").getBoundingClientRect().left;var r=[].map.call(document.querySelectorAll(".print"),function(e){return e.getBoundingClientRect().right});return [c, Math.max.apply(null,r)]})()');
    ok(geo[1] < geo[0], 'all of them left of the schedule (' + Math.round(geo[1]) + ' < ' + Math.round(geo[0]) + ')');
    const pc = await w.webContents.executeJavaScript('(function(){var r=document.querySelector(".print").getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()');
    d.input('m ' + pc[0] + ' ' + pc[1]); await sleep(150);
    d.input('d ' + pc[0] + ' ' + pc[1]); await sleep(60); d.input('u ' + pc[0] + ' ' + pc[1]);
    let upClose = false;
    for (let i = 0; i < 12 && !upClose; i++) { await sleep(150); upClose = await w.webContents.executeJavaScript('document.getElementById("viewer").classList.contains("open")'); }
    ok(upClose, 'clicking a print through the desktop brings it up close');
    await sleep(700);   // (Chromium drops the wheel while the photo is still flying up)
    d.input('w ' + pc[0] + ' ' + pc[1] + ' -120');
    // (with software drawing here the blur behind the photo keeps the page busy, so the wheel can come a bit late)
    let vc = '';
    for (let i = 0; i < 30 && vc !== '2 of ' + wallPics.length; i++) { await sleep(150); vc = await w.webContents.executeJavaScript('document.querySelector(".vcount").textContent'); }
    ok(vc === '2 of ' + wallPics.length, 'the scroll wheel goes to the next one (' + vc + ')');
    d.input('d 30 30'); await sleep(60); d.input('u 30 30'); await sleep(700);
    ok(!(await w.webContents.executeJavaScript('document.getElementById("viewer").classList.contains("open")')), 'a click puts it back on the wall');
    d.wallChanged();
    for (let i = 0; i < 60 && path.basename(wall.path) !== 'desktop-wall.png'; i++) await sleep(250);
    ok(path.basename(wall.path) === 'desktop-wall.png' && fs.statSync(wall.path).size > 10000, 'the wall (without the schedule) goes under the live layer');
    ok(model.settings.baseAt === 'wall:w1:right', 'and isn\'t redrawn until the photos change (' + model.settings.baseAt + ')');
    wallOn = { on: false, n: 0, sig: '' };
    w.webContents.send('state', { now: Date.now(), sched: model.sched, cur: S.current(model.sched, Date.now()), settings: model.settings, wall: wallOn });
    await sleep(500);
    ok((await w.webContents.executeJavaScript('document.querySelectorAll(".print").length')) === 0, 'turning the wall off takes the prints down');
    if (img) fs.writeFileSync(path.join(userDir, 'live.png'), (await w.webContents.capturePage()).toPNG());

    // Applying again while live doesn't redo anything
    // (the routine checks every 15 s, of the wallpaper and the window, may land in here: they change nothing)
    const changes = () => calls.filter((c) => ['wallget', 'deskok', 'deskfit'].indexOf(c[0]) < 0).length;
    const before = changes();
    d.apply();
    await sleep(300);
    ok(changes() === before, 'applying again while live changes nothing' + (changes() === before ? '' : ': ' + JSON.stringify(calls.filter((c) => ['wallget', 'deskok', 'deskfit'].indexOf(c[0]) < 0).slice(before).map((c) => c.slice(0, 2)))));

    // Explorer restart: the window disappears; it comes back
    w.destroy();
    for (let i = 0; i < 40 && !(d.windows().length && d.windows()[0] !== w && d.status().mode === 'live'); i++) await sleep(250);
    ok(d.windows().length === 1 && d.windows()[0] !== w, 're-attached after the window was taken away');

    // Turning it off puts the old wallpaper back
    model.settings.desktop = false;
    d.apply();
    for (let i = 0; i < 20 && d.status().mode !== 'off'; i++) await sleep(150);
    ok(d.windows().length === 0, 'turning it off removes the live window');
    ok(wall.path === model.settings.origWall || (fs.existsSync(wall.path) && path.basename(wall.path).indexOf('original-wallpaper') === 0 && wall.style === '10'), 'and puts your latest wallpaper back (' + path.basename(wall.path) + ', style ' + wall.style + ')');
    ok(model.settings.origWall === null, 'and forgets it');

    // Can't attach: never leaves a window over everything, retries, then uses the picture
    wall = { path: origFile, style: '2', tile: '0' };
    deskReply = { mode: 'none', why: 'no Progman' };
    model.settings.desktop = true;
    model.settings.deskStyle = 'picture'; // skip the retry wait; the failure path is checked just below
    d.apply();
    for (let i = 0; i < 80 && !/desktop-day-/.test(path.basename(wall.path)); i++) await sleep(250);
    ok(d.status().mode === 'picture' && /desktop-day-[ab]\.png$/.test(wall.path), 'picture mode set a drawn picture as the wallpaper (' + path.basename(wall.path) + ')');
    const png = fs.existsSync(wall.path) ? fs.readFileSync(wall.path) : Buffer.alloc(0);
    const pw = png.length > 24 ? png.readUInt32BE(16) : 0, ph = png.length > 24 ? png.readUInt32BE(20) : 0;
    ok(pw >= 800 && ph >= 500, 'the picture is a real image (' + pw + 'x' + ph + ', ' + png.length + ' bytes)');
    if (png.length) fs.copyFileSync(wall.path, path.join(userDir, 'picture.png'));
    const first = wall.path;
    await sleep(2500); // schedKey changes every second here, so it redraws
    d.tick();
    for (let i = 0; i < 60 && wall.path === first; i++) await sleep(250);
    ok(wall.path !== first, 'a changed block redraws the picture into the other file');
    ok(BrowserWindow.getAllWindows().length === 0, 'no windows are left over after drawing');

    // Live again, with attaching failing: no window left behind
    model.settings.deskStyle = 'live';
    d.apply();
    await sleep(3000);
    ok(BrowserWindow.getAllWindows().length === 0, 'a failed attach leaves no window on screen');
    ok(d.status().mode === 'starting', 'and it keeps trying (' + d.status().mode + ': ' + d.status().why + ')');
    d.quit();
  } catch (e) {
    console.log(e && e.stack);
    fails.push(String(e));
  }
  console.log('\n' + (fails.length ? fails.length + ' FAILED' : 'all desktop checks passed') + '   (' + userDir + ')');
  app.exit(fails.length ? 1 : 0);
});
app.on('window-all-closed', function () { });
