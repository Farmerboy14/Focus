// Your day on the desktop, drawn behind the icons over your wallpaper: the time, the block you're in, what's
// later, today's verse. The same page makes the still picture (?still=1) that becomes the Windows wallpaper
// when the live layer can't attach.
(function () {
  'use strict';
  const api = window.focusApp;
  const S = window.FocusSchedule;
  const B = window.FocusBible;
  const U = window.FocusUI;
  const P = window.FocusPalette;
  const still = /[?&]still=1/.test(location.search);
  const framing = /[?&]framing=1/.test(location.search);   // "Fit your photo": this page, full screen, to drag the photo about
  const bare = /[?&]bare=1/.test(location.search);         // the wall alone, no schedule (the picture under the live layer)
  const $ = function (id) { return document.getElementById(id); };
  const dial = U.Dial($('dial'), { glint: false, weight: 1.7 });
  let st = null, bible = null, bibleDone = false, shownKey = '', drawnSent = false, timer = 0, paused = false, verseRef = null;
  const openNotes = {};

  if (still) document.body.classList.add('still');
  if (framing) document.body.classList.add('framing');
  if (bare) document.body.classList.add('bare');

  // ---------- the photo wall ----------
  // Several photos pinned up beside the schedule instead of one wallpaper (photowall.js). The space they get is
  // everything left of the schedule column (or right of it, with the schedule on the left).
  const Wall = window.FocusWall.mount({
    api: api, board: $('board'), viewer: $('viewer'), wall: $('wall'), still: still || bare,
    free: function () {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const c = document.querySelector('.col').getBoundingClientRect();
      const Wd = window.innerWidth, H = window.innerHeight;
      const top = 2.2 * rem, bottom = H - 4 * rem;   // clear of the taskbar
      return document.body.classList.contains('side-left')
        ? { x: c.right + 3 * rem, y: top, w: Wd - 2.4 * rem - (c.right + 3 * rem), h: bottom - top }
        : { x: 2.4 * rem, y: top, w: c.left - 3 * rem - 2.4 * rem, h: bottom - top };
    },
    onColours: function (canvas) {
      if (!walled) return;
      P.apply(P.fromImage(canvas));
      dial.refresh();
    }
  });
  let walled = false;

  // ---------- the wallpaper ----------
  // Whatever picture you set (in Focus, or in Windows' own settings) fills the screen as it is; its colours set the
  // accent, and how bright each side is sets how much shade goes under the text.
  // How it sits on the screen ("Fit your photo"): zoom z (1 = just covers the screen), and which point of the photo
  // (cx, cy, as fractions of it) is at the middle of the screen. Saved per photo; a new photo starts centred.
  let wallAt = -1, wallReady = false, wallSize = null, frame = { z: 1, cx: 0.5, cy: 0.5 }, frameSet = false;
  function savedFrame() {
    const f = st && st.settings && st.settings.photoFrame;
    return f && f.at === (st.settings.themePhotoAt || 0) ? { z: f.z, cx: f.cx, cy: f.cy } : { z: 1, cx: 0.5, cy: 0.5 };
  }
  /** Places the photo for `frame`; keeps it covering the screen (pulling cx/cy back if it would leave a gap). */
  function layoutWall() {
    const w = $('wall');
    if (!wallSize) { w.style.backgroundSize = ''; w.style.backgroundPosition = ''; return; }
    const W = window.innerWidth, H = window.innerHeight;
    const base = Math.max(W / wallSize.w, H / wallSize.h);
    const z = Math.max(1, Math.min(3, frame.z || 1));
    const sw = wallSize.w * base * z, sh = wallSize.h * base * z;
    const left = Math.min(0, Math.max(W - sw, W / 2 - frame.cx * sw));
    const top = Math.min(0, Math.max(H - sh, H / 2 - frame.cy * sh));
    frame = { z: z, cx: (W / 2 - left) / sw, cy: (H / 2 - top) / sh };
    w.style.backgroundSize = sw.toFixed(1) + 'px ' + sh.toFixed(1) + 'px';
    w.style.backgroundPosition = left.toFixed(1) + 'px ' + top.toFixed(1) + 'px';
    return { left: left, top: top, sw: sw, sh: sh };
  }
  window.addEventListener('resize', layoutWall);
  function applyWall() {
    const on = !!(st && st.wall && st.wall.on) && !framing;
    if (on !== walled) {
      walled = on;
      document.body.classList.toggle('walled', on);
      wallAt = -1;
      if (on) { $('wall').style.backgroundImage = ''; wallSize = null; }
    }
    if (walled) {
      Wall.sync(st.wall);
      if (!wallReady) Wall.ready().then(function () { wallReady = true; maybeDrawn(); });
      return;
    }
    Wall.sync(null);
    const at = st && st.settings ? st.settings.themePhotoAt || 0 : 0;
    if (at === wallAt) return;
    wallAt = at;
    wallReady = false;
    api.invoke('theme:photo').then(function (url) {
      if (!url) { $('wall').style.backgroundImage = ''; wallSize = null; layoutWall(); P.clear(); dial.refresh(); wallReady = true; maybeDrawn(); return; }
      const img = new Image();
      img.src = url;
      return img.decode().then(function () {
        $('wall').style.backgroundImage = 'url("' + url + '")';
        wallSize = { w: img.naturalWidth, h: img.naturalHeight };
        if (!framing || !frameSet) { frame = savedFrame(); frameSet = true; }
        layoutWall();
        P.apply(P.fromImage(img));
        dial.refresh();
      }).catch(function () { }).then(function () { wallReady = true; maybeDrawn(); });
    }).catch(function () { wallReady = true; maybeDrawn(); });
  }

  // Covered by a full-screen window, asleep, or locked: nothing animates anyway; catch up when shown again.
  api.on('desk:pause', function (p) {
    paused = !!p;
    document.body.classList.toggle('paused', paused);
    if (paused) Wall.close();
    if (!paused && !still) render();
  });

  // ---------- things you can click ----------

  $('card').addEventListener('click', function () { api.invoke('desk:action', { what: 'home' }); });
  $('actions').addEventListener('click', function (e) {
    const b = e.target.closest('[data-act]');
    if (b) api.invoke('desk:action', { what: b.dataset.act });
  });
  $('verseBox').addEventListener('click', function () {
    if (verseRef) api.invoke('desk:action', { what: 'bible', book: verseRef.book, chapter: verseRef.chapter });
  });
  $('later').addEventListener('click', function (e) {
    const r = e.target.closest('.row[data-k]');
    if (!r) return;
    openNotes[r.dataset.k] = !openNotes[r.dataset.k];
    r.classList.toggle('open', !!openNotes[r.dataset.k]);
  });

  // ---------- "Fit your photo" ----------
  // Drag the photo to move it, scroll to zoom (about the pointer), so no one's face is behind the schedule.
  if (framing) {
    let drag = null;
    document.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || e.target.closest('#frameCard')) return;
      drag = { x: e.clientX, y: e.clientY };
      document.body.classList.add('dragging');
    });
    document.addEventListener('mousemove', function (e) {
      if (!drag || !wallSize) return;
      const L = layoutWall();
      frame.cx -= (e.clientX - drag.x) / L.sw;
      frame.cy -= (e.clientY - drag.y) / L.sh;
      drag = { x: e.clientX, y: e.clientY };
      layoutWall();
    });
    document.addEventListener('mouseup', function () { drag = null; document.body.classList.remove('dragging'); });
    document.addEventListener('wheel', function (e) {
      if (!wallSize || e.target.closest('#frameCard')) return;
      e.preventDefault();
      const L = layoutWall();
      // the point of the photo under the pointer stays under it
      const u = (e.clientX - L.left) / L.sw, v = (e.clientY - L.top) / L.sh;
      const z = Math.max(1, Math.min(3, frame.z * Math.pow(1.0015, -e.deltaY)));
      const W = window.innerWidth, H = window.innerHeight;
      const base = Math.max(W / wallSize.w, H / wallSize.h);
      const sw = wallSize.w * base * z, sh = wallSize.h * base * z;
      frame = { z: z, cx: (W / 2 - (e.clientX - u * sw)) / sw, cy: (H / 2 - (e.clientY - v * sh)) / sh };
      layoutWall();
    }, { passive: false });
    $('frameDone').addEventListener('click', function () { api.invoke('frame:save', { z: frame.z, cx: frame.cx, cy: frame.cy }); });
    $('frameReset').addEventListener('click', function () { frame = { z: 1, cx: 0.5, cy: 0.5 }; layoutWall(); });
    $('frameCancel').addEventListener('click', function () { api.invoke('frame:close'); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') api.invoke('frame:close');
      if (e.key === 'Enter') api.invoke('frame:save', { z: frame.z, cx: frame.cx, cy: frame.cy });
    });
  }

  function maybeDrawn() {
    if (drawnSent || !st) return;
    if (still && !(bibleDone && wallReady)) return;
    drawnSent = true;
    document.fonts.ready.then(function () { requestAnimationFrame(function () { requestAnimationFrame(function () { api.invoke('desk:drawn'); }); }); });
  }

  function now() { return still && st ? st.now : Date.now(); }
  function upper(s) { return String(s).toUpperCase(); }
  function presetName(id) { return (st.sched.names && st.sched.names[id]) || id; }

  function render() {
    if (!st) return;
    const t = now();
    const cur = S.current(st.sched, t);
    const god = cur.preset === 'god';
    const d = new Date(t);
    document.body.classList.toggle('gold', god);
    const onLeft = st.settings && st.settings.deskSide === 'left';
    if (onLeft !== document.body.classList.contains('side-left')) { document.body.classList.toggle('side-left', onLeft); Wall.relayout(); }
    applyWall();
    if (!framing && wallSize && !walled) {
      const f = savedFrame();
      if (f.z !== frame.z || Math.abs(f.cx - frame.cx) > 1e-4 || Math.abs(f.cy - frame.cy) > 1e-4) { frame = f; layoutWall(); }
    }

    $('date').textContent = upper(d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }));
    const hm = S.clock(t).split(' ');
    $('clock').textContent = hm[0];
    $('clock').appendChild(U.el('small', { text: hm[1] || '' }));

    const open = cur.index < 0;
    $('nowLabel').textContent = upper('Now · ' + presetName(cur.preset));
    $('title').textContent = open ? 'Open time' : cur.title;
    const note = $('note');
    note.textContent = cur.note || '';
    note.classList.toggle('hidden', !cur.note);
    const left = S.minutesLeft(cur, t), len = S.lengthMin(cur);
    const lb = $('left');
    lb.textContent = '';
    lb.appendChild(U.el('b', { text: S.hm(left) }));
    lb.appendChild(document.createTextNode(upper((still ? '' : 'left · ') + 'until ' + S.clock(cur.end))));

    dial.setGold(god);
    dial.setStars(S.slots(st.sched, t).map(function (s) { return S.hourOf(s.start); }), S.hourOf(t));
    const key = cur.title + cur.start;
    dial.set(still ? 1 : left / len, !still && key !== shownKey && shownKey !== '');
    shownKey = key;

    renderLater(t);
    renderVerse(t);
    maybeDrawn();
  }

  function renderLater(t) {
    const box = $('later');
    box.textContent = '';
    // fewer while the music player is showing, so everything still fits
    const list = S.upcoming(st.sched, t, document.body.classList.contains('music-on') ? 3 : 5);
    const today = new Date(t).toDateString();
    let lastDay = today;
    list.forEach(function (s) {
      const day = new Date(s.start).toDateString();
      if (day !== lastDay) {
        lastDay = day;
        const tomorrow = new Date(t); tomorrow.setDate(tomorrow.getDate() + 1);
        const label = day === tomorrow.toDateString() ? 'Tomorrow' : new Date(s.start).toLocaleDateString('en-US', { weekday: 'long' });
        box.appendChild(U.el('div', { class: 'row day' }, [U.el('span', { text: upper(label) })]));
      }
      const k = s.day + s.start;
      const kids = [
        U.el('span', { class: 't', text: S.clock(s.start) }),
        U.el('span', { class: 'n', text: s.title }),
        U.el('span', { class: 'p', text: upper(presetName(s.preset)) })
      ];
      if (s.note) kids.push(U.el('span', { class: 'x', text: s.note }));
      box.appendChild(U.el('div', { class: 'row ' + s.preset + (s.note ? ' hit' : '') + (openNotes[k] ? ' open' : ''), 'data-k': k, title: s.note ? 'Show the note' : null }, kids));
    });
    $('laterBox').classList.toggle('hidden', !list.length);
  }

  function renderVerse(t) {
    const r = bible ? B.verseOfDay(bible, t) : B.FALLBACK;
    verseRef = r;
    $('verse').textContent = '“' + r.text + '”';
    $('ref').textContent = upper(B.label(bible || { books: [] }, r) + ' · KJV');
  }

  /** Redraw on the minute, so the clock turns over with the taskbar's. */
  function schedule() {
    clearTimeout(timer);
    if (still) return;
    const ms = 60000 - (Date.now() % 60000) + 40;
    timer = setTimeout(function () { render(); schedule(); }, ms);
  }

  api.on('state', function (s) { if (!still) { st = s; render(); } });
  api.invoke('state:get').then(function (s) {
    st = s;
    render();
    schedule();
    return api.invoke('bible:text');
  }).then(function (raw) {
    if (typeof raw === 'string' && raw.length > 1000) bible = B.parse(raw);
    bibleDone = true;
    render();
  }).catch(function () { bibleDone = true; if (st) render(); });
  // A sleeping PC skips timers; catch up when it wakes.
  window.addEventListener('focus-music', function () { if (st) render(); });   // the player came or went: room for more or fewer
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { render(); schedule(); } });
})();
