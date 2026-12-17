'use strict';
// The mouse and keyboard crossing over to the phone beside the monitor. A small Windows helper watches the mouse
// (low-level hooks); when you push the pointer past the screen's edge, level with where the phone sits, it hides
// the PC's pointer, keeps the mouse and keyboard away from the PC, and reports what they do ("m dx dy", "b buttons",
// "w delta", "h delta", "k vk ext d|u"), which phonebridge.js hands to the phone. Pushing back past the phone's
// own edge (or Focus going quiet for a few seconds) gives them back to the PC: "leave".
//
// On Linux (X11) the helper is phonemouse-x11.py, which speaks the same lines.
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
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint f);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);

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

  // Seams between monitors: Windows carries the pointer across pixel for pixel, which is only straight when both
  // monitors have the same pixels per inch. A seam maps a height on the main monitor to the matching height on the
  // other (y_other = a * y_main + b, each from its own top), and the pointer is put there as it crosses, both ways.
  public class Seam { public double a, b; public int mL, mT, mR, mB, oL, oT, oR, oB; public bool oLeft; }
  static Seam[] seams = new Seam[0];
  static bool haveLast = false; static int lastX = 0, lastY = 0;
  static int spushes = 0; static uint slastPush = 0;
  static bool In(int x, int y, int l, int t, int r, int b) { return x >= l && x < r && y >= t && y < b; }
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
    buttons = 0; dragHeld = false;
    double f = y2 > y1 ? (double)(p.Y - y1) / (y2 - y1) : 0.5;
    Say("enter " + f.ToString("0.000", System.Globalization.CultureInfo.InvariantCulture));
  }

  public static void Leave(string why) {
    if (!captured) return;
    captured = false; pushes = 0;
    int x = side == "right" ? edgeX - 4 : edgeX + 4;
    SetCursorPos(x, Math.Max(y1, Math.Min(y2, entryY)));
    Show();
    // Pushed back off the phone with the left button held: something is being dragged off the phone. The button stays
    // held on the phone until Focus there is ready to take the drop; "drag up" says when you let go on the PC.
    if (why == "edge" && (buttons & 1) != 0) { dragHeld = true; buttons = 0; Say("leave drag"); return; }
    buttons = 0;
    Say("leave " + why);
  }

  // ---------- carrying a drag on from the phone ----------
  static volatile bool dragHeld = false;
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public MOUSEINPUT mi; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  /** You're still holding the button: press it on the PC too (over the file's card, at x, y), so Windows carries the
   *  drag on from there. Nothing happens if you've let go. */
  public static void Press(int x, int y) {
    if (!dragHeld) { Say("pressed 0"); return; }
    SetCursorPos(x, y);
    INPUT[] i = new INPUT[1];
    i[0].type = 0; i[0].mi.dwFlags = 0x0002;          // MOUSEEVENTF_LEFTDOWN
    SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
    Say("pressed 1");
  }

  static IntPtr OnMouse(int code, IntPtr w, IntPtr l) {
    if (code < 0) return CallNextHookEx(hookM, code, w, l);
    try {
      int msg = (int)w.ToInt64();
      MSLL m = (MSLL)Marshal.PtrToStructure(l, typeof(MSLL));
      if ((m.flags & 1) != 0) return CallNextHookEx(hookM, code, w, l);   // injected (ours, or other software): pass on
      if (!captured) {
        if (msg == 0x200 && seams.Length > 0) {
          IntPtr res;
          if (SeamMove(m.pt, m.time, out res)) return res;
        } else if (msg == 0x200) { lastX = m.pt.X; lastY = m.pt.Y; haveLast = true; }
        if (msg == 0x202 && dragHeld) { dragHeld = false; Say("drag up"); }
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

  /** What's on the clipboard, without reading it: "clipinfo <change count> <files> <picture> <text> <private>".
   *  Private: a password manager asked for it to be kept out of clipboard viewers and history. */
  public static string ClipInfo() {
    uint seq = GetClipboardSequenceNumber();
    bool files = IsClipboardFormatAvailable(15);                                      // CF_HDROP
    bool image = IsClipboardFormatAvailable(8) || IsClipboardFormatAvailable(2) || IsClipboardFormatAvailable(17)
      || IsClipboardFormatAvailable(RegisterClipboardFormat("PNG"));                  // DIB, bitmap, DIBV5, PNG
    bool text = IsClipboardFormatAvailable(13);                                       // CF_UNICODETEXT
    bool priv = IsClipboardFormatAvailable(RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"))
      || IsClipboardFormatAvailable(RegisterClipboardFormat("Clipboard Viewer Ignore"));
    uint hist = RegisterClipboardFormat("CanIncludeInClipboardHistory");
    if (!priv && IsClipboardFormatAvailable(hist) && OpenClipboard(IntPtr.Zero)) {
      try {
        IntPtr h = GetClipboardData(hist);
        if (h != IntPtr.Zero) { IntPtr q = GlobalLock(h); if (q != IntPtr.Zero) { if (Marshal.ReadInt32(q) == 0) priv = true; GlobalUnlock(h); } }
      } finally { CloseClipboard(); }
    }
    return "clipinfo " + seq + " " + (files ? 1 : 0) + " " + (image ? 1 : 0) + " " + (text ? 1 : 0) + " " + (priv ? 1 : 0);
  }

  /** Moving the pointer (swapped out in tests). */
  public static Action<int, int> MoveTo = null;
  public static void SetSeams(Seam[] list) { seams = list; haveLast = false; }
  public static bool SeamMove(POINT p, uint t, out IntPtr res) {
    res = IntPtr.Zero;
    bool had = haveLast; int lx = lastX, ly = lastY;
    lastX = p.X; lastY = p.Y; haveLast = true;
    if (!had) return false;
    foreach (Seam s in seams) {
      bool fromM = In(lx, ly, s.mL, s.mT, s.mR, s.mB), fromO = In(lx, ly, s.oL, s.oT, s.oR, s.oB);
      bool toM = In(p.X, p.Y, s.mL, s.mT, s.mR, s.mB), toO = In(p.X, p.Y, s.oL, s.oT, s.oR, s.oB);
      if (fromM && toO) return Cross(s, true, p.X, ly, out res);
      if (fromO && toM) return Cross(s, false, p.X, ly, out res);
      // Pushing against the shared edge where Windows has no screen beside it (the screens' heights don't
      // overlap there): crossing anyway, if the other screen is really there.
      int mEdge = s.oLeft ? s.mL : s.mR - 1, oEdge = s.oLeft ? s.oR - 1 : s.oL;
      bool pastM = fromM && (s.oLeft ? p.X < s.mL : p.X >= s.mR) && p.Y >= s.mT && p.Y < s.mB;
      bool pastO = fromO && (s.oLeft ? p.X >= s.oR : p.X < s.oL) && p.Y >= s.oT && p.Y < s.oB;
      bool atM = fromM && toM && p.X == mEdge && lx == mEdge && Math.Abs(p.Y - ly) <= 2 && (p.Y < s.oT || p.Y >= s.oB);
      bool atO = fromO && toO && p.X == oEdge && lx == oEdge && Math.Abs(p.Y - ly) <= 2 && (p.Y < s.mT || p.Y >= s.mB);
      if (atM || atO) {
        spushes = (t - slastPush < 250) ? spushes + 1 : 1;
        slastPush = t;
        if (spushes >= 3) return Cross(s, atM, int.MinValue, p.Y, out res);
      }
      if (pastM) return Cross(s, true, int.MinValue, p.Y, out res);
      if (pastO) return Cross(s, false, int.MinValue, p.Y, out res);
    }
    return false;
  }

  /** Puts the pointer on the other screen at the matching height (or keeps it at the edge if there's nothing
   *  physically beside it there). x: where it would have landed, or MinValue for just inside the edge. */
  static bool Cross(Seam s, bool fromMain, int x, int y, out IntPtr res) {
    res = new IntPtr(1);
    spushes = 0;
    int nx, ny;
    if (fromMain) {
      double yo = s.a * (y - s.mT) + s.b;
      if (yo < 0 || yo > s.oB - s.oT - 1) { nx = s.oLeft ? s.mL : s.mR - 1; ny = y; }
      else {
        nx = x != int.MinValue && x >= s.oL && x < s.oR ? x : (s.oLeft ? s.oR - 2 : s.oL + 1);
        ny = s.oT + (int)Math.Round(yo);
      }
    } else {
      double ym = (y - s.oT - s.b) / s.a;
      if (ym < 0 || ym > s.mB - s.mT - 1) { nx = s.oLeft ? s.oR - 1 : s.oL; ny = y; }
      else {
        nx = x != int.MinValue && x >= s.mL && x < s.mR ? x : (s.oLeft ? s.mL + 1 : s.mR - 2);
        ny = s.mT + (int)Math.Round(ym);
      }
    }
    if (MoveTo != null) MoveTo(nx, ny); else SetCursorPos(nx, ny);
    lastX = nx; lastY = ny;
    return true;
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
        else if (p[0] == "seams") {
          // seams <count>, then per seam: a b mL mT mR mB oL oT oR oB
          int n = int.Parse(p[1]);
          var list = new System.Collections.Generic.List<Seam>();
          var inv = System.Globalization.CultureInfo.InvariantCulture;
          for (int i = 0; i < n && 2 + i * 10 + 9 < p.Length; i++) {
            int o = 2 + i * 10;
            Seam s = new Seam();
            s.a = double.Parse(p[o], inv); s.b = double.Parse(p[o + 1], inv);
            s.mL = int.Parse(p[o + 2]); s.mT = int.Parse(p[o + 3]); s.mR = int.Parse(p[o + 4]); s.mB = int.Parse(p[o + 5]);
            s.oL = int.Parse(p[o + 6]); s.oT = int.Parse(p[o + 7]); s.oR = int.Parse(p[o + 8]); s.oB = int.Parse(p[o + 9]);
            s.oLeft = s.oR <= s.mL;
            if (s.a > 0.2 && s.a < 5) list.Add(s);
          }
          seams = list.ToArray();
        }
        else if (p[0] == "clipinfo") Say(ClipInfo());
        else if (p[0] == "press" && p.Length >= 3) Press(int.Parse(p[1]), int.Parse(p[2]));
        else if (p[0] == "held") Say("held " + (dragHeld ? 1 : 0));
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
    this.last = { zone: '', arm: '', seams: '' };
  }

  start() {
    if ((process.platform !== 'win32' && process.platform !== 'linux') || this.on_) return;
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
  /** Seams between monitors: [{ a, b, main: rect, other: rect }] in real pixels. */
  seams(list) {
    const parts = ['seams', list.length];
    list.forEach(function (x) {
      const r = function (q) { return [q.x, q.y, q.x + q.width, q.y + q.height]; };
      parts.push(x.a.toFixed(5), x.b.toFixed(3)); parts.push.apply(parts, r(x.main).concat(r(x.other)));
    });
    const l = parts.join(' ');
    this.last.seams = l;
    this.send(l);
  }
  /** Presses the left button at (x, y) (real pixels) if it's still held from a drag off the phone. Resolves true if it did. */
  press(x, y) {
    return new Promise((resolve) => {
      if (!this.child) { resolve(false); return; }
      const on = (l) => { if (l.indexOf('pressed ') !== 0) return; clearTimeout(t); this.removeListener('line', on); resolve(l === 'pressed 1'); };
      const t = setTimeout(() => { this.removeListener('line', on); resolve(false); }, 1500);
      this.on('line', on);
      this.send('press ' + Math.round(x) + ' ' + Math.round(y));
    });
  }
  /** What's on the PC's clipboard (see ClipInfo), or null if the helper doesn't answer. */
  clipInfo() {
    return new Promise((resolve) => {
      if (!this.child) { resolve(null); return; }
      const on = (l) => {
        if (l.indexOf('clipinfo ') !== 0) return;
        clearTimeout(t);
        this.removeListener('line', on);
        const n = l.split(' ').slice(1).map(Number);
        resolve({ seq: n[0], files: n[1] === 1, image: n[2] === 1, text: n[3] === 1, private: n[4] === 1 });
      };
      const t = setTimeout(() => { this.removeListener('line', on); resolve(null); }, 1500);
      this.on('line', on);
      this.send('clipinfo');
    });
  }
  alive() { this.send('alive'); }
  leave() { this.send('leave'); }

  _spawn() {
    if (!this.on_) return;
    let c;
    try {
      // Linux (X11): the same lines in and out, from phonemouse-x11.py beside this file
      c = process.platform === 'linux'
        ? spawn('python3', [path.join(__dirname, 'phonemouse-x11.py'), String(process.pid)], { stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptFile(this.dir), '-Owner', String(process.pid)],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { this.log('phone mouse: ' + e.message); return; }
    this.child = c;
    c.stdin.on('error', () => { });
    this.buf = '';
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => {
      this.buf += d;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        if (line === 'ready') { this.fails = 0; if (this.last.zone) this.send(this.last.zone); if (this.last.arm) this.send(this.last.arm); if (this.last.seams) this.send(this.last.seams); }
        if (line === 'nohook') this.log('phone mouse: ' + (process.platform === 'linux' ? 'couldn\'t watch the mouse (it needs an X11 session and python3-xlib)' : 'Windows wouldn\'t let Focus watch the mouse'));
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
