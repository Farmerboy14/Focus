'use strict';
// Monitors with different pixels per inch: the mouse helper's seam puts the pointer at the matching height as it
// crosses. Runs the helper's real C# under Mono with a pretend pair of monitors (skipped where Mono isn't installed).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, run } = require('./harness');
const { SCRIPT } = require('../app/lib/phonemouse');

function have(cmd) { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch (e) { return false; } }

const DRIVER = `
using System;
public static class Drive {
  static string got = "";
  static FocusPhoneMouse.Seam[] cur;
  static void Use(FocusPhoneMouse.Seam[] s) { cur = s; FocusPhoneMouse.SetSeams(s); }
  static string Step(int lx, int ly, int x, int y, uint t) {
    got = "";
    FocusPhoneMouse.SetSeams(cur);
    IntPtr r;
    FocusPhoneMouse.POINT a = new FocusPhoneMouse.POINT(); a.X = lx; a.Y = ly;
    FocusPhoneMouse.POINT b = new FocusPhoneMouse.POINT(); b.X = x; b.Y = y;
    FocusPhoneMouse.SeamMove(a, t, out r);
    bool took = FocusPhoneMouse.SeamMove(b, t + 8, out r);
    return took ? (got == "" ? "held" : got) : "pass";
  }
  static FocusPhoneMouse.Seam Make(double a, double b, int oT, int oB) {
    FocusPhoneMouse.Seam s = new FocusPhoneMouse.Seam();
    s.a = a; s.b = b; s.mL = 0; s.mT = 0; s.mR = 1920; s.mB = 1080; s.oL = -1920; s.oT = oT; s.oR = 0; s.oB = oB; s.oLeft = true;
    return s;
  }
  public static void Main() {
    FocusPhoneMouse.MoveTo = delegate (int x, int y) { got = x + "," + y; };
    // a smaller monitor on the left, level in Windows: its 1080 rows span the main one's 108..972
    Use(new FocusPhoneMouse.Seam[] { Make(1.25, -135, 0, 1080) });
    Console.WriteLine("middle " + Step(5, 540, -3, 540, 1000));
    Console.WriteLine("upper " + Step(5, 200, -3, 200, 2000));
    Console.WriteLine("above " + Step(5, 50, -3, 50, 3000));
    Console.WriteLine("back " + Step(-3, 115, 2, 115, 4000));
    Console.WriteLine("within " + Step(500, 500, 520, 510, 5000));
    // the same monitor sitting 300px lower in Windows: pushing at the main edge above it still crosses
    FocusPhoneMouse.SetSeams(new FocusPhoneMouse.Seam[] { Make(1.25, -135, 300, 1380) });
    uint t = 6000; IntPtr r; string last = "";
    FocusPhoneMouse.POINT p = new FocusPhoneMouse.POINT(); p.X = 0; p.Y = 200;
    for (int i = 0; i < 4; i++) { got = ""; bool took = FocusPhoneMouse.SeamMove(p, t, out r); last = took ? got : "pass"; t += 10; }
    Console.WriteLine("push " + last);
    FocusPhoneMouse.POINT q = new FocusPhoneMouse.POINT(); q.X = 0; q.Y = 210;
    FocusPhoneMouse.SetSeams(new FocusPhoneMouse.Seam[] { Make(1.25, -135, 300, 1380) });
    string slide = "";
    for (int i = 0; i < 4; i++) { q.Y += 15; got = ""; bool took = FocusPhoneMouse.SeamMove(q, t, out r); slide += took ? "x" : "."; t += 10; }
    Console.WriteLine("slide " + slide);
  }
}`;

test('crossing to a smaller monitor lands at the matching height, both ways', () => {
  if (!have('mcs') || !have('mono')) { console.log('       (Mono isn\'t installed: skipped)'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-seam-'));
  const a = SCRIPT.indexOf('@"') + 2, b = SCRIPT.indexOf('"@');
  fs.writeFileSync(path.join(dir, 'helper.cs'), SCRIPT.slice(a, b));
  fs.writeFileSync(path.join(dir, 'drive.cs'), DRIVER);
  execFileSync('mcs', ['-out:' + path.join(dir, 'drive.exe'), path.join(dir, 'helper.cs'), path.join(dir, 'drive.cs')], { stdio: 'pipe' });
  const out = execFileSync('mono', [path.join(dir, 'drive.exe')], { encoding: 'utf8' });
  const r = {};
  out.trim().split('\n').forEach((l) => { const i = l.indexOf(' '); r[l.slice(0, i)] = l.slice(i + 1); });
  assert.strictEqual(r.middle, '-3,540', 'the middle lines up already');
  assert.strictEqual(r.upper, '-3,115', '200 on the main screen is 115 on the smaller one');
  assert.strictEqual(r.above, '0,50', 'above the smaller screen there\'s nothing beside the main one: it stays at the edge');
  assert.strictEqual(r.back, '2,200', 'and back again');
  assert.strictEqual(r.within, 'pass', 'moving about on one screen is left alone');
  assert.strictEqual(r.push, '-2,415', 'pushing at the edge where Windows has no screen beside it still crosses, to the right height');
  assert.strictEqual(r.slide, '....', 'sliding down along the edge is not a push');
});

run();
