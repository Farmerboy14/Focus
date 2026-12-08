'use strict';
// YouTube Music in a window of its own, inside Focus: signed in once (kept in its own private session), it plays on
// when the window is closed, and the player on the desktop and the phone controls it like any YouTube Music.
// The page gets nothing of Focus's (no preload); links that leave YouTube and Google open in the browser.

const HOME = 'https://music.youtube.com/';
const ALLOWED = /(^|\.)(youtube\.com|google\.com|gstatic\.com|googleusercontent\.com|ggpht\.com|ytimg\.com|googlevideo\.com|youtu\.be)$/i;

/** A plain Chrome user agent: Google won't sign in a browser that says it's Electron. */
function chromeAgent(ua) {
  return String(ua || '').replace(/\s(Electron|Focus|focus-pc)\/[^\s]+/g, '').replace(/\s+/g, ' ').trim();
}
function allowedUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' && ALLOWED.test(x.hostname); } catch (e) { return false; }
}

function makeYTMusic(o) {
  // o: { electron, log, settings(), save(), icon }
  const { BrowserWindow, session, shell, app } = o.electron;
  let win = null, quitting = false;

  function bounds() {
    const b = o.settings().ytmBounds;
    return b && b.width >= 400 && b.height >= 300 ? b : { width: 1180, height: 780 };
  }

  function open() {
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
    const ses = session.fromPartition('persist:ytmusic');
    ses.setUserAgent(chromeAgent(ses.getUserAgent()));
    ses.setPermissionRequestHandler(function (wc, perm, cb) { cb(perm === 'fullscreen' || perm === 'clipboard-sanitized-write'); });
    win = new BrowserWindow(Object.assign(bounds(), {
      title: 'YouTube Music', backgroundColor: '#030303', autoHideMenuBar: true, show: false, icon: o.icon,
      webPreferences: { session: ses, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false }
    }));
    win.removeMenu();
    const wc = win.webContents;
    wc.setWindowOpenHandler(function (d) {
      if (allowedUrl(d.url)) { wc.loadURL(d.url); return { action: 'deny' }; }
      if (/^https?:/i.test(d.url)) shell.openExternal(d.url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', function (e, url) {
      if (allowedUrl(url)) return;
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    });
    win.once('ready-to-show', function () { win.show(); });
    win.on('close', function (e) {
      // keep playing in the background; quitting Focus closes it for real
      try { o.settings().ytmBounds = win.getNormalBounds(); o.save(); } catch (er) { }
      if (!quitting) { e.preventDefault(); win.hide(); }
    });
    win.on('closed', function () { win = null; });
    win.loadURL(HOME).catch(function (e) { o.log('youtube music: ' + e.message); });
  }

  app.on('before-quit', function () { quitting = true; });

  return { open: open, isOpen: function () { return !!(win && !win.isDestroyed()); } };
}

module.exports = { makeYTMusic, chromeAgent, allowedUrl };
