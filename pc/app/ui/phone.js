// The phone panel's page: the widget grows into a phone (its card becomes the chin, the screen grows above it),
// and folds back down when you click the chin or press Esc. scrcpy's mirror sits over the screen area.
(function () {
  'use strict';
  const api = window.focusApp;
  const S = window.FocusSchedule;
  const U = window.FocusUI;
  const $ = function (id) { return document.getElementById(id); };
  const shell = $('shell'), screen = $('screen');
  const dial = U.Dial($('dial'), { mini: true, glint: false });
  let st = null, geo = null, open = false, key = '';

  function box(r) { shell.style.left = r.x + 'px'; shell.style.top = r.y + 'px'; shell.style.width = r.w + 'px'; shell.style.height = r.h + 'px'; }

  function show(g) {
    geo = g;
    if (g.tray) { const tr = $('tray'); tr.style.left = g.tray.x + 'px'; tr.style.top = g.tray.y + 'px'; tr.style.width = g.tray.w + 'px'; tr.style.height = g.tray.h + 'px'; }
    document.documentElement.style.setProperty('--chin', g.chin + 'px');
    document.documentElement.style.setProperty('--radius', (g.radius || 30) + 'px');
    // The screen grows with the phone, rounded corners and all, and ends exactly where the mirror sits.
    const t = g.to, s = g.screen;
    document.documentElement.style.setProperty('--fromh', g.from.h + 'px');
    screen.style.left = (s.x - t.x) + 'px';
    screen.style.right = ((t.x + t.w) - (s.x + s.w)) + 'px';
    screen.style.top = (s.y - t.y) + 'px';
    screen.style.bottom = ((t.y + t.h) - (s.y + s.h)) + 'px';
    if (g.instant) {
      shell.classList.add('instant', 'open');
      box(t);
      void shell.offsetWidth;
      shell.classList.remove('instant');
      open = true;
      return;
    }
    shell.classList.add('instant');
    shell.classList.remove('open');
    box(g.from);
    void shell.offsetWidth;
    shell.classList.remove('instant');
    setMsg({ kind: 'waking', message: 'Waking your phone…' });
    render(false);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        shell.classList.add('open');
        box(t);
        open = true;
      });
    });
  }

  function shrink() {
    if (!geo) { api.invoke('phone:shrunk'); return; }
    open = false;
    shell.classList.remove('open');
    box(geo.from);
    let done = false;
    const fin = function () { if (!done) { done = true; api.invoke('phone:shrunk'); } };
    shell.addEventListener('transitionend', function te(e) { if (e.target === shell && e.propertyName === 'height') { shell.removeEventListener('transitionend', te); fin(); } });
    setTimeout(fin, 700);
  }

  // A short wait shows just the black screen; "Waking your phone…" only appears if it takes a while.
  let msgTimer = 0;
  function setMsg(s) {
    const msg = $('msg');
    clearTimeout(msgTimer);
    msg.classList.toggle('hidden', s.kind === 'live' || s.kind === 'waking');
    if (s.kind === 'waking') msgTimer = setTimeout(function () { msg.classList.remove('hidden'); }, 1200);
    $('msgT').textContent = s.message || '';
    $('msgD').textContent = s.detail || '';
    $('msgStar').classList.toggle('hidden', s.kind !== 'waking');
    const b = $('msgBtn');
    b.classList.toggle('hidden', s.kind !== 'missing' && s.kind !== 'error');
    b.textContent = s.kind === 'missing' ? 'Find scrcpy.exe' : 'Try again';
    b.dataset.kind = s.kind;
    $('msgLog').textContent = s.log || '';
    $('msgLog').classList.toggle('hidden', !(s.kind === 'error' && s.log));
    if (s.kind === 'missing') $('msgD').textContent = 'scrcpy shows your phone on the PC. Point Focus to scrcpy.exe once and it\'ll remember.';
  }

  function dialFrac() {
    if (!st) return 1;
    const cur = st.cur, t = Date.now();
    return S.minutesLeft(cur, t) / S.lengthMin(cur);
  }

  function render(animate) {
    if (!st) return;
    const t = Date.now();
    const cur = st.cur;
    const god = cur.preset === 'god';
    shell.classList.toggle('gold', god);
    dial.setGold(god);
    const k = cur.title + cur.start;
    dial.set(dialFrac(), animate || k !== key);
    key = k;
    $('title').textContent = cur.index < 0 ? 'Open time' : cur.title;
    const note = $('note');
    note.textContent = cur.note || '';
    note.classList.toggle('hidden', !cur.note);
    $('left').textContent = S.hm(S.minutesLeft(cur, t));
    const n = st.upcoming[0];
    $('next').textContent = (st.paused ? 'PAUSED · ' : '') + (n ? ('NEXT ' + S.clock(n.start) + ' · ' + n.title).toUpperCase() : ('UNTIL ' + S.clock(cur.end)));
  }

  api.on('phone:show', show);
  api.on('phone:shrink', shrink);
  api.on('phone:status', function (s) { setMsg(s); if (s.kind === 'live') loadFiles(); });
  api.on('phone:file', function (f) { files[f.id] = f; paintTile(f); });
  api.on('phone:sending', function (p) { $('sending').textContent = 'Sending ' + (p.count > 1 ? (p.index + 1) + ' of ' + p.count + ': ' : '') + p.name + '…'; });
  // the wallpaper's accent, like everywhere else
  let wallAt = -1;
  function useWall() {
    const at = st && st.settings ? st.settings.themePhotoAt || 0 : 0;
    if (at === wallAt) return;
    wallAt = at;
    api.invoke('theme:photo').then(function (url) {
      if (!url) return;
      const img = new Image(); img.src = url;
      return img.decode().then(function () { window.FocusPalette.apply(window.FocusPalette.fromImage(img)); dial.refresh(); });
    }).catch(function () { });
  }
  api.on('state', function (s) { st = s; useWall(); render(false); });
  api.invoke('state:get').then(function (s) { st = s; render(false); });
  setInterval(function () {
    if (!st) return;
    if (Date.now() >= st.cur.end) api.invoke('state:get').then(function (s) { st = s; render(true); });
    else render(false);
  }, 15000);

  $('chin').addEventListener('click', function () { if (open) api.invoke('phone:collapse'); });
  $('chin').addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && open) api.invoke('phone:collapse'); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && open) api.invoke('phone:collapse'); });
  // ---------- files: the tray (phone to PC) and drops (PC to phone) ----------

  const files = {};
  let loading = false, dragOut = false;
  function sizeText(b) { return b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB'; }
  function svgIcon(d) { return '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="' + d + '"/></svg>'; }
  const DOWN = 'M12 4v12M7 11l5 5 5-5', SPIN = 'M20 12a8 8 0 1 1-8-8';

  function loadFiles() {
    if (loading) return;
    loading = true;
    $('trayRe').classList.add('spin');
    api.invoke('phone:files').then(function (r) {
      const grid = $('grid');
      grid.textContent = '';
      if (!r || r.error) { grid.appendChild(Object.assign(document.createElement('div'), { className: 'empty', textContent: (r && r.error) || 'Couldn\u2019t read your phone\u2019s files.' })); return; }
      if (!r.items.length) { grid.appendChild(Object.assign(document.createElement('div'), { className: 'empty', textContent: 'No photos or downloads on your phone yet.' })); return; }
      r.items.forEach(function (f) { files[f.id] = f; grid.appendChild(tile(f)); });
    }).catch(function () { }).then(function () { loading = false; $('trayRe').classList.remove('spin'); });
  }

  function tile(f) {
    const t = document.createElement('div');
    t.className = 'tile';
    t.dataset.id = f.id;
    t.innerHTML = '<span class="ext"></span><span class="badge"></span>';
    t.querySelector('.ext').textContent = (f.name.split('.').pop() || '').slice(0, 5);
    paintTile(f, t);
    t.addEventListener('dragstart', function (e) {
      e.preventDefault();
      const cur = files[f.id];
      if (!cur || !cur.ready) return;
      dragOut = true;
      setTimeout(function () { dragOut = false; }, 1500);
      api.dragFile(f.id);
    });
    t.addEventListener('click', function () {
      const cur = files[f.id];
      if (cur && !cur.ready) fetchOne(f.id);
    });
    t.addEventListener('dblclick', function () { const cur = files[f.id]; if (cur && cur.ready) api.invoke('phone:openfile', f.id); });
    return t;
  }

  function paintTile(f, t) {
    t = t || document.querySelector('.tile[data-id="' + f.id + '"]');
    if (!t) return;
    t.classList.toggle('ready', !!f.ready);
    t.classList.toggle('get', !f.ready && !t.classList.contains('wait'));
    t.classList.toggle('thumb', !!f.thumb);
    t.classList.toggle('video', f.kind === 'video');
    if (f.ready) t.classList.remove('wait');
    t.draggable = !!f.ready;
    t.style.backgroundImage = f.thumb ? 'url("' + f.thumb + '")' : '';
    t.title = f.name + ' \u00b7 ' + sizeText(f.size) + (f.ready ? '\nDrag it onto your PC, or double-click to open it.' : '\nClick to copy it to this PC, then drag it.');
    t.querySelector('.badge').innerHTML = svgIcon(t.classList.contains('wait') ? SPIN : DOWN);
  }

  function fetchOne(id) {
    const t = document.querySelector('.tile[data-id="' + id + '"]');
    if (t) { t.classList.add('wait'); t.classList.remove('get'); paintTile(files[id], t); }
    api.invoke('phone:fetch', id).then(function (r) {
      if (r && r.item) { files[id] = r.item; paintTile(r.item); }
      else { if (t) { t.classList.remove('wait'); paintTile(files[id], t); } $('sending').textContent = (r && r.error) || ''; }
    });
  }

  $('trayRe').addEventListener('click', function (e) { e.stopPropagation(); loadFiles(); });

  // Files dragged in from the PC: dropped anywhere on the panel, they go to the phone's Download folder.
  let dragDepth = 0;
  function hasFiles(e) { return !dragOut && e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
  document.addEventListener('dragenter', function (e) { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; document.body.classList.add('dropping'); });
  document.addEventListener('dragover', function (e) { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  document.addEventListener('dragleave', function (e) { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dropping'); });
  document.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dropping');
    if (dragOut) return;
    const paths = api.pathsOf(e.dataTransfer.files);
    if (!paths.length) return;
    $('sending').textContent = 'Sending ' + paths.length + (paths.length === 1 ? ' file' : ' files') + '…';
    api.invoke('phone:push', paths).then(function (r) {
      if (!r || r.error) { $('sending').textContent = (r && r.error) || 'Couldn\u2019t send that.'; return; }
      $('sending').textContent = (r.sent.length ? 'Sent ' + r.sent.length + (r.sent.length === 1 ? ' file' : ' files') + ' to Downloads.' : '') +
        (r.failed.length ? ' ' + r.failed.length + ' didn\u2019t go.' : '');
      setTimeout(function () { $('sending').textContent = ''; }, 6000);
      setTimeout(loadFiles, 800);
    });
  });

  $('msgBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    api.invoke(this.dataset.kind === 'missing' ? 'phone:choose' : 'phone:retry');
  });
})();
