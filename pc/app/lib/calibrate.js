'use strict';
// "Line up your screens": so the mouse crosses from screen to screen, and onto the phone, in a straight line.
//
//   Monitors: Windows decides where the pointer lands on the next monitor from where the monitors sit in its
//   arrangement. A line is drawn across each monitor at the height Windows thinks is level; you nudge the other
//   monitor's line until it lines up with this one's, and Focus moves that monitor in the arrangement by that much.
//
//   Phone: you mark the top and bottom of the phone's screen against the PC's edge (so it only crosses over where
//   the phone actually is), then line the phone's pointer up with two marks on the PC. The phone speeds the pointer
//   up the faster it moves, so rather than guessing its pixels Focus measures the very move it makes when crossing:
//   a jump into the phone's top corner, then one quick move down. Two heights give a straight-line fit.
//
// The screens get see-through overlays (calib.html); this file runs the steps.

/** Screens beside the main one, sharing an upright edge with it. */
function neighbors(displays, main) {
  const m = main.bounds;
  return displays.filter(function (d) {
    if (d.id === main.id) return false;
    const b = d.bounds;
    const touches = b.x + b.width === m.x || b.x === m.x + m.width;
    const overlap = Math.min(b.y + b.height, m.y + m.height) - Math.max(b.y, m.y);
    return touches && overlap > 0;
  });
}

/** Where the other monitor goes (its top, in real pixels) so its line at `lnLocal` is level with this one's. */
function monitorTop(mainPhysY, mainScale, lmLocal, otherScale, lnLocal) {
  return Math.round(mainPhysY + lmLocal * mainScale - lnLocal * otherScale);
}

/** The phone's straight line through two measured points: counts = a * y + b (y down from the screen's top, real px). */
function fitPhone(p1, p2) {
  if (!p1 || !p2 || Math.abs(p2.y - p1.y) < 20) return null;
  const a = (p2.c - p1.c) / (p2.y - p1.y);
  if (!(a > 0.02 && a < 50)) return null;
  return { a: a, b: p1.c - a * p1.y };
}

/** Matches an Electron display to Windows' own name for it, by its place and size in real pixels. */
function windowsName(list, phys) {
  const hit = list.filter(function (w) { return w.x === phys.x && w.y === phys.y && w.width === phys.width && w.height === phys.height; })[0];
  if (hit) return hit;
  // a scaled screen can be a pixel out either way
  return list.filter(function (w) { return Math.abs(w.x - phys.x) <= 2 && Math.abs(w.y - phys.y) <= 2 && Math.abs(w.width - phys.width) <= 2 && Math.abs(w.height - phys.height) <= 2; })[0] || null;
}

function makeCalibrate(o) {
  // o: { electron, bridge, arrange, settings(), save(), log, baseWeb(), uiFile(), onDone() }
  const { screen, BrowserWindow, ipcMain } = o.electron;
  let wins = {};        // display id -> window
  let run = null;       // the calibration in progress

  function phys(r) { try { return screen.dipToScreenRect ? screen.dipToScreenRect(null, r) : r; } catch (e) { return r; } }
  function byId(id) { return screen.getAllDisplays().filter(function (d) { return d.id === id; })[0] || null; }

  // ---------- the overlays ----------

  function open(displays, focusId) {
    closeAll();
    displays.forEach(function (d) {
      const w = new BrowserWindow({
        x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, show: false, frame: false, transparent: true,
        resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
        hasShadow: false, backgroundColor: '#00000000', title: 'Line up your screens', webPreferences: o.baseWeb()
      });
      w.setAlwaysOnTop(true, 'screen-saver');
      w.setBounds(d.bounds);
      w.loadFile(o.uiFile('calib.html'), { query: { d: String(d.id) } });
      w.webContents.once('did-finish-load', function () {
        if (w.isDestroyed()) return;
        w.focusReady = true;
        w.setBounds(d.bounds);
        if (d.id === focusId) { w.show(); w.focus(); } else w.showInactive();
        paint();
      });
      w.on('closed', function () { if (wins[d.id] === w) delete wins[d.id]; });
      wins[d.id] = w;
    });
  }
  function closeAll() {
    Object.keys(wins).forEach(function (k) { const w = wins[k]; delete wins[k]; try { if (!w.isDestroyed()) w.destroy(); } catch (e) { } });
  }
  function send(id, view) {
    const w = wins[id];
    if (w && !w.isDestroyed() && w.focusReady) w.webContents.send('calib:view', view);
  }

  // ---------- the steps ----------

  function stepsFor() {
    const displays = screen.getAllDisplays();
    const main = screen.getPrimaryDisplay();
    const steps = neighbors(displays, main).map(function (n) { return { kind: 'monitor', other: n.id }; });
    if (o.bridge && o.bridge.live()) steps.push({ kind: 'top' }, { kind: 'bottom' }, { kind: 'pointA' }, { kind: 'pointB' });
    return steps;
  }

  function start() {
    if (run) { paint(); return { ok: true }; }
    const steps = stepsFor();
    if (!steps.length) return { error: 'Nothing to line up: there\'s one screen, and your phone isn\'t connected.' };
    const phoneSkipped = !(o.bridge && o.bridge.live()) && o.settings().phoneBeside !== false;
    run = { steps: steps, i: -1, phoneSkipped: phoneSkipped, moved: 0 };
    if (o.bridge) o.bridge.calibrating(true);
    o.log('screens: lining up (' + steps.map(function (s) { return s.kind; }).join(', ') + ')');
    next();
    return { ok: true };
  }

  function next() {
    run.i++;
    const s = run.steps[run.i];
    if (!s) { finish(); return; }
    const main = screen.getPrimaryDisplay();
    if (s.kind === 'monitor') {
      const other = byId(s.other);
      if (!other) { next(); return; }
      const m = main.bounds, b = other.bounds;
      // level with the middle of where the two screens overlap
      const mid = (Math.max(m.y, b.y) + Math.min(m.y + m.height, b.y + b.height)) / 2;
      s.lm = Math.round(mid - m.y);
      s.mainPhys = phys(m); s.otherPhys = phys(b);
      s.ln = (s.mainPhys.y + s.lm * main.scaleFactor - s.otherPhys.y) / other.scaleFactor;
      s.ln0 = s.ln;
      open([main, other], main.id);
    } else {
      const z = o.bridge.zone();
      if (!z) { finish('The screen beside your phone went away.'); return; }
      s.display = z.display.id;
      s.scale = z.display.scaleFactor || 1;
      const H = z.display.bounds.height;
      if (s.kind === 'top') s.y = run.top != null ? run.top : Math.round(H * 0.45);
      if (s.kind === 'bottom') s.y = run.bottom != null ? run.bottom : Math.min(H - 1, Math.round((run.top || H * 0.45) + H * 0.4));
      if (s.kind === 'pointA' || s.kind === 'pointB') {
        // heights are measured down from the top of the PC screen beside the phone, in real pixels, like the crossing
        s.y = Math.round(run.top + (s.kind === 'pointA' ? 0.25 : 0.75) * (run.bottom - run.top));
        const yReal = s.y * s.scale, topReal = run.top * s.scale;
        const old = o.settings().phoneCal;
        if (s.kind === 'pointB' && run.aPt) s.c = run.aPt.c * (yReal - topReal) / Math.max(1, run.aPt.y - topReal);
        else if (old && old.a > 0) s.c = old.a * yReal + old.b;
        else s.c = (s.kind === 'pointA' ? 0.25 : 0.75) * 900;
        s.c = Math.max(0, Math.round(s.c));
        o.bridge.place(s.c);
      }
      if (!wins[s.display] || Object.keys(wins).length !== 1) open([z.display], z.display.id);
    }
    paint();
  }

  const TEXT = {
    monitor: ['Line up your monitors', 'Look across both screens. Use ↑ ↓ (or scroll) to move the line on your other screen until it lines up with the line on this one, as if it were one straight line.', 'Enter when it\'s straight · Esc to stop'],
    top: ['Where your phone starts', 'Move your mouse up and down until the line is level with the TOP edge of your phone\'s screen (the lit part), then click. ↑ ↓ nudge it.', 'Click or Enter · Esc to stop', 'My phone starts above this screen'],
    bottom: ['Where your phone ends', 'Now level with the BOTTOM edge of your phone\'s screen, then click. If your phone goes past the bottom of this screen, use the button.', 'Click or Enter · Esc to stop', 'My phone goes below this screen'],
    pointA: ['Line up the pointer', 'Your phone\'s pointer is at its edge. Use ↑ ↓ (or scroll) to move it until its tip is level with this line. Shift moves it finer.', 'Enter when it\'s level · Esc to stop'],
    pointB: ['Once more, lower down', 'Same again: move the phone\'s pointer until its tip is level with this line.', 'Enter when it\'s level · Esc to stop']
  };

  function paint() {
    if (!run) return;
    const s = run.steps[run.i];
    if (!s) return;
    const n = run.steps.length, card = { title: TEXT[s.kind][0], text: TEXT[s.kind][1], hint: TEXT[s.kind][2], step: (run.i + 1) + ' of ' + n, error: run.error || '', button: TEXT[s.kind][3] || '' };
    if (s.kind === 'monitor') {
      const main = screen.getPrimaryDisplay();
      const other = byId(s.other);
      const toward = other && other.bounds.x < main.bounds.x ? 'left' : 'right';
      send(main.id, { line: s.lm, card: card, toward: toward, follow: false });
      if (other) send(other.id, { line: Math.round(s.ln), card: null, label: 'Move this line ↑ ↓', follow: false });
    } else {
      const z = o.bridge.zone();
      const toward = z && z.side === 'left' ? 'left' : 'right';
      const marks = [];
      if (run.top != null && s.kind !== 'top') marks.push(run.top);
      if (run.bottom != null && s.kind !== 'bottom') marks.push(run.bottom);
      send(s.display, { line: s.y, card: card, toward: toward, follow: s.kind === 'top' || s.kind === 'bottom', marks: marks, phone: true });
    }
  }

  function act(a) {
    if (!run || !a || run.busy) return;
    const s = run.steps[run.i];
    if (!s) return;
    run.error = '';
    if (a.type === 'key' && a.key === 'Escape') { finish('stopped'); return; }
    const confirm = (a.type === 'key' && a.key === 'Enter') || a.type === 'click';
    let d = 0;
    if (a.type === 'key') d = { ArrowUp: -1, ArrowDown: 1, PageUp: -10, PageDown: 10 }[a.key] || 0;
    if (a.type === 'wheel') d = a.dy > 0 ? 1 : a.dy < 0 ? -1 : 0;

    if (s.kind === 'monitor') {
      if (d) { s.ln += a.type === 'wheel' ? d * 2 : d; paint(); return; }
      if (confirm) applyMonitor(s);
      return;
    }
    if (s.kind === 'top' || s.kind === 'bottom') {
      const H = (byId(s.display) || screen.getPrimaryDisplay()).bounds.height;
      if (a.type === 'move' && a.display === s.display) s.y = Math.round(a.y);
      if (d) s.y += d * (a.type === 'wheel' ? 2 : 1);
      if (a.type === 'click' && a.display === s.display && Number.isFinite(a.y)) s.y = Math.round(a.y);
      s.y = Math.max(0, Math.min(H - 1, s.y));
      // the phone reaching past this screen's top or bottom: it's only beside the screen up to that edge, so the
      // mouse crosses anywhere from its top (or the screen's) down to the screen's bottom (or its)
      if (a.type === 'edge') s.y = s.kind === 'top' ? 0 : H;
      if (confirm || a.type === 'edge') {
        if (s.kind === 'top') run.top = s.y;
        else {
          if (s.y < run.top + 40) { run.error = 'That\'s above (or too close to) the top you marked. Mark the bottom edge of the phone\'s screen.'; paint(); return; }
          run.bottom = s.y;
        }
        next();
        return;
      }
      paint();
      return;
    }
    // the phone's pointer
    if (d) {
      const step = a.type === 'wheel' ? 12 : Math.abs(d) === 10 ? 60 : (a.shift ? 1 : 4);
      s.c = Math.max(0, s.c + Math.sign(d) * step);
      o.bridge.place(s.c);
      return;
    }
    if (confirm) {
      const pt = { y: s.y * s.scale, c: s.c };
      if (s.kind === 'pointA') { run.aPt = pt; next(); return; }
      const fit = fitPhone(run.aPt, pt);
      if (!fit) {
        run.error = 'The pointer moved the wrong way between the two marks. Let\'s do both again.';
        run.i -= 2; run.aPt = null;
        next();
        return;
      }
      run.fit = fit;
      next();
    }
  }

  function applyMonitor(s) {
    const main = screen.getPrimaryDisplay(), other = byId(s.other);
    if (!other) { next(); return; }
    const top = monitorTop(s.mainPhys.y, main.scaleFactor, s.lm, other.scaleFactor, s.ln);
    if (Math.abs(s.ln - s.ln0) < 0.5 || top === s.otherPhys.y) { next(); return; }
    if (Math.abs(top - s.mainPhys.y) >= Math.min(s.mainPhys.height, s.otherPhys.height)) { run.error = 'That would move the screens apart. Try a smaller move.'; paint(); return; }
    run.busy = true;
    o.arrange.list().then(function (list) {
      const w = windowsName(list, s.otherPhys);
      if (!w) { o.log('screens: no Windows name for ' + JSON.stringify(s.otherPhys) + ' in ' + JSON.stringify(list)); return false; }
      return o.arrange.move(w.name, s.otherPhys.x, top);
    }).then(function (ok) {
      run.busy = false;
      if (!run) return;
      if (!ok) { run.error = 'Windows wouldn\'t move that screen. You can line it up in Settings > Display instead.'; paint(); return; }
      run.moved++;
      // give Windows a moment to settle the screens, then carry on with fresh overlays
      setTimeout(function () { if (run) next(); }, 1500);
    });
  }

  function finish(why) {
    const r = run;
    run = null;
    let msg = '';
    if (r && r.fit && why == null) {
      const z = o.bridge.zone();
      const p = z.phys;
      const s = z.display.scaleFactor || 1;
      const cal = { side: z.side, disp: { width: p.width, height: p.height }, top: Math.round(r.top * s), bottom: Math.round(r.bottom * s),
        a: Math.round(r.fit.a * 10000) / 10000, b: Math.round(r.fit.b * 10) / 10, at: Date.now() };
      o.settings().phoneCal = cal;
      o.save();
      o.log('screens: phone lined up ' + JSON.stringify(cal));
      msg = 'Lined up.';
    } else if (why === 'stopped') msg = 'Stopped' + (r && r.moved ? ' (the monitor you lined up stays where it is).' : '.');
    else if (why) msg = why;
    else msg = 'Lined up.' + (r && r.phoneSkipped ? ' Your phone wasn\'t connected, so only the monitors were lined up.' : '');
    closeAll();
    if (o.bridge) { o.bridge.calibrating(false); o.bridge.refresh(); o.bridge.park(); }
    if (o.onDone) o.onDone(msg);
  }

  ipcMain.handle('calib:act', function (e, a) { act(a); return true; });

  return {
    start: start,
    stop: function () { if (run) finish('stopped'); },
    running: function () { return !!run; },
    forget: function () { delete o.settings().phoneCal; o.save(); if (o.bridge) o.bridge.refresh(); }
  };
}

module.exports = { makeCalibrate, neighbors, monitorTop, fitPhone, windowsName };
