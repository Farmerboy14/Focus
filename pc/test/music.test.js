'use strict';
// The YouTube Music player: the PC's playback from the Windows helper, the phone's over adb (a pretend phone that
// answers like MediaProvider), controls both ways, and the YouTube Music window's rules.
const assert = require('assert');
const { EventEmitter } = require('events');
const { test, run } = require('./harness');
const { parseLine, SCRIPT, MATCH } = require('../app/lib/media');
const { makeMusic, parsePhone, forPhone } = require('../app/lib/music');
const { findApp, makeYTMusic } = require('../app/lib/ytmusic');
const { sanitize } = require('../app/lib/store');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fs = require('fs'), os = require('os'), path = require('path');
const COVER = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'focus-music-')), 'pc-art-1.img');
fs.writeFileSync(COVER, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));

test('the Windows helper\'s lines', () => {
  const r = parseLine('{"title":"Way Maker","artist":"Leeland","album":"Better Word","playing":true,"position":83000,"duration":301000,"app":"Chrome._crx_cinhimbnkkaeohfgghhklpknlkffjgod","art":"C:\\\\x\\\\pc-art-1.img"}');
  assert.deepStrictEqual([r.now.device, r.now.title, r.now.playing, r.now.position, r.now.artFile], ['pc', 'Way Maker', true, 83000, 'C:\\x\\pc-art-1.img']);
  assert.deepStrictEqual(parseLine('{"none":true}'), { now: null });
  assert.deepStrictEqual(parseLine('{"sessions":["Spotify.exe"]}'), { meta: { sessions: ['Spotify.exe'] } });
  assert.strictEqual(parseLine('not json'), null);
});

test('only YouTube Music counts: its installed app, a desktop app, or Focus\'s own window', () => {
  const re = new RegExp(MATCH);
  ['Chrome._crx_cinhiknlkffjgod.UserData.Profile1', 'Chrome._crx_cinhimbnkkaeohfgghhklpknlkffjgod', 'MSEdge._crx_cinhimbnkkaeohfgghhklpknlkffjgod', 'com.github.th-ch.youtube-music', 'com.caleb.focus.pc']
    .forEach((id) => assert.ok(re.test(id), id));
  ['Spotify.exe', 'Chrome', 'MSEdge', 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic'].forEach((id) => assert.ok(!re.test(id), id));
});

test('the helper script: WinRT awaited properly, stdin read without blocking, every command handled', () => {
  assert.match(SCRIPT, /IAsyncOperation`1/, 'the generic AsTask overload, with its backtick');
  assert.match(SCRIPT, /OpenStandardInput\(\)\)\s*\n\$pending = \$reader\.ReadLineAsync\(\)/, 'a real StreamReader (Console.In.ReadLineAsync blocks)');
  ['TryTogglePlayPauseAsync', 'TryPlayAsync', 'TryPauseAsync', 'TrySkipNextAsync', 'TrySkipPreviousAsync', 'TryChangePlaybackPositionAsync'].forEach((m) => assert.ok(SCRIPT.includes(m), m));
  assert.match(SCRIPT, /\[int\]\$info\.PlaybackStatus -eq 4/, 'Playing is 4');
  assert.match(SCRIPT, /AsStreamForRead\(\[Windows\.Storage\.Streams\.IInputStream\]\$ras\)/, 'covers read through .NET\'s stream bridge');
  assert.ok(!/GetInputStreamAt/.test(SCRIPT), 'not a method PowerShell can\'t see on the stream');
  assert.match(SCRIPT, /\$artTries -lt 16/, 'and tried again while a cover is late');
  assert.deepStrictEqual(parseLine('{"artError":"no thumbnail yet"}'), { meta: { artError: 'no thumbnail yet' } });
  assert.match(SCRIPT, /LoadAsync\(\[uint32\]65536\)/, 'covers read until they end (their Size can read as 0)');
  assert.ok(!/\$ras\.Size/.test(SCRIPT), 'and the size isn\'t trusted');
  assert.match(SCRIPT, /IAudioMeterInformation/, 'the visualizer reads Windows\' volume meter');
  assert.ok(!/IAudioCaptureClient|AUDCLNT_STREAMFLAGS_LOOPBACK/.test(SCRIPT), 'and captures no sound');
});

test('the phone\'s report, and what the PC tells the phone', () => {
  const r = parsePhone('{"allowed":true,"phone":{"title":"Goodness of God","artist":"Bethel","album":"","playing":false,"position":20000,"duration":296000,"artId":"ab12"},"cmds":["next","rm -rf","seek:5000"],"at":1}');
  assert.strictEqual(r.phone.title, 'Goodness of God');
  assert.deepStrictEqual(r.cmds, ['next', 'seek:5000'], 'only real commands');
  assert.strictEqual(parsePhone('{"allowed":false,"cmds":[]}').phone, null);
  assert.strictEqual(parsePhone('<html>'), null);
  assert.strictEqual(parsePhone('{}'), null, 'not a report');
  const j = JSON.parse(forPhone({ title: 'x'.repeat(500), artist: "it's", album: '', playing: true, position: 1234.6, duration: 9, artId: 'id' }));
  assert.strictEqual(j.title.length, 160, 'short enough for a command line');
  assert.strictEqual(j.position, 1235);
  assert.strictEqual(forPhone(null), '{}');
});

function setup(phoneReply) {
  const media = new EventEmitter();
  const did = [];
  const meter = [];
  media.do = (c) => did.push(c); media.start = () => {}; media.stop = () => {}; media.meter = (on) => meter.push(on);
  const calls = [];
  let reply = phoneReply;
  const views = [];
  const m = makeMusic({
    media, serial: async () => ({ serial: '192.168.1.174:5555' }), live: () => true, log: () => {},
    nativeImage: { createFromBuffer: (b) => ({ isEmpty: () => b.length === 0, getSize: () => ({ width: 600, height: 600 }), resize: function () { return this; }, toJPEG: () => Buffer.from('JPEG') }) },
    onChange: (v) => views.push(v),
    run: async (args, opts) => {
      calls.push({ args: args.slice(2).join(' '), input: opts && opts.input });
      const cmd = args.slice(2).join(' ');
      if (/now\.json/.test(cmd)) return typeof reply === 'function' ? reply() : { code: 0, out: Buffer.from(reply) };
      if (/phone-art\.jpg/.test(cmd)) return { code: 0, out: Buffer.alloc(200, 1) };
      return { code: 0, out: Buffer.alloc(0) };
    }
  });
  return { m, media, did, calls, views, meter, set: (r) => { reply = r; } };
}

test('what plays on the PC reaches the phone (with its art), and the phone\'s player can control the PC', async () => {
  const t = setup('{"allowed":true,"cmds":[]}');
  await t.m.poll();
  t.media.emit('now', { device: 'pc', title: 'Way Maker', artist: 'Leeland', album: 'Better Word', playing: true, position: 1000, duration: 301000, artFile: COVER, at: Date.now() });
  await wait(50);
  const v = t.views[t.views.length - 1];
  assert.strictEqual(v.pc.title, 'Way Maker');
  assert.match(v.pc.art, /^data:image\/jpeg;base64,/);
  const art = t.calls.find((c) => /exec-in content write --uri 'content:\/\/com.caleb.focus.media\/pc-art-[0-9a-f]{16}\.jpg'/.test(c.args));
  assert.ok(art && Buffer.isBuffer(art.input), 'the art, as a JPEG');
  const said = t.calls.filter((c) => /content call --uri content:\/\/com.caleb.focus.media --method pc --arg '/.test(c.args));
  assert.ok(said.length >= 1 && /"title":"Way Maker"/.test(said[said.length - 1].args));
  // the phone's player pressed next and then pause
  t.set('{"allowed":true,"cmds":["next","pause"]}');
  await t.m.poll();
  assert.deepStrictEqual(t.did, ['next', 'pause']);
});

test('the phone\'s own playback shows on the PC, and the PC\'s player controls it', async () => {
  const t = setup('{"allowed":true,"phone":{"title":"Goodness of God","artist":"Bethel","album":"","playing":true,"position":20000,"duration":296000,"artId":"ab12"},"cmds":[]}');
  await t.m.poll();
  const v = t.m.view();
  assert.strictEqual(v.phone.title, 'Goodness of God');
  assert.match(v.phone.art, /^data:image\/jpeg;base64,/, 'its art, fetched once');
  await t.m.poll();
  assert.strictEqual(t.calls.filter((c) => /phone-art/.test(c.args)).length, 1, 'not again for the same song');
  assert.strictEqual(await t.m.control({ device: 'phone', cmd: 'toggle' }), true);
  assert.ok(t.calls.some((c) => c.args === "shell content call --uri content://com.caleb.focus.media --method do --arg 'toggle'"));
  assert.strictEqual(await t.m.control({ device: 'phone', cmd: 'reboot' }), false, 'nothing else');
  assert.strictEqual(await t.m.control({ device: 'pc', cmd: 'seek:90000' }), true);
  assert.deepStrictEqual(t.did, ['seek:90000']);
});

test('skipping a song: no blink between songs, and the old cover stays until the new one comes', async () => {
  const t = setup('{"allowed":true,"cmds":[]}');
  const song = (title, artFile) => ({ device: 'pc', title: title, artist: 'A', album: 'B', playing: true, position: 0, duration: 1000, artFile: artFile, at: Date.now() });
  t.media.emit('now', song('One', COVER));
  t.views.length = 0;
  t.media.emit('now', null);                       // Windows between songs
  await wait(300);
  t.media.emit('now', song('Two', ''));            // the next song, its cover not there yet
  assert.ok(t.views.every((v) => v.pc), 'the player never went away');
  assert.match(t.views[t.views.length - 1].pc.art, /^data:image\/jpeg/, 'the last cover meanwhile');
  t.media.emit('now', null);
  await wait(4300);
  assert.strictEqual(t.m.view().pc, null, 'really stopped: gone after a few seconds');
});

test('the volume meter runs only while music plays on this PC', async () => {
  const t = setup('{"allowed":true,"cmds":[]}');
  const song = (playing) => ({ device: 'pc', title: 'One', artist: 'A', album: 'B', playing: playing, position: 0, duration: 1000, artFile: '', at: Date.now() });
  t.media.emit('now', song(true)); t.media.emit('now', song(true));
  t.media.emit('now', song(false));
  t.media.emit('now', song(true));
  assert.deepStrictEqual(t.meter, [true, false, true]);
  t.m.stop();
  assert.deepStrictEqual(t.meter, [true, false, true, false]);
});

test('an older Focus on the phone: noticed, and asked again only now and then', async () => {
  const t = setup(() => ({ code: 1, out: Buffer.from('Error: Could not find provider') }));
  await t.m.poll(); await t.m.poll(); await t.m.poll();
  assert.strictEqual(t.m.view().phoneApp, false);
  t.media.emit('now', { device: 'pc', title: 'Song', artist: '', album: '', playing: true, position: 0, duration: 0, artFile: '', at: Date.now() });
  await wait(30);
  assert.ok(!t.calls.some((c) => /--method pc/.test(c.args)), 'nothing sent to a phone that can\'t take it');
});

test('Open YouTube Music: your installed app, once Windows has shown its name', () => {
  assert.strictEqual(findApp(['Spotify.exe', 'Chrome._crx_cinhiknlkffjgod.UserData.Profile1']), 'Chrome._crx_cinhiknlkffjgod.UserData.Profile1');
  assert.strictEqual(findApp(['Chrome._crx_otherappid.UserData.Profile1', 'com.caleb.focus.pc']), '');
  assert.strictEqual(findApp(['Chrome._crx_cinhiknlkffjgod & calc.exe']), '', 'only a plain app name');
  const settings = {}, opened = [];
  const y = makeYTMusic({ electron: { shell: { openExternal: (u) => opened.push(u) } }, log: () => {}, settings: () => settings, save: () => {} });
  assert.strictEqual(y.open(), 'browser', 'not seen yet: the website');
  assert.deepStrictEqual(opened, ['https://music.youtube.com/']);
  y.seen(['Chrome._crx_cinhiknlkffjgod.UserData.Profile1']);
  assert.strictEqual(settings.ytmApp, 'Chrome._crx_cinhiknlkffjgod.UserData.Profile1');
  assert.strictEqual(sanitize({ settings: { ytmApp: settings.ytmApp } }).settings.ytmApp, settings.ytmApp, 'remembered');
  assert.strictEqual(sanitize({ settings: { ytmApp: 'x" & del *' } }).settings.ytmApp, undefined);
});

test('a fitted photo is remembered (and nonsense dropped)', () => {
  assert.deepStrictEqual(sanitize({ settings: { photoFrame: { at: 5, z: 1.3, cx: 0.7, cy: 0.5 } } }).settings.photoFrame, { at: 5, z: 1.3, cx: 0.7, cy: 0.5 });
  assert.strictEqual(sanitize({ settings: { photoFrame: { at: 5, z: 9, cx: 0.7, cy: 0.5 } } }).settings.photoFrame, undefined);
  assert.strictEqual(sanitize({ settings: { photoFrame: 'x' } }).settings.photoFrame, undefined);
});

run();
