'use strict';
// The mouse and keyboard crossing over to the phone beside the monitor. A small Windows helper watches the mouse
// (low-level hooks); when you push the pointer past the screen's edge, level with where the phone sits, it hides
// the PC's pointer, keeps the mouse and keyboard away from the PC, and reports what they do ("m dx dy", "b buttons",
// "w delta", "h delta", "k vk ext d|u"), which phonebridge.js hands to the phone. Pushing back past the phone's
// own edge (or Focus going quiet for a few seconds) gives them back to the PC: "leave".
//
// Commands on stdin: "zone <side> <edgeX> <y1> <y2> <cx> <cy> <phoneW>" (real pixels), "arm 1|0", "alive", "leave".
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

const SCRIPT = String.raw`
param([int]$Owner)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class FocusPhoneMouse {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
  [StructLayout(LayoutKind.Sequential)] public struct MSLL { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KBLL { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  public delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint a, uint b);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool SetSystemCursor(IntPtr cur, uint id);
  [DllImport("user32.dll")] static extern IntPtr CreateCursor(IntPtr inst, int x, int y, int w, int h, byte[] and, byte[] xor);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint a, uint p, IntPtr v, uint f);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);

  static HookProc keepM, keepK;
  static IntPtr hookM = IntPtr.Zero, hookK = IntPtr.Zero;
  static volatile bool armed = false, captured = false;
  static string side = "right";
  static int edgeX = 0, y1 = 0, y2 = 0, cx = 0, cy = 0, phoneW = 1280;
  static int pushes = 0; static uint lastPush = 0;
  static int buttons = 0, down = 0;
  static double vx = 0, over = 0;
  static int entryY = 0;
  static long lastAlive = 0;
  static readonly uint[] CURSORS = { 32512, 32513, 32514, 32515, 32516, 32642, 32643, 32644, 32645, 32646, 32648, 32649, 32650, 32651 };

  // Lines go out on their own thread: the hooks must never wait on anything, or the PC's mouse would stutter.
  static readonly System.Collections.Generic.Queue<string> outbox = new System.Collections.Generic.Queue<string>();
  static void Say(string s) { lock (outbox) { if (outbox.Count < 5000) { outbox.Enqueue(s); Monitor.Pulse(outbox); } } }
  static void Writer() {
    while (true) {
      string s;
      lock (outbox) { while (outbox.Count == 0) Monitor.Wait(outbox); s = outbox.Dequeue(); }
      try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch (Exception) { }
    }
  }
  static long Now() { return Environment.TickCount; }

  static void Hide() {
    byte[] a = new byte[128], x = new byte[128];
    for (int i = 0; i < 128; i++) a[i] = 0xFF;
    foreach (uint id in CURSORS) { IntPtr c = CreateCursor(IntPtr.Zero, 0, 0, 32, 32, a, x); if (c != IntPtr.Zero) SetSystemCursor(c, id); }
  }
  public static void Show() { SystemParametersInfo(0x57, 0, IntPtr.Zero, 0); }   // SPI_SETCURSORS: the user's own cursors back

  static void Enter(POINT p) {
    captured = true; vx = 0; over = 0; entryY = p.Y; buttons = 0; lastAlive = Now();
    SetCursorPos(cx, cy);
    Hide();
    double f = y2 > y1 ? (double)(p.Y - y1) / (y2 - y1) : 0.5;
    Say("enter " + f.ToString("0.000", System.Globalization.CultureInfo.InvariantCulture));
  }

  public static void Leave(string why) {
    if (!captured) return;
    captured = false; pushes = 0;
    int x = side == "right" ? edgeX - 4 : edgeX + 4;
    SetCursorPos(x, Math.Max(y1, Math.Min(y2, entryY)));
    Show();
    Say("leave " + why);
  }

  static IntPtr OnMouse(int code, IntPtr w, IntPtr l) {
    if (code < 0) return CallNextHookEx(hookM, code, w, l);
    try {
      int msg = (int)w.ToInt64();
      MSLL m = (MSLL)Marshal.PtrToStructure(l, typeof(MSLL));
      if ((m.flags & 1) != 0) return CallNextHookEx(hookM, code, w, l);   // injected (ours, or other software): pass on
      if (!captured) {
        if (msg == 0x201 || msg == 0x204 || msg == 0x207 || msg == 0x20B) down++;
        else if (msg == 0x202 || msg == 0x205 || msg == 0x208 || msg == 0x20C) down = Math.Max(0, down - 1);
        if (msg == 0x200 && armed && down == 0) {
          bool atEdge = side == "right" ? m.pt.X >= edgeX - 1 : m.pt.X <= edgeX + 1;
          if (atEdge && m.pt.Y >= y1 && m.pt.Y <= y2) {
            // a push: several moves in a row against the edge (just touching it, say for a scrollbar, isn't one)
            pushes = (m.time - lastPush < 250) ? pushes + 1 : 1;
            lastPush = m.time;
            if (pushes >= 4) { Enter(m.pt); return new IntPtr(1); }
          } else pushes = 0;
        }
        return CallNextHookEx(hookM, code, w, l);
      }
      // On the phone: nothing reaches the PC.
      if (Now() - lastAlive > 3000) { Leave("quiet"); return CallNextHookEx(hookM, code, w, l); }
      if (msg == 0x200) {
        int dx = m.pt.X - cx, dy = m.pt.Y - cy;
        if (dx == 0 && dy == 0) return new IntPtr(1);
        // where the phone's pointer is across its screen, to know when you've pushed back off its edge
        int toward = side == "right" ? -dx : dx;   // toward the PC
        vx -= toward;
        if (vx < 0) { over += -vx; vx = 0; if (over > 90) { Leave("edge"); return new IntPtr(1); } }
        else over = 0;
        if (vx > phoneW) vx = phoneW;
        Say("m " + dx + " " + dy);
        return new IntPtr(1);
      }
      int bit = 0; bool press = false;
      switch (msg) {
        case 0x201: bit = 1; press = true; break; case 0x202: bit = 1; break;
        case 0x204: bit = 2; press = true; break; case 0x205: bit = 2; break;
        case 0x207: bit = 4; press = true; break; case 0x208: bit = 4; break;
        case 0x20B: bit = ((m.mouseData >> 16) & 0xFFFF) == 1 ? 8 : 16; press = true; break;
        case 0x20C: bit = ((m.mouseData >> 16) & 0xFFFF) == 1 ? 8 : 16; break;
      }
      if (bit != 0) { buttons = press ? (buttons | bit) : (buttons & ~bit); Say("b " + buttons); return new IntPtr(1); }
      if (msg == 0x20A) { Say("w " + (short)((m.mouseData >> 16) & 0xFFFF)); return new IntPtr(1); }
      if (msg == 0x20E) { Say("h " + (short)((m.mouseData >> 16) & 0xFFFF)); return new IntPtr(1); }
      return new IntPtr(1);
    } catch (Exception) { return CallNextHookEx(hookM, code, w, l); }
  }

  static IntPtr OnKey(int code, IntPtr w, IntPtr l) {
    if (code < 0 || !captured) return CallNextHookEx(hookK, code, w, l);
    try {
      KBLL k = (KBLL)Marshal.PtrToStructure(l, typeof(KBLL));
      if ((k.flags & 0x10) != 0) return CallNextHookEx(hookK, code, w, l);   // injected
      int msg = (int)w.ToInt64();
      bool isDown = msg == 0x100 || msg == 0x104;
      Say("k " + k.vk + " " + ((k.flags & 1) != 0 ? 1 : 0) + (isDown ? " d" : " u"));
      return new IntPtr(1);
    } catch (Exception) { return CallNextHookEx(hookK, code, w, l); }
  }

  static void Pump() {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    keepM = new HookProc(OnMouse); keepK = new HookProc(OnKey);
    IntPtr mod = GetModuleHandle(null);
    hookM = SetWindowsHookEx(14, keepM, mod, 0);   // WH_MOUSE_LL
    hookK = SetWindowsHookEx(13, keepK, mod, 0);   // WH_KEYBOARD_LL
    Say(hookM != IntPtr.Zero && hookK != IntPtr.Zero ? "ready" : "nohook");
    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
  }

  static void Commands() {
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] p = line.Trim().Split(' ');
      try {
        if (p[0] == "zone" && p.Length >= 8) {
          side = p[1]; edgeX = int.Parse(p[2]); y1 = int.Parse(p[3]); y2 = int.Parse(p[4]); cx = int.Parse(p[5]); cy = int.Parse(p[6]); phoneW = int.Parse(p[7]);
        } else if (p[0] == "arm") { armed = p.Length > 1 && p[1] == "1"; if (!armed) Leave("off"); }
        else if (p[0] == "alive") lastAlive = Now();
        else if (p[0] == "leave") Leave("asked");
      } catch (Exception) { }
    }
    Leave("closed"); Show(); Environment.Exit(0);
  }

  public static void Run(int owner) {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    Show();   // in case a previous run was stopped while the pointer was hidden
    var o = new Thread(Writer); o.IsBackground = true; o.Start();
    var t = new Thread(Pump); t.IsBackground = true; t.Start();
    var c = new Thread(Commands); c.IsBackground = true; c.Start();
    while (true) {
      Thread.Sleep(500);
      try { Process.GetProcessById(owner); } catch (Exception) { Leave("gone"); Show(); return; }
      if (captured && Now() - lastAlive > 3000) Leave("quiet");
    }
  }
}
"@
[FocusPhoneMouse]::Run($Owner)
`;

/** Puts the pointer back if the helper was stopped while it was hidden (it restores on its own otherwise). */
const SHOW_CURSORS = 'Add-Type -Name C -Namespace F -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint a, uint p, System.IntPtr v, uint f);\'; [void][F.C]::SystemParametersInfo(0x57, 0, [System.IntPtr]::Zero, 0)';

function scriptFile(dir) {
  const d = dir || os.tmpdir();
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, 'focus-phonemouse.ps1');
  const body = '﻿' + SCRIPT;
  let same = false;
  try { same = fs.readFileSync(f, 'utf8') === body; } catch (e) { }
  if (!same) fs.writeFileSync(f, body, 'utf8');
  return f;
}

class PhoneMouse extends EventEmitter {
  constructor(log, dir) {
    super();
    this.log = log || function () { };
    this.dir = dir;
    this.child = null;
    this.on_ = false;
    this.buf = '';
    this.fails = 0;
    this.onPhone = false;
    this.last = { zone: '', arm: '' };
  }

  start() {
    if (process.platform !== 'win32' || this.on_) return;
    this.on_ = true;
    this._spawn();
  }

  stop() {
    this.on_ = false;
    clearTimeout(this.again);
    const c = this.child;
    this.child = null;
    if (c) { try { c.stdin.write('arm 0\n'); c.stdin.end(); } catch (e) { } setTimeout(function () { try { c.kill(); } catch (e) { } }, 800); }
    if (this.onPhone) { this.onPhone = false; showCursors(); }
  }

  send(line) { if (this.child) { try { this.child.stdin.write(line + '\n'); } catch (e) { } } }
  zone(z) { const l = 'zone ' + [z.side, z.edgeX, z.y1, z.y2, z.cx, z.cy, z.phoneW].join(' '); this.last.zone = l; this.send(l); }
  arm(on) { const l = 'arm ' + (on ? 1 : 0); this.last.arm = l; this.send(l); }
  alive() { this.send('alive'); }
  leave() { this.send('leave'); }

  _spawn() {
    if (!this.on_) return;
    let c;
    try {
      c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptFile(this.dir), '-Owner', String(process.pid)],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { this.log('phone mouse: ' + e.message); return; }
    this.child = c;
    this.buf = '';
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => {
      this.buf += d;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        if (line === 'ready') { this.fails = 0; if (this.last.zone) this.send(this.last.zone); if (this.last.arm) this.send(this.last.arm); }
        if (line === 'nohook') this.log('phone mouse: Windows wouldn\'t let Focus watch the mouse');
        if (line.indexOf('enter') === 0) this.onPhone = true;
        if (line.indexOf('leave') === 0) this.onPhone = false;
        this.emit('line', line);
      }
    });
    c.stderr.on('data', (d) => this.log('phone mouse: ' + String(d).slice(0, 200)));
    c.on('error', (e) => this.log('phone mouse: ' + e.message));
    c.on('exit', () => {
      if (this.child !== c) return;
      this.child = null;
      if (this.onPhone) { this.onPhone = false; showCursors(); this.emit('line', 'leave crashed'); }
      if (!this.on_) return;
      this.fails++;
      this.again = setTimeout(() => this._spawn(), Math.min(60000, 2000 * this.fails));
    });
  }
}

function showCursors() {
  if (process.platform !== 'win32') return;
  try { spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SHOW_CURSORS], { windowsHide: true, stdio: 'ignore' }).on('error', function () { }); } catch (e) { }
}

module.exports = { PhoneMouse, SCRIPT, scriptFile, showCursors };
