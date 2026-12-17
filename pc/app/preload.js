'use strict';
// The only bridge between the windows and the app. Pages get window.focusApp with a fixed set of calls.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CALLS = [
  'state:get', 'sched:set', 'sched:plan', 'pc:set', 'steps:set', 'settings:set', 'pair:new', 'clip:send',
  'bible:text', 'bible:phone', 'journal:unlock', 'journal:save', 'pause:start', 'pause:end', 'update:check',
  'update:restart', 'procs:refresh', 'log:open', 'win:minimize', 'win:close', 'win:fullscreen', 'widget:move',
  'widget:open', 'notnow:pass', 'notnow:close', 'notnow:back', 'desk:drawn', 'phone:collapse', 'phone:shrunk', 'phone:retry', 'phone:choose', 'phone:files', 'phone:fetch', 'phone:openfile', 'phone:push', 'fresh:dismiss', 'phonebeside:state', 'desk:image', 'desk:cloudinfo', 'theme:pick', 'theme:save', 'theme:photo', 'flights:get', 'flights:detail', 'desk:action', 'calib:start', 'calib:act', 'calib:forget', 'music:get', 'music:do', 'music:open', 'frame:open', 'frame:close', 'frame:save', 'wall:list', 'wall:photo', 'wall:add', 'wall:folder', 'voice:voices', 'voice:speak'
];
const EVENTS = ['state', 'nav', 'notnow:show', 'fullscreen', 'phone:show', 'phone:shrink', 'phone:status', 'phone:file', 'phone:sending', 'fresh:items', 'desk:pause', 'desk:clouds', 'desk:maps', 'calib:view', 'calib:done', 'music', 'music:level'];

contextBridge.exposeInMainWorld('focusApp', {
  invoke: function (name, arg) {
    if (CALLS.indexOf(name) < 0) return Promise.reject(new Error('unknown call ' + name));
    return ipcRenderer.invoke(name, arg);
  },
  /** Starts dragging one of the phone's files out of the panel (a real file drag, handled by the app). */
  dragFile: function (id) { ipcRenderer.send('phone:drag', String(id)); },
  /** The paths of files dropped on a page. */
  pathsOf: function (files) {
    const out = [];
    for (let i = 0; i < (files ? files.length : 0); i++) { try { const p = webUtils.getPathForFile(files[i]); if (p) out.push(p); } catch (e) { } }
    return out;
  },
  on: function (name, cb) {
    if (EVENTS.indexOf(name) < 0) return;
    ipcRenderer.on(name, function (e, data) { cb(data); });
  }
});
