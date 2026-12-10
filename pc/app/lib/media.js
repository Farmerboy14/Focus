'use strict';
// What YouTube Music is playing on this PC, and its controls, through Windows' own "now playing" sessions (the
// ones behind the media controls on the volume pop-up). A small PowerShell helper stays running:
//   it writes a JSON line whenever the song, play/pause or position changes:
//     {"title","artist","album","playing","position","duration","app","art":"<file>"|""}  or  {"none":true}
//   and once in a while {"sessions":[<every app with a session>]} so the log shows what it can see;
//   it takes commands on its input: toggle, play, pause, next, prev, seek <ms>.
// Only YouTube Music counts: its installed app (Chrome or Edge, app id cinhimbnkkaeohfgghhklpknlkffjgod), a
// desktop YouTube Music app, or Focus's own YouTube Music window.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Chrome shortens the app id in its Windows name: Chrome._crx_cinhiknlkffjgod.UserData.Profile1
const MATCH = 'cinhi(mbnkkaeohfgghhklp)?knlkffjgod|youtube.?music|music\\.youtube|com\\.caleb\\.focus';

const SCRIPT = String.raw`
param([string]$ArtDir, [string]$Match)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
function Say([string]$s) { [Console]::Out.WriteLine($s); [Console]::Out.Flush() }

# WinRT's async calls, waited on from PowerShell
$asTaskOp = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1' })[0]
function Await($op, [Type]$t) {
  $task = $asTaskOp.MakeGenericMethod($t).Invoke($null, @($op))
  if ($task.Wait(5000)) { return $task.Result }
  return $null
}

[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$Mgr = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$Props = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$Stream = [Windows.Storage.Streams.IRandomAccessStreamWithContentType]
$mgr = Await ($Mgr::RequestAsync()) $Mgr
if (-not $mgr) { Say '{"error":"no media sessions"}'; exit 2 }

function Pick {
  foreach ($s in $mgr.GetSessions()) { if ($s.SourceAppUserModelId -match $Match) { return $s } }
  return $null
}

function SaveArt($props, [string]$file) {
  if (-not $props -or -not $props.Thumbnail) { return 'no thumbnail yet' }
  try {
    $ras = Await ($props.Thumbnail.OpenReadAsync()) $Stream
    if (-not $ras) { return 'could not open the thumbnail' }
    $ms = New-Object IO.MemoryStream
    try {
      # .NET's bridge from a Windows stream (PowerShell can't call the stream's own methods on the object it gets)
      $in = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead([Windows.Storage.Streams.IInputStream]$ras)
      $in.CopyTo($ms); $in.Dispose()
    } catch {
      # or a DataReader straight on it, read until it ends
      $reader = New-Object Windows.Storage.Streams.DataReader([Windows.Storage.Streams.IInputStream]$ras)
      do {
        $n = [uint32](Await ($reader.LoadAsync([uint32]65536)) ([uint32]))
        if ($n -gt 0) { $buf = New-Object byte[] $n; $reader.ReadBytes($buf); $ms.Write($buf, 0, $n) }
      } while ($n -gt 0 -and $ms.Length -lt 8000000)
      $reader.Dispose()
    }
    if ($ms.Length -lt 64) { return "empty thumbnail ($($ms.Length) bytes)" }
    [IO.File]::WriteAllBytes($file, $ms.ToArray())
    return ''
  } catch { return "$($_.Exception.Message)" }
}

function Act([string]$line) {
  if ($line -match '^meter ([01])$') { if ($meterOk) { [FocusMeter]::Set($matches[1] -eq '1') }; return }
  $s = Pick
  if (-not $s) { return }
  if ($line -eq 'toggle') { [void](Await ($s.TryTogglePlayPauseAsync()) ([bool])) }
  elseif ($line -eq 'play') { [void](Await ($s.TryPlayAsync()) ([bool])) }
  elseif ($line -eq 'pause') { [void](Await ($s.TryPauseAsync()) ([bool])) }
  elseif ($line -eq 'next') { [void](Await ($s.TrySkipNextAsync()) ([bool])) }
  elseif ($line -eq 'prev') { [void](Await ($s.TrySkipPreviousAsync()) ([bool])) }
  elseif ($line -match '^seek (\d+)$') { [void](Await ($s.TryChangePlaybackPositionAsync([long]$matches[1] * 10000)) ([bool])) }
}

# The visualizer's levels: Windows' own volume meter for the speakers (what the level bars in Sound settings show).
# Only read, never captured, so it can't change how anything sounds. Sent as "lv <left> <right>" (0-1000) about 30
# times a second while turned on ("meter 1" / "meter 0").
try {
  Add-Type -TypeDefinition @"
using System;
using System.Threading;
using System.Runtime.InteropServices;
public static class FocusMeter {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { [PreserveSig] int EnumAudioEndpoints(int f, int m, out IntPtr d); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev); }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
  [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioMeterInformation { [PreserveSig] int GetPeakValue(out float p); [PreserveSig] int GetMeteringChannelCount(out int n);
    [PreserveSig] int GetChannelsPeakValues(int n, [Out, MarshalAs(UnmanagedType.LPArray)] float[] p); }
  static volatile bool on;
  static Thread t;
  public static void Set(bool v) {
    on = v;
    if (v && (t == null || !t.IsAlive)) { t = new Thread(Run); t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start(); }
  }
  static IAudioMeterInformation Meter() {
    try {
      var e = (IMMDeviceEnumerator)new MMDeviceEnumerator();
      IMMDevice d;
      if (e.GetDefaultAudioEndpoint(0, 1, out d) != 0 || d == null) return null;   // speakers, multimedia
      Guid iid = typeof(IAudioMeterInformation).GUID;
      object o;
      if (d.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) return null;              // CLSCTX_ALL
      return (IAudioMeterInformation)o;
    } catch (Exception) { return null; }
  }
  static void Run() {
    IAudioMeterInformation m = null;
    int n = 0;
    float[] p = new float[2];
    while (on) {
      if (m == null || n++ % 90 == 0) m = Meter();   // look again every few seconds (the default speakers can change)
      float l = 0, r = 0;
      if (m != null) {
        int c;
        if (m.GetMeteringChannelCount(out c) == 0 && c >= 2 && m.GetChannelsPeakValues(2, p) == 0) { l = p[0]; r = p[1]; }
        else { float v; if (m.GetPeakValue(out v) == 0) { l = v; r = v; } }
      }
      Console.Out.WriteLine("lv " + (int)(l * 1000) + " " + (int)(r * 1000));
      Thread.Sleep(33);
    }
  }
}
"@
  $meterOk = $true
} catch { $meterOk = $false; Say (@{ error = "no volume meter: $($_.Exception.Message)" } | ConvertTo-Json -Compress) }

# Commands come in on stdin, read in the background (Console.In would block the loop).
$reader = New-Object IO.StreamReader([Console]::OpenStandardInput())
$pending = $reader.ReadLineAsync()
$lastOut = ''; $lastSong = ''; $lastList = ''; $artNo = 0; $art = ''; $artTries = 0; $tick = 0

while ($true) {
  while ($pending.IsCompleted) {
    $line = $pending.Result
    if ($line -eq $null) { exit 0 }
    $pending = $reader.ReadLineAsync()
    try { Act $line.Trim() } catch { }
  }
  try {
    if ($tick % 20 -eq 0) {
      $ids = @($mgr.GetSessions() | ForEach-Object { $_.SourceAppUserModelId })
      $list = ($ids -join '|')
      if ($list -ne $lastList) { $lastList = $list; Say (@{ sessions = $ids } | ConvertTo-Json -Compress) }
    }
    $s = Pick
    if (-not $s) { $o = '{"none":true}' }
    else {
      $p = Await ($s.TryGetMediaPropertiesAsync()) $Props
      $info = $s.GetPlaybackInfo()
      $tl = $s.GetTimelineProperties()
      $playing = ([int]$info.PlaybackStatus -eq 4)
      $pos = $tl.Position.TotalMilliseconds
      if ($playing -and $tl.LastUpdatedTime.Year -gt 2000) { $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalMilliseconds }
      $dur = $tl.EndTime.TotalMilliseconds
      $song = "$($p.Title)|$($p.Artist)|$($p.AlbumTitle)"
      if ($song -ne $lastSong) { $lastSong = $song; $art = ''; $artTries = 0; $artNo++ }
      # the cover often arrives a moment after the title: keep trying for about 8 seconds
      if ($art -eq '' -and $artTries -lt 16 -and $p.Title) {
        $artTries++
        $f = Join-Path $ArtDir ('pc-art-' + $artNo + '.img')
        $why = SaveArt $p $f
        if ($why -eq '') {
          $art = $f
          Get-ChildItem $ArtDir -Filter 'pc-art-*.img' | Where-Object { $_.FullName -ne $art } | Remove-Item -ErrorAction SilentlyContinue
        } elseif ($artTries -eq 16) { Say (@{ artError = $why } | ConvertTo-Json -Compress) }
      }
      $o = (@{ title = "$($p.Title)"; artist = "$($p.Artist)"; album = "$($p.AlbumTitle)"; playing = $playing;
               position = [long][Math]::Max(0, $pos); duration = [long][Math]::Max(0, $dur);
               app = "$($s.SourceAppUserModelId)"; art = $art } | ConvertTo-Json -Compress)
    }
    # the position moves every second while playing; say so at most once a second
    if ($o -ne $lastOut) { $lastOut = $o; Say $o }
  } catch { Say ('{"error":' + (ConvertTo-Json "$($_.Exception.Message)") + '}') ; Start-Sleep -Seconds 2 }
  $tick++
  Start-Sleep -Milliseconds 500
}
`;

function scriptFile(dir) {
  const d = dir || os.tmpdir();
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, 'focus-media.ps1');
  const body = '﻿' + SCRIPT;
  let same = false;
  try { same = fs.readFileSync(f, 'utf8') === body; } catch (e) { }
  if (!same) fs.writeFileSync(f, body, 'utf8');
  return f;
}

/** Turns one of the helper's lines into what the player shows (null: not a playback line). */
function parseLine(line) {
  let j;
  try { j = JSON.parse(line); } catch (e) { return null; }
  if (!j || typeof j !== 'object') return null;
  if (j.sessions || j.error || j.artError) return { meta: j };
  if (j.none) return { now: null };
  if (!j.title) return { now: null };
  return {
    now: {
      device: 'pc', title: String(j.title), artist: String(j.artist || ''), album: String(j.album || ''), playing: !!j.playing,
      position: Math.max(0, Number(j.position) || 0), duration: Math.max(0, Number(j.duration) || 0), app: String(j.app || ''),
      artFile: String(j.art || ''), at: Date.now()
    }
  };
}

/** The helper, kept running (restarted if it stops). Events: 'now' (state or null), 'meta' (sessions / errors). */
class PcMedia extends EventEmitter {
  constructor(log, dir) {
    super();
    this.log = log || function () { };
    this.dir = dir;
    this.artDir = path.join(dir || os.tmpdir(), 'music-art');
    this.child = null;
    this.on_ = false;
    this.buf = '';
    this.fails = 0;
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
    if (c) { try { c.stdin.end(); } catch (e) { } setTimeout(function () { try { c.kill(); } catch (e) { } }, 800); }
  }
  /** toggle, play, pause, next, prev, or seek:<ms> */
  do(cmd) {
    const m = /^seek:(\d+)$/.exec(cmd);
    const line = m ? 'seek ' + m[1] : (['toggle', 'play', 'pause', 'next', 'prev'].indexOf(cmd) >= 0 ? cmd : null);
    if (line && this.child) { try { this.child.stdin.write(line + '\n'); } catch (e) { } }
  }
  /** The volume meter for the visualizer, on or off. */
  meter(on) {
    this.meterOn = !!on;
    if (this.child) { try { this.child.stdin.write('meter ' + (on ? 1 : 0) + '\n'); } catch (e) { } }
  }
  _spawn() {
    if (!this.on_) return;
    fs.mkdirSync(this.artDir, { recursive: true });
    let c;
    try {
      c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptFile(this.dir), this.artDir, MATCH], { windowsHide: true });
    } catch (e) { this.log('music: couldn\'t start the helper: ' + e.message); return; }
    this.child = c;
    c.stdin.on('error', () => { });
    this.buf = '';
    const started = Date.now();
    if (this.meterOn) setTimeout(() => this.meter(true), 3000);
    c.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        if (line.charCodeAt(0) === 108 && line.indexOf('lv ') === 0) {   // "lv L R": the volume meter
          const p = line.split(' ');
          this.emit('level', Math.max(0, Math.min(1, Number(p[1]) / 1000)), Math.max(0, Math.min(1, Number(p[2]) / 1000)));
          continue;
        }
        const r = parseLine(line);
        if (!r) continue;
        if (r.meta) { this.emit('meta', r.meta); continue; }
        this.fails = 0;
        this.emit('now', r.now);
      }
    });
    let err = '';
    c.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    c.on('error', () => { });
    c.on('exit', (code) => {
      if (this.child !== c) return;
      this.child = null;
      this.emit('now', null);
      if (!this.on_) return;
      this.fails++;
      if (Date.now() - started < 10000) this.log('music: helper stopped (' + code + ') ' + err.trim().split('\n').slice(-2).join(' '));
      this.again = setTimeout(() => this._spawn(), Math.min(120000, 3000 * this.fails * this.fails));
    });
  }
}

module.exports = { PcMedia, parseLine, scriptFile, SCRIPT, MATCH };
