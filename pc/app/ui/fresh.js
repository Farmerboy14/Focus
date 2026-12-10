// The stack of new files from the phone. Each card drags out as a real file; double-click opens it; × puts it away.
(function () {
  'use strict';
  const api = window.focusApp;
  const stack = document.getElementById('stack');

  function ago(at) {
    const m = Math.round((Date.now() - at) / 60000);
    return m < 1 ? 'JUST NOW' : m + ' MIN AGO';
  }
  function size(b) { return b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB'; }

  function paint(items) {
    stack.textContent = '';
    items.slice().reverse().forEach(function (f) {
      const c = document.createElement('div');
      c.className = 'card' + (f.pending ? ' pending' : '');
      c.draggable = !f.pending;
      c.title = f.pending ? 'Coming from your phone' : f.name + '\nDrag it onto your PC, or double-click to open it.';
      const pic = document.createElement('div');
      pic.className = 'pic' + (f.thumb ? ' has' : '');
      if (f.thumb) pic.style.backgroundImage = 'url("' + f.thumb + '")';
      pic.textContent = f.pending ? '' : (f.name.split('.').pop() || '').slice(0, 5);
      const t = document.createElement('div');
      t.className = 'txt';
      const n = document.createElement('span'); n.className = 'name'; n.textContent = f.name;
      const s = document.createElement('span'); s.className = 'sub'; s.textContent = f.pending ? 'FROM YOUR PHONE' : ago(f.at) + ' · ' + size(f.size);
      t.appendChild(n); t.appendChild(s);
      if (!f.pending && f.kind === 'image') {
        const wp = document.createElement('button');
        wp.className = 'wp plain'; wp.type = 'button'; wp.textContent = 'Make it my wallpaper';
        wp.addEventListener('click', function (e) {
          e.stopPropagation();
          wp.textContent = 'Setting…';
          api.invoke('fresh:wallpaper', f.id).then(function (r) { wp.textContent = r && r.ok ? 'Your wallpaper ✓' : (r && r.error) || 'Couldn\'t'; });
        });
        t.appendChild(wp);
      }
      const x = document.createElement('button');
      x.className = 'x plain'; x.title = 'Put it away'; x.setAttribute('aria-label', 'Put it away');
      x.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      x.addEventListener('click', function (e) { e.stopPropagation(); api.invoke('fresh:dismiss', f.id); });
      c.addEventListener('dragstart', function (e) { e.preventDefault(); api.dragFile(f.id); });
      c.addEventListener('dblclick', function () { api.invoke('phone:openfile', f.id); });
      c.appendChild(pic); c.appendChild(t);
      if (!f.pending) c.appendChild(x);
      stack.appendChild(c);
    });
  }

  api.on('fresh:items', paint);
  api.invoke('theme:photo').then(function (url) {
    if (!url) return;
    const img = new Image(); img.src = url;
    return img.decode().then(function () { window.FocusPalette.apply(window.FocusPalette.fromImage(img)); });
  }).catch(function () { });
})();
