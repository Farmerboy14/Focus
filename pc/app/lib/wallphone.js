'use strict';
// The photo wall on the phone: the PC sends the wall's photos to the Focus on the phone beside it (over adb, the
// same way as the music player's covers), which pins them up on a wall of its own (swipe left on its home screen).
// Phone names are "NN_name~version.jpg": the order, and the PC file's version, so nothing goes over twice and a
// changed photo goes again. Photos go in true colours and phone-sized; anything gone from the PC goes from the phone.
const path = require('path');

const AUTH = 'content://com.caleb.focus.media';

function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

/** The phone's name for the i-th wall photo. */
function phoneName(i, id, v) {
  const base = String(id).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'photo';
  return String(i).padStart(2, '0') + '_' + base + '~' + (Math.floor(Number(v) || 0) % 1e15) + '.jpg';
}

/**
 * o: { run(args, opts), serial() -> {serial}|{error}, live() -> bool, files() -> [{id, v}], dir, convert(file) -> Buffer|null, log }
 */
function makeWallPhone(o) {
  let busy = false, lastKey = '', lastAt = 0, oldPhone = 0;

  async function sync(force) {
    if (busy || !o.live()) return 'not-live';
    const files = o.files().slice(0, 40);
    const want = files.map(function (f, i) { return phoneName(i, f.id, f.v); });
    const s = await o.serial();
    if (!s || s.error) return 'no-phone';
    const key = s.serial + '|' + want.join('|');
    // the same photos already went to this phone: only look again now and then (in case its app was reinstalled)
    if (!force && key === lastKey && Date.now() - lastAt < 10 * 60000) return 'same';
    if (!force && oldPhone && Date.now() - oldPhone < 30 * 60000) return 'old-phone';
    busy = true;
    try {
      const r = await o.run(['-s', s.serial, 'exec-out', 'content read --uri ' + AUTH + '/wall.txt'], { ms: 10000 });
      const said = r.out.toString('utf8');
      if (r.code !== 0 || /Exception|Error|not found/i.test(said + r.err)) {
        if (!oldPhone) o.log('wall: the phone\'s Focus has no photo wall yet (update it to 1.11)');
        oldPhone = Date.now();
        return 'old-phone';
      }
      oldPhone = 0;
      const have = new Set(said.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean));
      let sent = 0;
      for (let i = 0; i < files.length; i++) {
        if (have.has(want[i])) continue;
        if (!o.live()) return 'not-live';
        const jpg = await o.convert(path.join(o.dir, files[i].id));
        if (!jpg) { o.log('wall: couldn\'t ready ' + files[i].id + ' for the phone'); continue; }
        const w = await o.run(['-s', s.serial, 'exec-in', 'content write --uri ' + q(AUTH + '/wall-' + want[i])], { input: jpg, ms: 60000 });
        if (w.code === 0) sent++;
        else o.log('wall: couldn\'t send ' + files[i].id + ' to the phone: ' + (w.err || w.code));
      }
      await o.run(['-s', s.serial, 'shell', 'content call --uri ' + AUTH + ' --method wall_keep --arg ' + q(want.join('|') || '-')]);
      lastKey = key; lastAt = Date.now();
      if (sent) o.log('wall: sent ' + sent + ' photo' + (sent === 1 ? '' : 's') + ' to the phone');
      return 'synced:' + sent;
    } catch (e) {
      o.log('wall: ' + e.message);
      return 'error';
    } finally { busy = false; }
  }

  return { sync: sync };
}

module.exports = { makeWallPhone, phoneName };
