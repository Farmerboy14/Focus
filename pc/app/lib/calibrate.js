'use strict';
// "Line up your screens": so the mouse crosses from screen to screen, and onto the phone, in a straight line.
//
//   Monitors: Windows carries the pointer to the next monitor pixel for pixel, which is only a straight line when
//   both have the same pixels per inch. So nothing in Windows is moved: you line up the other monitor's line with
//   this one's at two heights, and as the pointer crosses Focus puts it at the matching height (phonemouse.js).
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

/** A straight line through two measured points: c = a * y + b. Refused if it runs the wrong way or is far off. */
function fitLine(p1, p2, lo, hi) {
  if (!p1 || !p2 || Math.abs(p2.y - p1.y) < 20) return null;
  const a = (p2.c - p1.c) / (p2.y - p1.y);
  if (!(a > lo && a < hi)) return null;
  return { a: a, b: p1.c - a * p1.y };
}
/** The phone's line: mouse counts down from its top corner for a height on the PC (real px from the screen's top). */
function fitPhone(p1, p2) { return fitLine(p1, p2, 0.02, 50); }
/** Two monitors' line: a height on the other monitor for a height on the main one (each from its own top). */
function fitMonitor(p1, p2) { return fitLine(p1, p2, 0.3, 3.3); }

function makeCalibrate(o) {
  // o: { electron, bridge, settings(), save(), log, baseWeb(), uiFile(), onDone() }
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
    const steps = [];
    neighbors(displays, main).forEach(function (n) { steps.push({ kind: 'monA', other: n.id }, { kind: 'monB', other: n.id }); });
    if (o.bridge && o.bridge.live()) steps.push({ kind: 'top' }, { kind: 'bottom' }, { kind: 'pointA' }, { kind: 'pointB' });
    return steps;
  }

  function start() {
    if (run) { paint(); return { ok: true }; }
    const steps = stepsFor();
    if (!steps.length) return { error: 'Nothing to line up: there\'s one screen, and your phone isn\'t connected.' };
    const phoneSkipped = !(o.bridge && o.bridge.live()) && o.settings().phoneBeside !== false;
    run = { steps: steps, i: -1, phoneSkipped: phoneSkipped, seams: [] };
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
    if (s.kind === 'monA' || s.kind === 'monB') {
      const other = byId(s.other);
      if (!other) { next(); return; }
      s.sm = main.scaleFactor || 1; s.so = other.scaleFactor || 1;
      s.lm = Math.round(main.bounds.height * (s.kind === 'monA' ? 0.3 : 0.75));
      const mp = phys(main.bounds), op = phys(other.bounds);
      if (s.kind === 'monB' && run.monA && run.monA.other === s.other) s.ln = run.monA.ln + (s.lm - run.monA.lm) * s.sm / s.so;
      else s.ln = (mp.y + s.lm * s.sm - op.y) / s.so;            // where Windows would take it
      s.ln = Math.max(0, Math.min(other.bounds.height - 1, Math.round(s.ln)));
      if (!(wins[main.id] && wins[other.id] && Object.keys(wins).length === 2)) open([main, other], main.id);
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
        // how far the phone's pointer goes per pixel the mouse moves: about what the last line-up measured
        s.k = old && old.a > 0 ? Math.min(8, old.a) : 3;
        s.my = null;
        if (o.bridge.wake) o.bridge.wake();
        o.bridge.place(s.c);
      }
      if (!wins[s.display] || Object.keys(wins).length !== 1) open([z.display], z.display.id);
    }
    paint();
  }

  const TEXT = {
    monA: ['Line up your monitors', 'Look across both screens. Use ↑ ↓ (or scroll) to move the line on your other screen until it\'s level with the line on this one, as if they were one straight line.', 'Enter when it\'s straight · Esc to stop'],
    monB: ['Once more, lower down', 'Same again with this lower line. Two heights let Focus match a smaller or bigger screen all the way from top to bottom.', 'Enter when it\'s straight · Esc to stop'],
    top: ['Where your phone starts', 'Move your mouse up and down until the line is level with the TOP edge of your phone\'s screen (the lit part), then click. ↑ ↓ nudge it.', 'Click or Enter · Esc to stop', 'My phone starts above this screen'],
    bottom: ['Where your phone ends', 'Now level with the BOTTOM edge of your phone\'s screen, then click. If your phone goes past the bottom of this screen, use the button.', 'Click or Enter · Esc to stop', 'My phone goes below this screen'],
    pointA: ['Line up your phone\'s pointer', 'This line stays put. Look at your phone: its pointer is at the left edge. Move your mouse up and down and the phone\'s pointer follows; click when its tip is level with this line. ↑ ↓ or scroll nudge it (Shift for finer).', 'Click or Enter · Esc to stop'],
    pointB: ['Once more, lower down', 'Same again: move your mouse until the phone\'s pointer tip is level with this line, then click.', 'Click or Enter · Esc to stop']
  };

  function paint() {
    if (!run) return;
    const s = run.steps[run.i];
    if (!s) return;
    const n = run.steps.length, card = { title: TEXT[s.kind][0], text: TEXT[s.kind][1], hint: TEXT[s.kind][2], step: (run.i + 1) + ' of ' + n, error: run.error || '', button: TEXT[s.kind][3] || '' };
    if (s.kind === 'monA' || s.kind === 'monB') {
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
      const follow = s.kind === 'top' || s.kind === 'bottom';
      send(s.display, { line: s.y, card: card, toward: toward, follow: follow, track: !follow, marks: marks, phone: true });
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

    if (s.kind === 'monA' || s.kind === 'monB') {
      const other = byId(s.other);
      if (d) { s.ln = Math.max(0, Math.min((other ? other.bounds.height : 99999) - 1, s.ln + (a.type === 'wheel' ? d * 2 : d))); paint(); return; }
      if (!confirm) return;
      const pt = { y: s.lm * s.sm, c: s.ln * s.so };          // real pixels, each from its own screen's top
      if (s.kind === 'monA') { run.monA = { other: s.other, lm: s.lm, ln: s.ln, pt: pt }; next(); return; }
      const fit = fitMonitor(run.monA && run.monA.pt, pt);
      if (!fit) {
        run.error = 'The two lines didn\'t make sense together (the lower one has to be lower on both screens). Let\'s do both again.';
        run.i -= 2; run.monA = null;
        next();
        return;
      }
      const main = screen.getPrimaryDisplay(), mp = phys(main.bounds), op = other ? phys(other.bounds) : null;
      if (op) run.seams.push({ side: other.bounds.x < main.bounds.x ? 'left' : 'right', mainSize: { width: mp.width, height: mp.height },
        otherSize: { width: op.width, height: op.height }, a: Math.round(fit.a * 100000) / 100000, b: Math.round(fit.b * 10) / 10 });
      next();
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
    // the phone's pointer: it follows the mouse up and down (the PC's line stays put), and the keys nudge it
    if (a.type === 'move' && a.display === s.display && Number.isFinite(a.y)) {
      if (s.my != null) { s.c = Math.max(0, s.c + (a.y - s.my) * s.k); placeSoon(s); }
      s.my = a.y;
      return;
    }
    if (d) {
      const step = a.type === 'wheel' ? 12 : Math.abs(d) === 10 ? 60 : (a.shift ? 1 : 4);
      s.c = Math.max(0, s.c + Math.sign(d) * step);
      placeSoon(s);
      return;
    }
    if (confirm) s.c = Math.round(s.c);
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

  /** Puts the phone's pointer at the step's height, at most every 30ms (the mouse moves much faster than that). */
  let placeTimer = null;
  function placeSoon(s) {
    if (placeTimer) return;
    placeTimer = setTimeout(function () { placeTimer = null; if (run && run.steps[run.i] === s) o.bridge.place(Math.round(s.c)); }, 30);
  }

  function finish(why) {
    const r = run;
    run = null;
    let msg;
    if (r && why == null) {
      const done = [];
      if (r.seams.length) {
        const keep = (o.settings().screenCal || []).filter(function (c) { return !r.seams.some(function (n) { return n.side === c.side; }); });
        o.settings().screenCal = keep.concat(r.seams);
        o.log('screens: monitors lined up ' + JSON.stringify(r.seams));
        done.push('monitors');
      }
      if (r.fit) {
        const z = o.bridge.zone();
        const p = z.phys;
        const s = z.display.scaleFactor || 1;
        const cal = { side: z.side, disp: { width: p.width, height: p.height }, top: Math.round(r.top * s), bottom: Math.round(r.bottom * s),
          a: Math.round(r.fit.a * 10000) / 10000, b: Math.round(r.fit.b * 10) / 10, at: Date.now() };
        o.settings().phoneCal = cal;
        o.log('screens: phone lined up ' + JSON.stringify(cal));
        done.push('phone');
      }
      o.save();
      msg = 'Lined up.' + (r.phoneSkipped ? ' Your phone wasn\'t connected, so only the monitors were lined up.' : '');
    } else msg = why === 'stopped' ? 'Stopped.' : why;
    closeAll();
    if (o.bridge) { o.bridge.calibrating(false); o.bridge.refresh(); o.bridge.park(); }
    if (o.onDone) o.onDone(msg);
  }

  ipcMain.handle('calib:act', function (e, a) { act(a); return true; });

  return {
    start: start,
    stop: function () { if (run) finish('stopped'); },
    running: function () { return !!run; },
    _act: act,
    forget: function () { delete o.settings().phoneCal; delete o.settings().screenCal; o.save(); if (o.bridge) o.bridge.refresh(); }
  };
}

module.exports = { makeCalibrate, neighbors, fitLine, fitPhone, fitMonitor };
