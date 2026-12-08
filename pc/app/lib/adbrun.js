'use strict';
// Runs adb and collects what it says. input: a file path or a Buffer to send to it (for exec-in).
const fs = require('fs');
const { spawn } = require('child_process');

function makeAdbRun(adb) {
  // adb(): Promise<path to adb | null>
  return function run(args, opts) {
    opts = opts || {};
    return adb().then(function (exe) {
      if (!exe) return { code: -1, out: Buffer.alloc(0), err: 'no adb' };
      return new Promise(function (resolve) {
        let c;
        try { c = spawn(exe, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, out: Buffer.alloc(0), err: e.message }); return; }
        const out = [], err = [];
        let done = false;
        const t = setTimeout(function () { try { c.kill(); } catch (e) { } }, opts.ms || 20000);
        function finish(code) { if (done) return; done = true; clearTimeout(t); resolve({ code: code, out: Buffer.concat(out), err: Buffer.concat(err).toString() }); }
        c.stdout.on('data', function (d) { out.push(d); });
        c.stderr.on('data', function (d) { err.push(d); });
        c.on('error', function (e) { err.push(Buffer.from(e.message)); finish(-1); });
        c.on('exit', function (code) { finish(code); });
        c.stdin.on('error', function () { });
        if (Buffer.isBuffer(opts.input)) c.stdin.end(opts.input);
        else if (opts.input) { const r = fs.createReadStream(opts.input); r.on('error', function () { try { c.stdin.end(); } catch (e) { } }); r.pipe(c.stdin); }
        else c.stdin.end();
      });
    });
  };
}

module.exports = { makeAdbRun };
