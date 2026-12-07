// The little always-on-top widget: mini dial, block, time left, what's next. Drag to move; click and it grows into your phone.
(function () {
  'use strict';
  const api = window.focusApp;
  const S = window.FocusSchedule;
  const U = window.FocusUI;
  const w = document.getElementById('w');
  const dial = U.Dial(document.getElementById('dial'), { mini: true, glint: false });
  let st = null, key = '', wallAt = -1;

  /** The accent colour of your wallpaper. */
  function useWall() {
    const at = st.settings ? st.settings.themePhotoAt || 0 : 0;
    if (at === wallAt) return;
    wallAt = at;
    api.invoke('theme:photo').then(function (url) {
      if (!url) { window.FocusPalette.clear(); dial.refresh(); return; }
      const img = new Image();
      img.src = url;
      return img.decode().then(function () { window.FocusPalette.apply(window.FocusPalette.fromImage(img)); dial.refresh(); });
    }).catch(function () { });
  }

  function render(animate) {
    if (!st) return;
    const t = Date.now();
    const cur = st.cur;
    const god = cur.preset === 'god';
    const left = S.minutesLeft(cur, t), len = S.lengthMin(cur);
    w.classList.toggle('gold', god);
    useWall();
    dial.setGold(god);
    const k = cur.title + cur.start;
    dial.set(left / len, animate || k !== key);
    key = k;
    document.getElementById('title').textContent = cur.index < 0 ? 'Open time' : cur.title;
    const note = document.getElementById('note');
    note.textContent = cur.note || '';
    note.title = cur.note || '';
    note.classList.toggle('hidden', !cur.note);
    document.getElementById('left').textContent = S.hm(left);
    const n = st.upcoming[0];
    if (!(hold && Date.now() < hold)) document.getElementById('next').textContent = (st.paused ? 'PAUSED · ' : '') + (n ? ('NEXT ' + S.clock(n.start) + ' · ' + n.title).toUpperCase() : ('UNTIL ' + S.clock(cur.end)));
  }

  api.on('state', function (s) { st = s; render(false); });
  api.invoke('state:get').then(function (s) { st = s; U.stagger(document.body); render(true); });
  setInterval(function () {
    if (!st) return;
    if (Date.now() >= st.cur.end) api.invoke('state:get').then(function (s) { st = s; render(true); });
    else render(false);
  }, 15000);

  // Drag to move; a click without moving opens the phone panel.
  let down = null;
  w.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    down = { sx: e.screenX, sy: e.screenY, wx: window.screenX, wy: window.screenY, moved: false };
    w.classList.add('press');
  });
  window.addEventListener('mousemove', function (e) {
    if (!down) return;
    const dx = e.screenX - down.sx, dy = e.screenY - down.sy;
    if (!down.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    down.moved = true;
    w.classList.remove('press');
    api.invoke('widget:move', { x: down.wx + dx, y: down.wy + dy });
  });
  window.addEventListener('mouseup', function (e) {
    if (!down) return;
    const d = down;
    down = null;
    w.classList.remove('press');
    if (d.moved) api.invoke('widget:move', { x: d.wx + e.screenX - d.sx, y: d.wy + e.screenY - d.sy, done: true });
    else api.invoke('widget:open');
  });
  w.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') api.invoke('widget:open'); });

  // Files dropped on the widget go to the phone's Download folder.
  let hold = 0;
  function say(t, ms) {
    const n = document.getElementById('next');
    hold = Date.now() + (ms || 600000);
    n.textContent = t;
    if (ms) setTimeout(function () { if (Date.now() >= hold) { hold = 0; if (st) render(false); } }, ms);
  }
  function isFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
  document.addEventListener('dragover', function (e) { if (!isFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; w.classList.add('dropping'); });
  document.addEventListener('dragleave', function () { w.classList.remove('dropping'); });
  document.addEventListener('drop', function (e) {
    e.preventDefault();
    w.classList.remove('dropping');
    const paths = api.pathsOf(e.dataTransfer.files);
    if (!paths.length) return;
    say('SENDING ' + paths.length + (paths.length === 1 ? ' FILE' : ' FILES') + ' TO YOUR PHONE…');
    api.invoke('phone:push', paths).then(function (r) {
      if (!r || r.error) { say(((r && r.error) || 'Couldn\u2019t send that.').toUpperCase(), 8000); return; }
      say('SENT ' + r.sent.length + ' TO YOUR PHONE\u2019S DOWNLOADS' + (r.failed.length ? ' · ' + r.failed.length + ' FAILED' : ''), 6000);
    });
  });
})();
