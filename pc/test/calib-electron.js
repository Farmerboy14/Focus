'use strict';
// "Line up your screens" in a real window: real mouse and key events go through calib.html, and the phone's
// calibration comes out the other end. (One virtual screen here, so only the phone steps run; the monitor
// arithmetic is in calibrate.test.js.)
//   xvfb-run -a -s "-screen 0 1920x1080x24" electron --no-sandbox --disable-gpu test/calib-electron.js [shotsDir]
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const electron = require('electron');
const { app, BrowserWindow, screen } = electron;
const { makeCalibrate } = require('../app/lib/calibrate');

const APP = path.join(__dirname, '..', 'app');
const shots = process.argv[process.argv.length - 1].endsWith('.js') ? null : process.argv[process.argv.length - 1];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function ok(m) { console.log('  ok   ' + m); }

app.on('window-all-closed', () => {});   // Focus itself stays running with no windows open
app.whenReady().then(async () => {
  try {
    const calls = [], places = [];
    const settings = {};
    let done = null;
    const bridge = {
      live: () => true,
      zone: () => { const d = screen.getPrimaryDisplay(); return { display: d, side: 'right', phys: d.bounds }; },
      calibrating: (y) => calls.push('calibrating ' + y), place: (c) => places.push(c), park: () => calls.push('park'), refresh: () => calls.push('refresh')
    };
    const K = makeCalibrate({
      electron, bridge, settings: () => settings, save: () => calls.push('save'), log: () => {},
      baseWeb: () => ({ preload: path.join(APP, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }),
      uiFile: (f) => path.join(APP, 'ui', f), onDone: (m) => { done = m; }
    });
    const r = K.start();
    assert.ok(r.ok, JSON.stringify(r));
    await wait(1500);
    const wins = BrowserWindow.getAllWindows();
    assert.strictEqual(wins.length, 1, 'one layer, over the screen beside the phone');
    const w = wins[0];
    const wb = w.getBounds(), sb = screen.getPrimaryDisplay().bounds;
    assert.ok(['x', 'y', 'width', 'height'].every((k) => Math.abs(wb[k] - sb[k]) <= 1), 'covering the whole screen: ' + JSON.stringify(wb));
    ok('the layer covers the screen: ' + JSON.stringify(w.getBounds()));
    const wc = w.webContents;
    const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name), (await wc.capturePage()).toPNG()); } };
    const move = (y) => wc.sendInputEvent({ type: 'mouseMove', x: 120, y });
    const click = async (y) => { move(y); wc.sendInputEvent({ type: 'mouseDown', x: 120, y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: 120, y, button: 'left', clickCount: 1 }); await wait(250); };
    const key = async (k, mods) => { wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: mods || [] }); wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: mods || [] }); await wait(120); };
    const lineTop = () => wc.executeJavaScript('document.getElementById("line").style.top');
    const title = () => wc.executeJavaScript('document.getElementById("title").textContent');

    assert.strictEqual(await title(), 'Where your phone starts');
    move(310); await wait(200);
    assert.strictEqual(await lineTop(), '310px', 'the line follows the mouse');
    await key('Down');
    assert.strictEqual(await lineTop(), '311px', 'and the arrow keys nudge it');
    await shot('calib-top.png');
    await click(300);
    ok('marked the top of the phone');
    assert.strictEqual(await title(), 'Where your phone ends');
    await click(320);
    assert.match(await wc.executeJavaScript('document.getElementById("err").textContent'), /above \(or too close to\)/, 'a bottom right under the top is refused');
    await click(900);
    ok('marked the bottom; a bottom above the top was refused');

    assert.strictEqual(await title(), 'Line up your phone\'s pointer');
    assert.strictEqual(await lineTop(), '450px', 'a quarter of the way down the phone');
    assert.strictEqual(places[places.length - 1], 225, 'the phone\'s pointer put at a first guess');
    await key('Down'); await key('Down');
    assert.strictEqual(places[places.length - 1], 233, '↓ moves it down');
    await shot('calib-pointer.png');
    await key('Enter');
    assert.strictEqual(await title(), 'Once more, lower down');
    assert.strictEqual(await lineTop(), '750px');
    assert.strictEqual(places[places.length - 1], 699, 'the second guess follows from the first');
    move(600); await wait(60); move(610); await wait(120);
    assert.strictEqual(places[places.length - 1], 729, 'the phone\'s pointer follows the mouse down (3 per pixel at first)');
    assert.strictEqual(await lineTop(), '750px', 'while the line on the PC stays put');
    await key('Up', ['shift']);
    assert.strictEqual(places[places.length - 1], 728, 'shift moves it finer');
    await key('Enter');
    await wait(300);

    assert.strictEqual(done, 'Lined up.');
    const c = settings.phoneCal;
    assert.deepStrictEqual([c.side, c.top, c.bottom, c.disp.width], ['right', 300, 900, screen.getPrimaryDisplay().bounds.width]);
    assert.strictEqual(c.a, 1.65); assert.strictEqual(c.b, -509.5);
    ok('saved: ' + JSON.stringify(c));
    assert.ok(calls.indexOf('calibrating true') === 0 && calls.indexOf('calibrating false') > 0 && calls.indexOf('park') > 0, calls.join(','));
    assert.strictEqual(BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed()).length, 0, 'the layer is gone');
    ok('the mouse crossing was paused meanwhile, and the phone\'s pointer tucked away after');

    // Esc stops part way
    K.start(); await wait(1500);
    const w2 = BrowserWindow.getAllWindows()[0];
    w2.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await wait(300);
    assert.strictEqual(done, 'Stopped.');
    assert.strictEqual(settings.phoneCal, c, 'the earlier calibration is kept');
    ok('Esc stops, keeping what was there');

    // a phone that reaches past the bottom of the screen
    K.start(); await wait(1500);
    const w3 = BrowserWindow.getAllWindows()[0].webContents;
    const click3 = async (y) => { w3.sendInputEvent({ type: 'mouseMove', x: 120, y }); w3.sendInputEvent({ type: 'mouseDown', x: 120, y, button: 'left', clickCount: 1 }); w3.sendInputEvent({ type: 'mouseUp', x: 120, y, button: 'left', clickCount: 1 }); await wait(250); };
    await click3(300);
    const cardAt = () => w3.executeJavaScript('JSON.stringify(document.getElementById("card").getBoundingClientRect())');
    const before = await cardAt();
    w3.sendInputEvent({ type: 'mouseMove', x: 120, y: 60 }); await wait(150);
    w3.sendInputEvent({ type: 'mouseMove', x: 120, y: 1000 }); await wait(150);
    assert.strictEqual(await cardAt(), before, 'the card stays put while the line follows the mouse');
    assert.strictEqual(await w3.executeJavaScript('document.getElementById("edge").textContent'), 'My phone goes below this screen');
    const r3 = await w3.executeJavaScript('(function () { const b = document.getElementById("edge").getBoundingClientRect(); return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)]; })()');
    if (shots) fs.writeFileSync(path.join(shots, 'calib-bottom.png'), (await w3.capturePage()).toPNG());
    w3.sendInputEvent({ type: 'mouseMove', x: r3[0], y: r3[1] });
    w3.sendInputEvent({ type: 'mouseDown', x: r3[0], y: r3[1], button: 'left', clickCount: 1 });
    w3.sendInputEvent({ type: 'mouseUp', x: r3[0], y: r3[1], button: 'left', clickCount: 1 });
    await wait(300);
    assert.strictEqual(await w3.executeJavaScript('document.getElementById("title").textContent'), 'Line up your phone\'s pointer');
    const H = screen.getPrimaryDisplay().bounds.height;
    assert.strictEqual(await w3.executeJavaScript('document.getElementById("line").style.top'), Math.round(300 + 0.25 * (H - 300)) + 'px', 'the marks fall on the part beside the screen');
    w3.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await wait(300);
    ok('"My phone goes below this screen" takes the screen\'s bottom as the phone\'s');

    // Two monitors (pretend ones, side by side on the wide virtual screen): a smaller one on the left
    for (const x of BrowserWindow.getAllWindows()) x.destroy();
    const mainD = { id: 101, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 };
    const leftD = { id: 102, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
    const fakeScreen = { getAllDisplays: () => [mainD, leftD], getPrimaryDisplay: () => mainD, on: () => {} };
    const s2 = {};
    let done2 = null;
    const K2 = makeCalibrate({
      electron: { screen: fakeScreen, BrowserWindow, ipcMain: { handle: () => {} } },
      bridge: { live: () => false, calibrating: () => {}, refresh: () => {}, park: () => {} },
      settings: () => s2, save: () => {}, log: () => {},
      baseWeb: () => ({ preload: path.join(APP, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }),
      uiFile: (f) => path.join(APP, 'ui', f), onDone: (m) => { done2 = m; }
    });
    // its overlay pages call the first calibration's handler; send their input to this one instead
    electron.ipcMain.removeHandler('calib:act');
    electron.ipcMain.handle('calib:act', (e, a) => { K2._act(a); return true; });
    assert.ok(K2.start().ok);
    await wait(1500);
    const pair = BrowserWindow.getAllWindows();
    assert.strictEqual(pair.length, 2, 'a layer on each monitor');
    const mw = pair.filter((x) => x.getBounds().x >= 1900)[0].webContents, lw = pair.filter((x) => x.getBounds().x < 1900)[0].webContents;
    const top2 = (wc) => wc.executeJavaScript('document.getElementById("line").style.top');
    assert.strictEqual(await mw.executeJavaScript('document.getElementById("title").textContent'), 'Line up your monitors');
    assert.deepStrictEqual([await top2(mw), await top2(lw)], ['324px', '324px'], 'both lines start where Windows has them level');
    for (let i = 0; i < 20; i++) { mw.sendInputEvent({ type: 'keyDown', keyCode: 'Up' }); mw.sendInputEvent({ type: 'keyUp', keyCode: 'Up' }); }
    await wait(400);
    assert.deepStrictEqual([await top2(mw), await top2(lw)], ['324px', '304px'], '↑ moves the other monitor\'s line, not this one\'s');
    if (shots) { fs.writeFileSync(path.join(shots, 'calib-monitor-main.png'), (await mw.capturePage()).toPNG()); fs.writeFileSync(path.join(shots, 'calib-monitor-left.png'), (await lw.capturePage()).toPNG()); }
    mw.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' }); await wait(400);
    assert.strictEqual(await mw.executeJavaScript('document.getElementById("title").textContent'), 'Once more, lower down');
    assert.deepStrictEqual([await top2(mw), await top2(lw)], ['810px', '790px'], 'the lower line starts the same distance off');
    for (let i = 0; i < 5; i++) { mw.sendInputEvent({ type: 'keyDown', keyCode: 'Down' }); mw.sendInputEvent({ type: 'keyUp', keyCode: 'Down' }); }
    await wait(300);
    mw.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' }); await wait(500);
    assert.strictEqual(done2, 'Lined up. Your phone wasn\'t connected, so only the monitors were lined up.');
    const sc = s2.screenCal;
    assert.strictEqual(sc.length, 1);
    assert.deepStrictEqual([sc[0].side, sc[0].a, sc[0].b], ['left', 1.01029, -23.3]);
    ok('two monitors lined up at two heights, nothing moved in Windows: ' + JSON.stringify(sc[0]));

    console.log('\nall calibration checks passed');
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
