// The YouTube Music player card: what's playing on this PC or on the phone beside it (lib/music.js), with its
// controls. Used on the desktop layer and in the main window: FocusMusic.mount(element).
(function () {
  'use strict';
  const api = window.focusApp;
  const SVG = {
    prev: '<svg viewBox="0 0 24 24"><path d="M6 5h2.2v14H6zM9.5 12 19 5.5v13z"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M15.8 5H18v14h-2.2zM5 5.5l9.5 6.5L5 18.5z"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M7 4.8v14.4L19 12z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6.5 5h3.8v14H6.5zM13.7 5h3.8v14h-3.8z"/></svg>',
    open: '<svg viewBox="0 0 24 24"><path d="M5 5h6v2H7v10h10v-4h2v6H5zM13 5h6v6h-2V8.4l-6.3 6.3-1.4-1.4L15.6 7H13z"/></svg>'
  };

  /** opts.hideIdle: no card while nothing is playing (the desktop, where room is short). */
  function mount(host, opts) {
    opts = opts || {};
    host.classList.add('mu');
    host.innerHTML = '<canvas class="mu-viz" aria-hidden="true"></canvas><div class="mu-in">' +
      '<div class="mu-art none"></div>' +
      '<div class="mu-info"><div class="mu-top"><span class="mu-where"></span><button class="mu-swap hidden" type="button"></button></div>' +
      '<span class="mu-song"></span><span class="mu-who"></span>' +
      '<div class="mu-bar" title="Jump to here"><span><i></i></span></div></div>' +
      '<div class="mu-ctl"><button class="mu-b" data-c="prev" type="button" title="Previous">' + SVG.prev + '</button>' +
      '<button class="mu-b main" data-c="toggle" type="button" title="Play or pause">' + SVG.play + '</button>' +
      '<button class="mu-b" data-c="next" type="button" title="Next">' + SVG.next + '</button>' +
      '<button class="mu-b mu-open" type="button" title="Open YouTube Music">' + SVG.open + '</button></div>' +
      '<button class="mu-go" type="button">Open YouTube Music</button></div>';
    const q = function (s) { return host.querySelector(s); };
    let v = null, prefer = 'pc', shown = null;

    function pick() {
      if (!v) return null;
      const a = v.pc, b = v.phone;
      if (!a) return b; if (!b) return a;
      if (a.playing !== b.playing) return a.playing ? a : b;
      return prefer === 'phone' ? b : a;
    }
    function pos(n) {
      const p = n.position + (n.playing ? Date.now() - n.at : 0);
      return n.duration > 0 ? Math.max(0, Math.min(n.duration, p)) : Math.max(0, p);
    }
    function paint() {
      const n = pick();
      shown = n;
      host.classList.toggle('idle', !n);
      q('.mu-swap').classList.toggle('hidden', !(n && v.pc && v.phone));
      if (opts.hideIdle) host.classList.toggle('hidden', !n);
      const on = !!n || !opts.hideIdle;
      if (document.body.classList.contains('music-on') !== on) {
        document.body.classList.toggle('music-on', on);
        window.dispatchEvent(new Event('focus-music'));
      }
      const art = q('.mu-art');
      if (!n) {
        art.style.backgroundImage = ''; art.classList.add('none');
        q('.mu-where').textContent = 'YouTube Music';
        q('.mu-song').textContent = 'Nothing playing';
        const phoneNote = v && v.phoneApp === true && !v.phoneAllowed ? 'To see your phone\'s music too: Focus Setup on the phone, step 5.' :
          v && v.phoneApp === false ? 'Update Focus on your phone to see its music here too.' : 'Play something on this PC or your phone.';
        q('.mu-who').textContent = phoneNote;
        return;
      }
      q('.mu-where').textContent = n.device === 'phone' ? 'On your phone' : 'On this PC';
      q('.mu-swap').textContent = '⇄ ' + (n.device === 'phone' ? 'PC' : 'Phone');
      q('.mu-swap').title = 'Show what\'s playing on your ' + (n.device === 'phone' ? 'PC' : 'phone');
      q('.mu-song').textContent = n.title;
      q('.mu-who').textContent = n.artist + (n.album && n.album !== n.title ? ' · ' + n.album : '');
      if (n.art) { art.style.backgroundImage = 'url("' + n.art + '")'; art.classList.remove('none'); }
      else { art.style.backgroundImage = ''; art.classList.add('none'); }
      q('[data-c="toggle"]').innerHTML = n.playing ? SVG.pause : SVG.play;
      tick();
    }
    function tick() {
      const n = shown;
      q('.mu-bar i').style.width = n && n.duration > 0 ? (100 * pos(n) / n.duration).toFixed(2) + '%' : '0%';
    }

    q('.mu-swap').addEventListener('click', function () {
      if (!v || !v.pc || !v.phone || !shown) return;
      prefer = shown.device === 'phone' ? 'pc' : 'phone';
      paint();
    });
    q('.mu-ctl').addEventListener('click', function (e) {
      if (e.target.closest('.mu-open')) return;
      const b = e.target.closest('[data-c]');
      if (!b || !shown) return;
      const c = b.dataset.c;
      if (c === 'toggle') { shown.position = pos(shown); shown.at = Date.now(); shown.playing = !shown.playing; paint(); kick(); }
      api.invoke('music:do', { device: shown.device, cmd: c });
    });
    q('.mu-bar').addEventListener('click', function (e) {
      if (!shown || !(shown.duration > 0)) return;
      const r = e.currentTarget.getBoundingClientRect();
      const ms = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * shown.duration);
      shown.position = ms; shown.at = Date.now(); tick();
      api.invoke('music:do', { device: shown.device, cmd: 'seek:' + ms });
    });
    function openYTM() { api.invoke('music:open', { device: shown ? shown.device : 'pc' }); }
    q('.mu-go').addEventListener('click', openYTM);
    q('.mu-open').addEventListener('click', openYTM);

    // ---------- the visualizer: the PC's volume, as bars behind the card ----------
    // Windows' own volume meter (lib/media.js), read only while music plays on this PC; nothing is captured, so the
    // sound itself is untouched. The bars scroll: the newest level on the right, the last second or so behind it.
    const viz = q('.mu-viz'), g = viz.getContext('2d');
    const BARS = 44;
    const hist = new Float32Array(BARS);
    let raf = 0, lastDraw = 0, deskPaused = false, target = 0, cur = 0, lastLevelAt = 0;
    function want() { return !!(shown && shown.device === 'pc' && shown.playing) && !document.hidden && !deskPaused; }
    api.on('music:level', function (lv) {
      // a little lift for quiet passages, so the bars move at normal listening volumes
      target = Math.pow(Math.max(lv[0], lv[1]) / 1000, 0.6);
      lastLevelAt = Date.now();
      kick();
    });
    function frame(t) {
      raf = 0;
      const live = want() && Date.now() - lastLevelAt < 1500;
      if (t - lastDraw >= 33) {
        lastDraw = t;
        cur = live ? cur + (target - cur) * (target > cur ? 0.7 : 0.3) : cur * 0.8;
        for (let i = 0; i < BARS - 1; i++) hist[i] = hist[i + 1];
        hist[BARS - 1] = cur;
        if (!live) for (let i = 0; i < BARS; i++) hist[i] *= 0.85;
        draw();
      }
      if (live || hist.some(function (x) { return x > 0.01; })) raf = requestAnimationFrame(frame); else clear();
    }
    function clear() { g.clearRect(0, 0, viz.width, viz.height); }
    function draw() {
      const w = viz.clientWidth, h = viz.clientHeight, dpr = window.devicePixelRatio || 1;
      if (w < 40 || h < 10) return;                     // hidden (the still picture, or no song)
      if (viz.width !== Math.round(w * dpr) || viz.height !== Math.round(h * dpr)) { viz.width = Math.round(w * dpr); viz.height = Math.round(h * dpr); }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const rgb = (getComputedStyle(host).getPropertyValue('--ice-rgb') || '150, 190, 255').trim();
      const grad = g.createLinearGradient(0, h, 0, 0);
      grad.addColorStop(0, 'rgba(' + rgb + ', .30)');
      grad.addColorStop(0.7, 'rgba(' + rgb + ', .06)');
      grad.addColorStop(1, 'rgba(' + rgb + ', 0)');
      g.fillStyle = grad;
      const gap = Math.max(2, w / BARS * 0.28), bw = Math.max(1, w / BARS - gap);
      for (let i = 0; i < BARS; i++) {
        const bh = Math.max(1.5, hist[i] * h * 0.7);
        const x = i * (bw + gap) + gap / 2;
        g.beginPath();
        if (g.roundRect) g.roundRect(x, h - bh, bw, bh + 4, Math.max(0, Math.min(bw / 2, 4))); else g.rect(x, h - bh, bw, bh);
        g.fill();
      }
    }
    function kick() { if (!raf) raf = requestAnimationFrame(frame); }
    api.on('desk:pause', function (p) { deskPaused = !!p; kick(); });
    document.addEventListener('visibilitychange', kick);

    api.on('music', function (m) { v = m; paint(); kick(); });
    api.invoke('music:get').then(function (m) { if (m) { v = m; paint(); kick(); } }).catch(function () { });
    setInterval(tick, 1000);
    paint();
  }

  window.FocusMusic = { mount: mount };
  // the desktop layer's and the main window's places for it
  const desk = document.getElementById('music'), home = document.getElementById('homeMusic');
  if (desk) mount(desk, { hideIdle: true });
  if (home) mount(home);
})();
