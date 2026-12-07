// The week, as a grid you can edit with the mouse: seven day columns, blocks sized by their length.
// Click a block to edit it, drag it to slide it, drag its top or bottom edge to change when it starts or ends
// (a shared edge moves both blocks), click empty time to add one. Shift while dragging snaps to 5 minutes.
// The editing rules (ops) are plain functions so they can be tested in Node.
(function (root) {
  'use strict';
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const NAMES = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
  const MIN_LEN = 5;

  function pm(s) { const r = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return r ? +r[1] * 60 + +r[2] : -1; }
  function fm(m) { m = ((Math.round(m) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function prevDay(k) { return DAYS[(DAYS.indexOf(k) + 6) % 7]; }
  function nextDay(k) { return DAYS[(DAYS.indexOf(k) + 1) % 7]; }
  /** A block's span in minutes from its own midnight; a block past midnight ends after 1440. */
  function span(b) { const s = pm(b.start); let e = pm(b.end); if (e <= s) e += 1440; return [s, e]; }
  function sortDay(list) { return list.slice().sort(function (a, b) { return pm(a.start) - pm(b.start); }); }

  /**
   * What a day's column shows: the tail of the night before (if a block ran past midnight), then the day's own
   * blocks. Each segment knows the block it belongs to: { day, i, s, e, tail, cont }.
   */
  function segments(days, k) {
    const out = [];
    const pk = prevDay(k);
    (days[pk] || []).forEach(function (b, i) {
      const sp = span(b);
      if (sp[1] > 1440) out.push({ day: pk, i: i, s: 0, e: Math.min(1440, sp[1] - 1440), tail: true, cont: false, b: b });
    });
    (days[k] || []).forEach(function (b, i) {
      const sp = span(b);
      out.push({ day: k, i: i, s: sp[0], e: Math.min(1440, sp[1]), tail: false, cont: sp[1] > 1440, b: b });
    });
    return out.sort(function (a, b) { return a.s - b.s || (a.tail ? -1 : 1); });
  }

  function setStart(days, day, i, m) { const b = days[day][i]; b.start = fm(m); }
  // m is minutes in the column of `col`; a tail's end lives on the day before.
  function setEnd(days, seg, m) { days[seg.day][seg.i].end = fm(m); }

  /**
   * Drags. kind: 'end' (bottom edge), 'start' (top edge) or 'move' (the whole block), on segment index n of
   * column `col`, to minute t (for move: the new start). Returns { days: changed day lists } or null if nothing moved.
   * A neighbour that touches the edge moves with it; one with a gap stops the drag at its edge.
   */
  function drag(daysIn, col, n, kind, t) {
    const days = clone(daysIn);
    const segs = segments(days, col);
    const g = segs[n];
    if (!g) return null;
    const prev = segs[n - 1], next = segs[n + 1];
    const touchPrev = prev && prev.e === g.s, touchNext = next && next.s === g.e;
    const changed = {};
    const mark = function (d) { changed[d] = true; };
    if (kind === 'end') {
      if (g.cont) return null;                                  // its end is in tomorrow's column
      let lo = g.s + MIN_LEN, hi = next ? (touchNext ? next.e - MIN_LEN : next.s) : 1440;
      if (next && touchNext && next.cont) hi = 1440 - MIN_LEN;
      t = Math.max(lo, Math.min(hi, t));
      if (t === g.e) return null;
      setEnd(days, g, t); mark(g.day);
      if (touchNext) { setStart(days, next.day, next.i, t); mark(next.day); }
    } else if (kind === 'start') {
      if (g.tail) return null;                                  // a tail starts at midnight; its start is yesterday
      let lo = prev ? (touchPrev ? prev.s + MIN_LEN : prev.e) : 0, hi = g.e - MIN_LEN;
      if (g.cont) hi = 1440 - MIN_LEN;
      t = Math.max(lo, Math.min(hi, t));
      if (t === g.s) return null;
      setStart(days, g.day, g.i, t); mark(g.day);
      if (touchPrev) { setEnd(days, prev, t); mark(prev.day); }
    } else if (kind === 'move') {
      if (g.tail || g.cont) return null;                        // overnight blocks change by their edges
      const len = g.e - g.s;
      let lo = prev ? (touchPrev ? prev.s + MIN_LEN : prev.e) : 0;
      let hi = (next ? (touchNext ? (next.cont ? 1440 - MIN_LEN : next.e - MIN_LEN) : next.s) : 1440) - len;
      t = Math.max(lo, Math.min(hi, t));
      if (t === g.s) return null;
      setStart(days, g.day, g.i, t); days[g.day][g.i].end = fm(t + len); mark(g.day);
      if (touchPrev) { setEnd(days, prev, t); mark(prev.day); }
      if (touchNext) { setStart(days, next.day, next.i, t + len); mark(next.day); }
    }
    const out = {};
    Object.keys(changed).forEach(function (d) { out[d] = sortDay(days[d]); });
    return out;
  }

  /**
   * Puts block nb on day k (replacing index `skip` when editing), cutting it out of whatever it overlaps:
   * a block it covers goes, one it overlaps is shortened, one it sits inside is split in two around it.
   * The night before's block is shortened too if it ran into this time. Returns the changed day lists.
   */
  function place(daysIn, k, nb, skip) {
    const days = clone(daysIn);
    const list = (days[k] || []).filter(function (b, i) { return i !== skip; });
    const ns = span(nb)[0], ne = span(nb)[1];
    const out = [];
    list.forEach(function (b) {
      const sp = span(b), s = sp[0], e = sp[1];
      if (e <= ns || s >= ne) { out.push(b); return; }
      if (s < ns) out.push(Object.assign({}, b, { end: fm(ns) }));
      if (e > ne && ne < 1440) out.push(Object.assign({}, b, { start: fm(ne) }));   // pieces after midnight are dropped
    });
    out.push(nb);
    const res = {};
    res[k] = sortDay(out);
    // the night before running into this morning
    const pk = prevDay(k);
    if (pk !== k && ns < 1440) {
      let touched = false;
      const pl = (days[pk] || []).map(function (b) {
        const sp = span(b);
        if (sp[1] > 1440 && sp[1] - 1440 > ns) { touched = true; return Object.assign({}, b, { end: fm(ns) }); }
        return b;
      });
      if (touched) res[pk] = pl;
    }
    // and a block of ours running past midnight into tomorrow's first blocks
    if (ne > 1440) {
      const nk = nextDay(k), cut = ne - 1440;
      const nl = [];
      let touched = false;
      (days[nk] || []).forEach(function (b) {
        const sp = span(b);
        if (sp[0] >= cut) { nl.push(b); return; }
        touched = true;
        if (sp[1] > cut) nl.push(Object.assign({}, b, { start: fm(cut) }));
      });
      if (touched) res[nk] = sortDay(nl);
    }
    return res;
  }

  /** Copy day `from` onto each of `to`. */
  function copyDay(days, from, to) {
    const out = {};
    to.forEach(function (k) { if (k !== from) out[k] = clone(days[from] || []); });
    return out;
  }

  /** Where a new block clicked at minute m should go: from m (snapped) for an hour, or up to the next block. */
  function newAt(days, k, m) {
    const segs = segments(days, k);
    const s = Math.max(0, Math.min(1440 - 15, m));
    let e = Math.min(1440, s + 60);
    segs.forEach(function (g) { if (g.s >= s && g.s < e) e = g.s; });
    if (e - s < 15) e = Math.min(1440, s + 15);
    return { s: s, e: e };
  }

  // ---------------------------------------------------------------- the grid on screen

  function mount(host, opt) {
    const doc = host.ownerDocument;
    const mk = function (tag, cls, text) { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    let days = {}, ppm = 1.15, today = 'mon', nowMin = 0, names = {}, dragging = null, scrolled = false;

    host.classList.add('wk');
    const head = mk('div', 'wk-head');
    const gutterHead = mk('div', 'wk-gh');
    head.appendChild(gutterHead);
    const body = mk('div', 'wk-body');
    const inner = mk('div', 'wk-inner');
    const gutter = mk('div', 'wk-gutter');
    inner.appendChild(gutter);
    const cols = {};
    const heads = {};
    DAYS.forEach(function (k) {
      const h = mk('div', 'wk-dh');
      const name = mk('span', 'wk-dn', NAMES[k].slice(0, 3));
      const more = mk('button', 'wk-more plain', '⋯');
      more.title = 'Copy ' + NAMES[k] + ' to other days';
      more.setAttribute('aria-label', more.title);
      more.addEventListener('click', function (e) { e.stopPropagation(); opt.onDayMenu && opt.onDayMenu(k, more); });
      h.appendChild(name); h.appendChild(more);
      head.appendChild(h); heads[k] = h;
      const c = mk('div', 'wk-col');
      c.dataset.day = k;
      inner.appendChild(c); cols[k] = c;
      c.addEventListener('mousedown', function (e) { if (e.target === c && e.button === 0) startNew(k, e); });
    });
    for (let h = 0; h < 24; h++) {
      const l = mk('div', 'wk-hr', h === 0 ? '' : (h % 12 || 12) + (h < 12 ? ' AM' : ' PM'));
      l.style.top = (h * 60 * ppm) + 'px';
      gutter.appendChild(l);
    }
    body.appendChild(inner);
    host.appendChild(head);
    host.appendChild(body);
    inner.style.height = (1440 * ppm) + 'px';
    const nowLine = mk('div', 'wk-now');

    function minAt(col, clientY, fine) {
      const r = cols[col].getBoundingClientRect();
      const m = (clientY - r.top) / ppm;
      const step = fine ? 5 : 15;
      return Math.max(0, Math.min(1440, Math.round(m / step) * step));
    }
    function short(m) { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60); return (h % 12 || 12) + ':' + String(m % 60).padStart(2, '0'); }
    function label(m) { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60), mm = m % 60; return (h % 12 || 12) + ':' + String(mm).padStart(2, '0') + (h < 12 ? ' AM' : ' PM'); }

    function render() {
      DAYS.forEach(function (k) {
        heads[k].classList.toggle('today', k === today);
        const c = cols[k];
        c.textContent = '';
        c.classList.toggle('today', k === today);
        segments(days, k).forEach(function (g, n) {
          const b = g.b, len = g.e - g.s;
          const el = mk('div', 'wk-b p-' + b.preset + (g.tail ? ' tail' : '') + (g.cont ? ' cont' : '') + (len < 25 ? ' tiny' : len < 45 ? ' short' : ''));
          el.style.top = (g.s * ppm) + 'px';
          el.style.height = Math.max(3, len * ppm - 2) + 'px';
          const sp = span(b);
          el.title = b.title + '\n' + label(sp[0]) + ' – ' + label(sp[1]) + (names[b.preset] ? ' · ' + names[b.preset] : '') + (b.note ? '\n' + b.note : '');
          el.appendChild(mk('span', 'wk-t', b.title));
          if (len >= 45) el.appendChild(mk('span', 'wk-tm', short(sp[0]) + ' – ' + short(sp[1])));
          if (!g.tail) { const top = mk('i', 'wk-h top'); top.dataset.kind = 'start'; el.appendChild(top); }
          if (!g.cont) { const bot = mk('i', 'wk-h bot'); bot.dataset.kind = 'end'; el.appendChild(bot); }
          el.addEventListener('mousedown', function (e) {
            if (e.button !== 0) return;
            e.preventDefault();
            const kind = e.target.dataset && e.target.dataset.kind ? e.target.dataset.kind : 'move';
            dragging = { col: k, n: n, kind: kind, y0: e.clientY, s0: g.s, e0: g.e, el: el, moved: false, g: g, preview: null };
          });
          c.appendChild(el);
        });
        if (k === today) { nowLine.style.top = (nowMin * ppm) + 'px'; c.appendChild(nowLine); }
      });
      if (!scrolled && body.clientHeight) { body.scrollTop = Math.max(0, 6 * 60 * ppm - 12); scrolled = true; }
    }

    function startNew(k, e) {
      const m = minAt(k, e.clientY, e.shiftKey);
      const r = newAt(days, k, Math.floor(m / 15) * 15);
      opt.onNew && opt.onNew(k, r.s, r.e);
    }

    // While dragging, the block (and the neighbour that shares the edge) follow the mouse; we save on release.
    function onMove(e) {
      if (!dragging) return;
      const d = dragging;
      if (!d.moved && Math.abs(e.clientY - d.y0) < 4) return;
      d.moved = true;
      host.classList.add('dragging');
      const step = e.shiftKey ? 5 : 15;
      const dm = Math.round(((e.clientY - d.y0) / ppm) / step) * step;
      let t;
      if (d.kind === 'end') t = d.e0 + dm; else t = d.s0 + dm;
      const res = drag(days, d.col, d.n, d.kind, t);
      d.preview = res;
      // show it
      const view = Object.assign({}, days, res || {});
      const seg = segments(view, d.col).filter(function (g) { return g.day === d.g.day && g.i === d.g.i; })[0];
      paintPreview(view);
      if (seg) opt.onDragTip && opt.onDragTip(label(span(seg.b)[0]) + ' – ' + label(span(seg.b)[1]), e.clientX, e.clientY);
    }
    function paintPreview(view) {
      const keep = days;
      days = view; render(); days = keep;
      host.classList.add('dragging');
    }
    function onUp() {
      if (!dragging) return;
      const d = dragging;
      dragging = null;
      host.classList.remove('dragging');
      opt.onDragTip && opt.onDragTip(null);
      if (!d.moved) { if (opt.onOpen) opt.onOpen(d.g.day, d.g.i); return; }
      if (d.preview) opt.onChange && opt.onChange(d.preview, d.g.b.title + (d.kind === 'move' ? ' moved.' : ' changed.'));
      else render();
    }
    doc.addEventListener('mousemove', onMove);
    doc.addEventListener('mouseup', onUp);

    return {
      set: function (s) {
        days = s.days || {}; today = s.today || today; nowMin = s.nowMin == null ? nowMin : s.nowMin; names = s.names || names;
        if (!dragging) render();
      },
      scrollToNow: function () { body.scrollTop = Math.max(0, nowMin * ppm - body.clientHeight / 2); },
      el: host
    };
  }

  const api = { segments: segments, drag: drag, place: place, copyDay: copyDay, newAt: newAt, span: span, fm: fm, pm: pm, DAYS: DAYS, NAMES: NAMES, mount: mount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FocusWeekGrid = api;
})(this);
