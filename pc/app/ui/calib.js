// One screen's layer for "Line up your screens": draws the line and the instructions it's told to, and hands the
// mouse and keys back to the app (lib/calibrate.js runs the steps).
(function () {
  'use strict';
  const api = window.focusApp;
  const id = Number(new URLSearchParams(location.search).get('d'));
  const $ = function (x) { return document.getElementById(x); };
  let view = null;

  function act(a) { a.display = id; api.invoke('calib:act', a); }

  function paint() {
    const v = view || {};
    const line = $('line');
    line.classList.toggle('hidden', v.line == null);
    if (v.line != null) line.style.top = v.line + 'px';
    const tag = $('tag');
    tag.className = 'tag ' + (v.toward === 'left' ? 'left' : 'right');
    tag.textContent = v.label || (v.phone ? (v.toward === 'left' ? '← phone' : 'phone →') : (v.toward === 'left' ? '← other screen' : 'other screen →'));
    const marks = $('marks');
    marks.textContent = '';
    (v.marks || []).forEach(function (y) { const m = document.createElement('div'); m.className = 'mark'; m.style.top = y + 'px'; marks.appendChild(m); });
    const c = v.card;
    $('card').classList.toggle('hidden', !c);
    if (!c) return;
    $('step').textContent = c.step || '';
    $('title').textContent = c.title || '';
    $('text').textContent = c.text || '';
    $('err').textContent = c.error || '';
    $('err').classList.toggle('hidden', !c.error);
    $('hint').textContent = c.hint || '';
    $('edge').textContent = c.button || '';
    $('edge').classList.toggle('hidden', !c.button);
    // keep the card out of the way of the line; but while the line follows the mouse the card must stay still, or
    // it runs away from the mouse on its way to the card's button
    const still = !!v.follow;
    $('card').classList.toggle('still', still);
    $('card').classList.toggle('toright', still && v.toward !== 'left');
    $('card').classList.toggle('toleft', still && v.toward === 'left');
    $('card').classList.toggle('low', !still && v.line != null && v.line < window.innerHeight * 0.45);
  }

  $('edge').addEventListener('click', function () { act({ type: 'edge' }); });
  api.on('calib:view', function (v) { view = v; paint(); });

  document.addEventListener('mousemove', function (e) { if (view && (view.follow || view.track) && !e.target.closest('.card')) act({ type: 'move', y: e.clientY }); });
  document.addEventListener('click', function (e) { if (!e.target.closest('.card')) act({ type: 'click', y: e.clientY }); });
  document.addEventListener('wheel', function (e) { e.preventDefault(); act({ type: 'wheel', dy: e.deltaY }); }, { passive: false });
  document.addEventListener('keydown', function (e) {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Enter', 'Escape'].indexOf(e.key) < 0) return;
    e.preventDefault();
    act({ type: 'key', key: e.key, shift: e.shiftKey });
  });
})();
