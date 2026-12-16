// A wall of photos pinned up beside your schedule: prints on a dark linen board, kept clear of the column on
// the side, each held by a pin or a strip of tape and turned a little. Point at one and it lifts; click it and it
// comes up close (the scroll wheel or the arrows go through the rest; a click anywhere puts it back).
// layout() is pure (sizes in, places out) so it can be tested in Node; mount() runs it on the desktop page.
(function (root) {
  'use strict';

  function hash(s) {
    let h = 2166136261 >>> 0;
    s = String(s);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }
  function rng(seed) {
    let s = (seed >>> 0) || 0x9E3779B9;
    return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }
  const sum = function (a) { return a.reduce(function (x, y) { return x + y; }, 0); };

  const PAD = 0.045;    // a print's white border, as a share of the photo's height
  const CHIN = 0.17;   // an instant print's deeper bottom border

  /** Every way to cut n photos, in order, into r rows (for a handful of photos; more use greedy()). */
  function compositions(n, r, cb) {
    const runs = [];
    (function rec(start, left) {
      if (left === 1) { runs.push(n - start); cb(runs.slice()); runs.pop(); return; }
      for (let k = 1; k <= n - start - (left - 1); k++) { runs.push(k); rec(start + k, left - 1); runs.pop(); }
    })(0, r);
  }
  /** Rows of about equal width, filled in order. */
  function greedy(widths, r) {
    const target = sum(widths) / r, out = [];
    let c = 0, w = 0;
    widths.forEach(function (x, i) {
      const rowsLeft = r - out.length, left = widths.length - i;
      if (c && (w + x / 2 > target || left < rowsLeft) && out.length < r - 1) { out.push(c); c = 0; w = 0; }
      c++; w += x;
    });
    out.push(c);
    return out;
  }

  /**
   * Places the photos in `free` ({x, y, w, h}, px). photos: [{id, a}] with a = width / height.
   * Returns one entry per photo: the print's box before it's turned (x, y, w, h), the photo inside it (pad, ph),
   * the turn (rot, degrees), what holds it up (fast: 'pin' | 'tape', and pin colour / where), in a steady
   * arrangement: the same photos in the same space always land in the same places.
   */
  function layout(photos, free) {
    const n = photos.length;
    if (!n || !(free.w > 60) || !(free.h > 60)) return [];
    const kind = photos.map(function (p) { return hash(p.id + 'k') % 3 === 0 ? 'print' : 'instant'; });
    const uw = function (i) { return photos[i].a + 2 * PAD; };
    const uh = function (i) { return 1 + PAD + (kind[i] === 'instant' ? CHIN : PAD); };
    const gx = Math.max(10, free.w * 0.024), gy = Math.max(10, free.h * 0.022);

    // The size every photo can have (the same height for all, like real prints), for each way of making rows
    let best = null;
    const tryRows = function (counts) {
      let i = 0, ph = Infinity, tall = 0;
      const runs = counts.map(function (c) {
        const idx = [];
        let w = 0, h = 0;
        for (let k = 0; k < c; k++, i++) { idx.push(i); w += uw(i); h = Math.max(h, uh(i)); }
        ph = Math.min(ph, (free.w - gx * (c + 1)) / w);
        tall += h;
        return { idx: idx, w: w, h: h };
      });
      // a row may hang a little over the deep bottom border of the row above (never over a photo)
      ph = Math.min(ph, (free.h - gy * (counts.length + 1)) / (tall - (counts.length - 1) * CHIN * 0.5));
      if (!(ph > 0)) return;
      const ws = runs.map(function (x) { return x.w; });
      const even = Math.max.apply(null, ws) / Math.min.apply(null, ws);   // rows of like width look pinned with care
      const score = ph / Math.pow(even, 0.12);
      if (!best || score > best.score) best = { score: score, ph: ph, runs: runs };
    };
    for (let r = 1; r <= Math.min(n, 6); r++) {
      if (n <= 14) compositions(n, r, tryRows);
      else tryRows(greedy(photos.map(function (p, i) { return uw(i); }), r));
    }
    if (!best) return [];

    const R = rng(hash(photos.map(function (p) { return p.id; }).join('|') + '|' + Math.round(free.w) + 'x' + Math.round(free.h)));
    const ph = best.ph * 0.95;   // room to turn and wander a little
    const rowH = best.runs.map(function (run) { return run.h * ph; });
    const gapY = (free.h - sum(rowH)) / (best.runs.length + 1);
    const PINS = ['brass', 'red', 'ivory', 'brass', 'sage'];
    const out = [];
    let y = free.y + gapY, flip = R() < 0.5 ? 1 : -1;
    best.runs.forEach(function (run, ri) {
      const widths = run.idx.map(function (i) { return uw(i) * ph; });
      const gapX = (free.w - sum(widths)) / (run.idx.length + 1);
      let x = free.x + gapX + (R() - 0.5) * gapX * 0.5 * (ri % 2 ? 1 : -1);
      run.idx.forEach(function (i, k) {
        const s = 0.94 + R() * 0.1;
        const pph = ph * s, w = uw(i) * pph, h = uh(i) * pph;
        let cx = x + widths[k] / 2 + (R() - 0.5) * gapX * 0.45;
        let cy = y + rowH[ri] / 2 + (R() - 0.5) * gapY * 0.7;
        flip = R() < 0.78 ? -flip : flip;
        const rot = flip * (0.8 + R() * 3.4);
        // keep the whole turned print inside the space (never under the schedule)
        const t = Math.abs(rot) * Math.PI / 180;
        const hw = (w * Math.cos(t) + h * Math.sin(t)) / 2 + 4, hh = (w * Math.sin(t) + h * Math.cos(t)) / 2 + 10;
        cx = Math.max(free.x + hw, Math.min(free.x + free.w - hw, cx));
        cy = Math.max(free.y + hh, Math.min(free.y + free.h - hh, cy));
        out[i] = {
          id: photos[i].id, x: cx - w / 2, y: cy - h / 2, w: w, h: h, ph: pph, pad: PAD * pph,
          kind: kind[i], rot: Math.round(rot * 100) / 100,
          fast: R() < 0.64 ? 'pin' : 'tape', pin: PINS[Math.floor(R() * PINS.length)], at: 0.42 + R() * 0.16, tape: (R() - 0.5) * 9
        };
        x += widths[k] + gapX;
      });
      y += rowH[ri] + gapY;
    });
    return out;
  }

  /** A dark linen board (one tile, drawn once): fine threads both ways and a little grain. */
  function linen(doc) {
    const c = doc.createElement('canvas');
    const N = 320;
    c.width = N; c.height = N;
    const g = c.getContext('2d');
    const R = rng(7);
    g.fillStyle = '#2a2622'; g.fillRect(0, 0, N, N);
    for (let y = 0; y < N; y++) {
      const a = R() * 0.035;
      g.fillStyle = R() < 0.5 ? 'rgba(255, 236, 210, ' + a.toFixed(3) + ')' : 'rgba(0, 0, 0, ' + (a * 1.8).toFixed(3) + ')';
      g.fillRect(0, y, N, 1);
    }
    for (let x = 0; x < N; x++) {
      const a = R() * 0.03;
      g.fillStyle = R() < 0.5 ? 'rgba(255, 236, 210, ' + a.toFixed(3) + ')' : 'rgba(0, 0, 0, ' + (a * 1.8).toFixed(3) + ')';
      g.fillRect(x, 0, 1, N);
    }
    const im = g.getImageData(0, 0, N, N), d = im.data;
    for (let i = 0; i < d.length; i += 4) { const v = (R() - 0.5) * 18; d[i] += v; d[i + 1] += v; d[i + 2] += v; }
    g.putImageData(im, 0, 0);
    return c.toDataURL('image/png');
  }

  /**
   * Runs the wall on the desktop page. o: { api, board, viewer, wall, still, free() -> {x,y,w,h}, onColours(canvas) }
   * Returns { sync(info), relayout(), close(), ready: () => Promise }.
   */
  function mount(o) {
    const doc = o.board.ownerDocument;
    const api = o.api;
    let sig = null, photos = [], thumbs = {}, places = [], loading = null, readyResolve = null;
    const ready = new Promise(function (r) { readyResolve = r; });
    let texture = '';

    const el = function (tag, cls, kids) {
      const e = doc.createElement(tag);
      if (cls) e.className = cls;
      (kids || []).forEach(function (k) { e.appendChild(k); });
      return e;
    };

    function load(info) {
      const my = info.sig;
      return api.invoke('wall:list').then(function (list) {
        const items = (list && list.photos) || [];
        return Promise.all(items.map(function (p) {
          if (thumbs[p.id] && thumbs[p.id].v === p.v) return thumbs[p.id];
          return api.invoke('wall:photo', { id: p.id }).then(function (url) {
            if (!url) return null;
            const img = new Image();
            img.src = url;
            return img.decode().then(function () { return { id: p.id, v: p.v, url: url, img: img, a: img.naturalWidth / img.naturalHeight }; }).catch(function () { return null; });
          });
        }));
      }).then(function (got) {
        if (sig !== my) return;
        thumbs = {};
        photos = got.filter(Boolean);
        photos.forEach(function (p) { thumbs[p.id] = p; });
        relayout();
        colours();
      });
    }

    /** The accent colour, from the first photo on the wall. */
    function colours() {
      if (photos.length && o.onColours) o.onColours(photos[0].img);
    }

    // ---------- a taped print bending off the board ----------
    // Drawn on a canvas a pixel row at a time from a flat picture of the print, so it bends as one sheet (no
    // seams): the top third by the tape stays flat, below that the paper turns toward you more and more, to
    // BEND_MAX at the bottom edge, seen with the same perspective as the rest of the wall.
    const BEND_MAX = 16 * Math.PI / 180, FLAT = 0.33, CURVE = 2.35;
    function printPicture(q, img, dpr) {
      const c = doc.createElement('canvas');
      c.width = Math.max(1, Math.round(q.w * dpr)); c.height = Math.max(1, Math.round(q.h * dpr));
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const paper = g.createLinearGradient(0, 0, q.w * 0.36, q.h);
      paper.addColorStop(0, '#f7f4ee'); paper.addColorStop(0.6, '#efe9df'); paper.addColorStop(1, '#e6dfd2');
      g.fillStyle = paper;
      g.fillRect(0, 0, q.w, q.h);
      const pw = q.w - 2 * q.pad, ph = q.ph, ia = img.naturalWidth / img.naturalHeight, ra = pw / ph;
      let sw = img.naturalWidth, sh = img.naturalHeight;
      if (ia > ra) sw = sh * ra; else sh = sw / ra;
      g.fillStyle = '#222';
      g.fillRect(q.pad, q.pad, pw, ph);
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, q.pad, q.pad, pw, ph);
      const sheen = g.createLinearGradient(q.pad, q.pad, q.pad + pw, q.pad + ph);
      sheen.addColorStop(0, 'rgba(255,255,255,.10)'); sheen.addColorStop(0.38, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.7, 'rgba(0,0,0,0)'); sheen.addColorStop(1, 'rgba(0,0,0,.08)');
      g.fillStyle = sheen;
      g.fillRect(q.pad, q.pad, pw, ph);
      return c;
    }
    function makeCurl(pr, q, img) {
      const dpr = Math.max(1, doc.defaultView.devicePixelRatio || 1);
      const mx = Math.ceil(q.w * 0.1), my = Math.ceil(q.h * 0.06);
      const cv = el('canvas', 'curl');
      cv.width = Math.round((q.w + 2 * mx) * dpr); cv.height = Math.round((q.h + my) * dpr);
      cv.style.left = -mx + 'px'; cv.style.width = (q.w + 2 * mx) + 'px'; cv.style.height = (q.h + my) + 'px';
      const rem = parseFloat(getComputedStyle(doc.documentElement).fontSize) || 16;
      pr._curl = { cv: cv, pic: printPicture(q, img, dpr), q: q, dpr: dpr, mx: mx, D: 34 * rem, t: 0, target: 0, raf: 0, at: 0 };
      drawCurl(pr._curl);
      return cv;
    }
    function drawCurl(c) {
      const g = c.cv.getContext('2d'), q = c.q, dpr = c.dpr, w = q.w, h = q.h;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, c.cv.width, c.cv.height);
      g.imageSmoothingQuality = 'high';
      if (c.t < 0.0005) { g.drawImage(c.pic, c.mx * dpr, 0); return; }
      // the bent sheet, sampled down its length: where each point lands on screen and how wide it is there
      const M = 260, s0 = h * FLAT, cx = w / 2, cy = h / 2, D = c.D, theta = BEND_MAX * c.t;
      const Y = new Float64Array(M + 1), K = new Float64Array(M + 1);
      let y = 0, z = 0;
      for (let i = 0; i <= M; i++) {
        const s = i * h / M;
        if (i) {
          const sm = (i - 0.5) * h / M, u = sm > s0 ? (sm - s0) / (h - s0) : 0, a = theta * Math.pow(u, CURVE);
          y += Math.cos(a) * h / M; z += Math.sin(a) * h / M;
        }
        const k = D / (D - z);
        K[i] = k; Y[i] = cy + (y - cy) * k;
      }
      // every screen row is filled from the matching slice of the flat picture: one continuous sheet
      const sAt = function (yy) {   // position down the paper (0..h) that shows at screen height yy
        let lo = 0, hi = M;
        if (yy <= Y[0]) return { s: 0, k: K[0] };
        if (yy >= Y[M]) return { s: h, k: K[M] };
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (Y[mid] <= yy) lo = mid; else hi = mid; }
        const f = (yy - Y[lo]) / (Y[hi] - Y[lo]);
        return { s: (lo + f) * h / M, k: K[lo] + (K[hi] - K[lo]) * f };
      };
      const rows = Math.ceil(Y[M] * dpr), pic = c.pic, ps = pic.height / h;
      for (let r = 0; r < rows; r++) {
        const top = sAt(r / dpr), bot = sAt((r + 1) / dpr), mid = sAt((r + 0.5) / dpr);
        const sh = Math.max(0.001, (bot.s - top.s) * ps);
        const left = (c.mx + cx - cx * mid.k) * dpr, width = w * mid.k * dpr;
        g.drawImage(pic, 0, top.s * ps, pic.width, sh, left, r, width, 1);
      }
    }
    /** Eases the print toward lifted (1) or flat (0), with no bounce. */
    function lift(pr, to) {
      const c = pr._curl;
      if (!c) return;
      c.target = to;
      pr.classList.toggle('lifted', to > 0);
      if (c.raf) return;
      c.at = performance.now();
      const step = function (now) {
        const dt = Math.min(64, now - c.at);
        c.at = now;
        c.t += (c.target - c.t) * (1 - Math.exp(-dt / 130));
        if (Math.abs(c.target - c.t) < 0.003) c.t = c.target;
        drawCurl(c);
        c.raf = c.t === c.target ? 0 : requestAnimationFrame(step);
      };
      c.raf = requestAnimationFrame(step);
    }
    function flatten(pr) {
      const c = pr && pr._curl;
      if (!c) return;
      if (c.raf) cancelAnimationFrame(c.raf);
      c.raf = 0; c.t = c.target = 0;
      pr.classList.remove('lifted');
      drawCurl(c);
    }

    function relayout() {
      if (!texture) {
        texture = linen(doc);
        o.wall.style.setProperty('--linen', 'url("' + texture + '")');
      }
      const free = o.free();
      places = layout(photos.map(function (p) { return { id: p.id, a: p.a }; }), free);
      // the light falls on the photos
      o.wall.style.setProperty('--lx', ((free.x + free.w / 2) / Math.max(1, doc.documentElement.clientWidth) * 100).toFixed(1) + '%');
      o.wall.style.setProperty('--ly', ((free.y + free.h * 0.45) / Math.max(1, doc.documentElement.clientHeight) * 100).toFixed(1) + '%');
      o.board.textContent = '';
      places.forEach(function (q, i) {
        const p = thumbs[q.id];
        const photo = el('span', 'ph');
        photo.style.backgroundImage = 'url("' + p.url + '")';
        photo.style.left = photo.style.right = photo.style.top = q.pad.toFixed(1) + 'px';
        photo.style.height = q.ph.toFixed(1) + 'px';
        const card = el('div', 'paper', [photo]);
        const kids = [card];
        if (q.fast === 'pin') {
          const pin = el('i', 'pin ' + q.pin);
          pin.style.left = (q.at * 100).toFixed(1) + '%';
          pin.style.top = (q.pad * 0.5).toFixed(1) + 'px';
          kids.push(pin);
          // it swings about the pin
          card.style.setProperty('--ox', (q.at * 100).toFixed(1) + '%');
          card.style.setProperty('--oy', (q.pad * 0.5).toFixed(1) + 'px');
        } else {
          const tape = el('i', 'tape');
          tape.style.transform = 'translate(-50%, -50%) rotate(' + q.tape.toFixed(1) + 'deg)';
          tape.style.left = (q.at * 100).toFixed(1) + '%';
          kids.push(tape);
          card.style.setProperty('--ox', (q.at * 100).toFixed(1) + '%');
          card.style.setProperty('--oy', '0px');
        }
        const pr = el('div', 'print ' + q.kind + (q.fast === 'pin' ? ' pinned' : ' taped'), kids);
        pr.style.left = q.x.toFixed(1) + 'px'; pr.style.top = q.y.toFixed(1) + 'px';
        pr.style.width = q.w.toFixed(1) + 'px'; pr.style.height = q.h.toFixed(1) + 'px';
        pr.style.setProperty('--r', q.rot + 'deg');
        pr.dataset.i = String(i);
        if (q.fast !== 'pin') pr.insertBefore(makeCurl(pr, q, p.img), pr.children[1] || null);
        o.board.appendChild(pr);
      });
      if (photos.length || sig !== null) readyResolve();
    }

    // ---------- up close ----------
    const V = o.viewer;
    let open = null, full = {}, fullOrder = [], idle = 0, wheelAt = 0, closing = 0;
    const frame = V ? V.querySelector('.vframe') : null;
    /** The best picture of it that's ready to show this instant: the full photo if it's loaded, else the wall's copy. */
    function best(id) { return full[id] || (thumbs[id] && thumbs[id].img); }
    /** Shows `img` up close: at once (opening), or fading in over what's there (stepping, or the full photo arriving). */
    function setImage(img, now) {
      if (!img) return;
      const old = [].slice.call(frame.querySelectorAll('.vimg'));
      if (old.length && old[old.length - 1] === img) return;
      img.className = 'vimg' + (now ? '' : ' incoming');
      img.alt = '';
      frame.appendChild(img);
      if (now) { old.forEach(function (e) { if (e !== img) e.remove(); }); return; }
      void img.offsetWidth;
      img.classList.remove('incoming');
      // the one underneath goes only once this one is all the way in (even if the PC is busy and it's slow)
      let done = false;
      const clear = function () {
        if (done) return;
        done = true;
        old.forEach(function (e) { if (e !== img && e.parentNode === frame && frame.lastChild !== e) e.remove(); });
      };
      img.addEventListener('transitionend', function te(e) { if (e.propertyName === 'opacity') { img.removeEventListener('transitionend', te); clear(); } });
      setTimeout(function () { if (+getComputedStyle(img).opacity >= 0.99) clear(); }, 1200);
    }

    function target(a) {
      const W = doc.documentElement.clientWidth, H = doc.documentElement.clientHeight;
      const maxW = W * 0.8, maxH = H * 0.86;
      let w = maxW, h = w / a;
      if (h > maxH) { h = maxH; w = h * a; }
      return { x: (W - w) / 2, y: (H - h) / 2 - H * 0.01, w: w, h: h };
    }
    function place(t) {
      frame.style.left = t.x.toFixed(1) + 'px'; frame.style.top = t.y.toFixed(1) + 'px';
      frame.style.width = t.w.toFixed(1) + 'px'; frame.style.height = t.h.toFixed(1) + 'px';
    }
    /** The transform that puts the big frame exactly over the photo on its print. */
    function fromPrint(i, t) {
      const pr = o.board.querySelector('.print[data-i="' + i + '"] .ph');
      if (!pr) return 'scale(.6)';
      const b = pr.getBoundingClientRect(), q = places[i];
      const k = (pr.offsetWidth || b.width) / t.w;
      const dx = (b.left + b.width / 2) - (t.x + t.w / 2), dy = (b.top + b.height / 2) - (t.y + t.h / 2);
      return 'translate(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px) rotate(' + q.rot + 'deg) scale(' + k.toFixed(4) + ')';
    }
    /** The full photo, decoded and ready (so it can go up without a blank moment). Keeps the last few. */
    const pending = {};
    function loadFull(id) {
      if (full[id]) return Promise.resolve(full[id]);
      if (pending[id]) return pending[id];
      pending[id] = api.invoke('wall:photo', { id: id, full: true }).then(function (url) {
        if (!url) return null;
        const img = new Image();
        img.src = url;
        return img.decode().then(function () {
          full[id] = img;
          fullOrder.push(id);
          while (fullOrder.length > 6) { const k = fullOrder.shift(); if (!open || open.id !== k) delete full[k]; }
          return img;
        });
      }).catch(function () { return null; }).then(function (img) { delete pending[id]; return img; });
      return pending[id];
    }
    function show(i, how) {
      const q = places[i], p = q && thumbs[q.id];
      if (!p) return;
      open = { i: i, id: q.id };
      clearTimeout(closing);
      const t = target(p.a);
      if (how === 'open') {
        // the big frame starts exactly over the print's photo, already showing it, and the print steps aside in
        // the same moment: nothing disappears, it just lifts off the wall
        o.board.querySelectorAll('.print.away').forEach(function (e) { e.classList.remove('away'); });
        const pr = o.board.querySelector('.print[data-i="' + i + '"]');
        stopSwing(pr);
        flatten(pr);
        V.classList.add('snap');
        place(t);
        frame.style.transform = fromPrint(i, t);
        setImage(best(q.id), true);
        V.classList.add('lit');
        if (pr) pr.classList.add('away');
        void frame.offsetWidth;
        V.classList.remove('snap');
        V.classList.add('open');
        frame.style.transform = '';
      } else {
        // the next one fades in over this one while the frame eases to its shape
        o.board.querySelectorAll('.print.away').forEach(function (e) { e.classList.remove('away'); });
        place(t);
        setImage(best(q.id), false);
      }
      V.querySelector('.vcount').textContent = (i + 1) + ' of ' + places.length;
      loadFull(q.id).then(function (img) { if (img && open && open.id === q.id) setImage(img, false); });
      // neighbours too, so stepping through is quick
      [i + 1, i - 1].forEach(function (j) { const n = places[(j + places.length) % places.length]; if (n) loadFull(n.id); });
      poke();
    }
    function step(d) { if (open && places.length > 1) show((open.i + d + places.length) % places.length, 'step'); }
    function close() {
      if (!open || !V) return;
      const i = open.i, q = places[i];
      open = null;
      clearTimeout(idle);
      const t = q && thumbs[q.id] ? target(thumbs[q.id].a) : null;
      // it flies back still showing, its spot on the wall empty until it lands; then the print is back at once
      // and the frame fades off it (hiding the small difference in the borders)
      o.board.querySelectorAll('.print.away').forEach(function (e) { e.classList.remove('away'); });
      const pr = o.board.querySelector('.print[data-i="' + i + '"]');
      if (pr) pr.classList.add('away');
      V.classList.remove('open');
      if (t) frame.style.transform = fromPrint(i, t);
      clearTimeout(closing);
      closing = setTimeout(function () {
        if (open) return;
        if (pr) pr.classList.remove('away');
        V.classList.remove('lit');
        closing = setTimeout(function () {
          if (open) return;
          V.classList.add('snap');
          frame.style.transform = 'scale(.6)';
        }, 240);
      }, 500);
    }
    /** Left alone for two minutes, it goes back on the wall. */
    function poke() { clearTimeout(idle); idle = setTimeout(close, 120000); }

    if (V && !o.still) {
      o.board.addEventListener('click', function (e) {
        const pr = e.target.closest('.print');
        if (pr) show(Number(pr.dataset.i), 'open');
      });
      V.addEventListener('click', function (e) {
        const b = e.target.closest('[data-v]');
        if (b) { e.stopPropagation(); if (b.dataset.v === 'close') close(); else step(b.dataset.v === 'next' ? 1 : -1); return; }
        close();
      });
      V.addEventListener('wheel', function (e) {
        if (!open) return;
        e.preventDefault();
        const t = Date.now();
        if (t - wheelAt < 320) return;
        wheelAt = t;
        step(e.deltaY > 0 ? 1 : -1);
      }, { passive: false });
      V.addEventListener('mousemove', poke);
      doc.addEventListener('keydown', function (e) {
        if (!open) return;
        if (e.key === 'Escape') close();
        else if (e.key === 'ArrowRight') step(1);
        else if (e.key === 'ArrowLeft') step(-1);
      });
    }

    // ---------- brushing past a pinned print ----------
    // Each brush gives it a push; it swings on its pin and dies away like a real photo on a board would:
    // angle(t) = sum of A * e^(-t/TAU) * sin(2 pi t / PERIOD), one term per push, so pushes add up naturally.
    const PERIOD = 1.05, TAU = 0.62, SPAN = 2.8;
    let mx = null, my = null, mt = 0, vx = 0, speed = 0;
    function angleAt(sw, t) {
      let a = 0;
      sw.kicks.forEach(function (k) {
        const s = (t - k.t) / 1000;
        if (s > 0) a += k.a * Math.exp(-s / TAU) * Math.sin(2 * Math.PI * s / PERIOD);
      });
      return a;
    }
    function brush(pr, dir, strength) {
      const card = pr.querySelector('.paper');
      if (!card || !card.animate) return;
      const now = performance.now();
      const sw = pr._swing || (pr._swing = { kicks: [], anim: null });
      sw.kicks = sw.kicks.filter(function (k) { return now - k.t < SPAN * 1000; }).slice(-3);
      // first swing peaks at about 0.67 of a: 2 to 7.5 degrees, harder for a quicker brush
      const peak = Math.max(1.6, Math.min(7.5, (2 + speed * 3) * strength));
      sw.kicks.push({ t: now, a: dir * peak / 0.67 });
      const frames = [];
      const N = Math.round(SPAN * 25);
      for (let k = 0; k <= N; k++) frames.push({ transform: 'rotate(' + angleAt(sw, now + k * SPAN * 1000 / N).toFixed(3) + 'deg)' });
      frames[N].transform = 'rotate(0deg)';
      if (sw.anim) sw.anim.cancel();
      sw.anim = card.animate(frames, { duration: SPAN * 1000, easing: 'linear' });
    }
    function stopSwing(pr) {
      if (pr && pr._swing) { if (pr._swing.anim) pr._swing.anim.cancel(); pr._swing.kicks = []; }
    }
    if (!o.still) {
      o.board.addEventListener('mousemove', function (e) {
        const t = performance.now();
        if (mx !== null && t > mt) {
          const dt = Math.max(8, t - mt);
          vx = (e.clientX - mx) / dt;
          speed = speed * 0.4 + 0.6 * Math.hypot(e.clientX - mx, e.clientY - my) / dt;
        }
        mx = e.clientX; my = e.clientY; mt = t;
      });
      // which way it's pushed: the way the pointer is going (a push to the right swings the bottom right)
      // (mouseover comes before the mousemove that caused it, so measure that move here)
      const push = function (e, pr, entering) {
        const t = performance.now();
        if (mx !== null) {
          const dt = Math.max(8, t - mt);
          vx = (e.clientX - mx) / dt;
          speed = Math.hypot(e.clientX - mx, e.clientY - my) / dt;
        }
        const r = pr.getBoundingClientRect(), cx = r.left + r.width / 2;
        const dir = Math.abs(vx) > 0.05 ? Math.sign(vx) : (entering ? (e.clientX < cx ? 1 : -1) : (e.clientX > cx ? 1 : -1));
        return -dir;   // the bottom swinging right is a turn the other way about the pin
      };
      o.board.addEventListener('mouseover', function (e) {
        if (open) return;
        const tp = e.target.closest('.print.taped');
        if (tp && !(e.relatedTarget && tp.contains(e.relatedTarget))) lift(tp, 1);
        const pr = e.target.closest('.print.pinned');
        if (!pr || (e.relatedTarget && pr.contains(e.relatedTarget))) return;
        brush(pr, push(e, pr, true), 1);
      });
      o.board.addEventListener('mouseout', function (e) {
        if (open || (V && e.relatedTarget && V.contains(e.relatedTarget))) return;   // the photo came up close: nothing brushed it
        const tp = e.target.closest('.print.taped');
        if (tp && !(e.relatedTarget && tp.contains(e.relatedTarget))) lift(tp, 0);
        const pr = e.target.closest('.print.pinned');
        if (!pr || (e.relatedTarget && pr.contains(e.relatedTarget))) return;
        brush(pr, push(e, pr, false), 0.45);
      });
    }

    let resizeT = 0;
    doc.defaultView.addEventListener('resize', function () { clearTimeout(resizeT); resizeT = setTimeout(function () { if (photos.length) relayout(); }, 150); });

    return {
      /** info: { on, sig } from the app's state. Loads the photos when they changed. */
      sync: function (info) {
        if (!info || !info.on) { if (sig !== null) { sig = null; close(); o.board.textContent = ''; } return; }
        if (info.sig === sig) return;
        sig = info.sig;
        loading = load(info).catch(function () { readyResolve(); });
      },
      relayout: function () { if (photos.length) relayout(); },
      close: close,
      ready: function () { return ready; }
    };
  }

  const api = { layout: layout, hash: hash, mount: mount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FocusWall = api;
})(this);
