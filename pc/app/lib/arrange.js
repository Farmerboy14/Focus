'use strict';
// Where Windows has each screen in its arrangement (Settings > Display), and moving one: the same as dragging it
// there, only to the exact pixel. Used by the "Line up your screens" calibration so the mouse crosses from one
// monitor to the next in a straight line.
//   powershell -File focus-arrange.ps1 list           -> "name|x|y|w|h|primary" per screen (real pixels)
//   powershell -File focus-arrange.ps1 move <name> x y -> "ok" or "fail <code>"
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = String.raw`
param([string]$Cmd, [string]$Name, [int]$X, [int]$Y)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FocusArrange {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DISPLAY_DEVICE {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra; public int dmFields;
    public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation; public int dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight;
    public int dmDisplayFlags; public int dmDisplayFrequency; public int dmICMMethod; public int dmICMIntent; public int dmMediaType;
    public int dmDitherType; public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevices(string dev, int i, ref DISPLAY_DEVICE d, int flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string dev, ref DEVMODE dm, IntPtr hwnd, int flags, IntPtr param);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string dev, IntPtr dm, IntPtr hwnd, int flags, IntPtr param);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);

  static DEVMODE Current(string name) {
    DEVMODE dm = new DEVMODE();
    dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    EnumDisplaySettings(name, -1, ref dm);   // ENUM_CURRENT_SETTINGS
    return dm;
  }

  public static void List() {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    for (int i = 0; i < 32; i++) {
      DISPLAY_DEVICE d = new DISPLAY_DEVICE();
      d.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
      if (!EnumDisplayDevices(null, i, ref d, 0)) break;
      if ((d.StateFlags & 1) == 0) continue;   // not part of the desktop
      DEVMODE dm = Current(d.DeviceName);
      Console.WriteLine(d.DeviceName + "|" + dm.dmPositionX + "|" + dm.dmPositionY + "|" + dm.dmPelsWidth + "|" + dm.dmPelsHeight + "|" + ((d.StateFlags & 4) != 0 ? 1 : 0));
    }
  }

  public static void Move(string name, int x, int y) {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    DEVMODE dm = Current(name);
    dm.dmFields = 0x20;                        // DM_POSITION
    dm.dmPositionX = x; dm.dmPositionY = y;
    int r = ChangeDisplaySettingsEx(name, ref dm, IntPtr.Zero, 0x10000001, IntPtr.Zero);   // CDS_UPDATEREGISTRY | CDS_NORESET
    if (r != 0) { Console.WriteLine("fail " + r); return; }
    r = ChangeDisplaySettingsEx(null, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero);
    Console.WriteLine(r == 0 ? "ok" : "fail " + r);
  }
}
"@
if ($Cmd -eq 'move') { [FocusArrange]::Move($Name, $X, $Y) } else { [FocusArrange]::List() }
`;

function scriptFile(dir) {
  const d = dir || os.tmpdir();
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, 'focus-arrange.ps1');
  const body = '﻿' + SCRIPT;
  let same = false;
  try { same = fs.readFileSync(f, 'utf8') === body; } catch (e) { }
  if (!same) fs.writeFileSync(f, body, 'utf8');
  return f;
}

function parseList(out) {
  return String(out || '').split(/\r?\n/).map(function (l) {
    const p = l.trim().split('|');
    if (p.length < 6 || !p[0]) return null;
    const n = p.slice(1).map(Number);
    if (n.some(function (v) { return !Number.isFinite(v); }) || n[2] <= 0 || n[3] <= 0) return null;
    return { name: p[0], x: n[0], y: n[1], width: n[2], height: n[3], primary: n[4] === 1 };
  }).filter(Boolean);
}

function makeArrange(dir, log) {
  function run(args) {
    return new Promise(function (resolve) {
      if (process.platform !== 'win32') { resolve(''); return; }
      let out = '', c;
      try {
        c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptFile(dir)].concat(args), { windowsHide: true });
      } catch (e) { resolve(''); return; }
      const t = setTimeout(function () { try { c.kill(); } catch (e) { } }, 20000);
      c.stdout.on('data', function (d) { out += d; });
      c.on('error', function () { });
      c.on('exit', function () { clearTimeout(t); resolve(out); });
    });
  }
  return {
    list: function () { return run(['list']).then(parseList); },
    move: function (name, x, y) {
      if (!/^\\\\\.\\DISPLAY\d+$/.test(name)) return Promise.resolve(false);
      return run(['move', name, String(Math.round(x)), String(Math.round(y))]).then(function (out) {
        const ok = /^ok/m.test(out);
        if (log) log('screens: moved ' + name + ' to ' + Math.round(x) + ',' + Math.round(y) + (ok ? '' : ' - Windows said ' + out.trim()));
        return ok;
      });
    }
  };
}

module.exports = { makeArrange, parseList, SCRIPT, scriptFile };
