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
    host.innerHTML = '<div class="mu-in">' +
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
      if (c === 'toggle') { shown.position = pos(shown); shown.at = Date.now(); shown.playing = !shown.playing; paint(); }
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

    api.on('music', function (m) { v = m; paint(); });
    api.invoke('music:get').then(function (m) { if (m) { v = m; paint(); } }).catch(function () { });
    setInterval(tick, 1000);
    paint();
  }

  window.FocusMusic = { mount: mount };
  // the desktop layer's and the main window's places for it
  const desk = document.getElementById('music'), home = document.getElementById('homeMusic');
  if (desk) mount(desk, { hideIdle: true });
  if (home) mount(home);
})();
