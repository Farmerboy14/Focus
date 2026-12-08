'use strict';
// "Open YouTube Music": your own installed YouTube Music app (signed in already), found from the name Windows gives
// its media session (media.js reports them; music.js remembers it). Until Focus has seen it play, it opens
// music.youtube.com in your browser instead. (Signing in to Google inside a Focus window isn't possible: Google
// refuses sign-ins from embedded browsers.)
const { spawn } = require('child_process');

const HOME = 'https://music.youtube.com/';
// Chrome's (or Edge's) name for an installed YouTube Music, e.g. Chrome._crx_cinhiknlkffjgod.UserData.Profile1
const APP = /^(Chrome|MSEdge|Chromium|Brave)[\w.-]*_crx_cinhi(mbnkkaeohfgghhklp)?knlkffjgod[\w.!-]*$/;

/** The installed YouTube Music among Windows' media sessions, or ''. */
function findApp(ids) { return (ids || []).filter(function (id) { return APP.test(String(id)); })[0] || ''; }

function makeYTMusic(o) {
  // o: { electron, log, settings(), save() }
  const { shell } = o.electron;

  /** Remembers the installed app's name when Windows reports it. */
  function seen(ids) {
    const id = findApp(ids);
    if (id && o.settings().ytmApp !== id) { o.settings().ytmApp = id; o.save(); o.log('youtube music: the installed app is ' + id); }
  }

  function open() {
    const id = o.settings().ytmApp;
    if (process.platform === 'win32' && id && APP.test(id)) {
      try {
        const c = spawn('explorer.exe', ['shell:AppsFolder\\' + id], { windowsHide: true, detached: true, stdio: 'ignore' });
        c.on('error', function () { shell.openExternal(HOME); });
        c.unref();
        return 'app';
      } catch (e) { }
    }
    shell.openExternal(HOME);
    return 'browser';
  }

  return { open: open, seen: seen };
}

module.exports = { makeYTMusic, findApp, APP, HOME };
