'use strict';
// VoiceStudio: the voice list in whatever shape it comes, speech asked for the right way, its errors passed on,
// and "isn't running" when nothing answers.
const assert = require('assert');
const http = require('http');
const V = require('../app/lib/voicestudio');

assert.deepStrictEqual(V.parseVoices([{ id: 'p1', name: 'Grandpa' }, { profile_id: 'p2', display_name: 'Narrator', engine: 'kokoro' }, 'plain', { id: 'p1' }]),
  [{ id: 'p1', name: 'Grandpa' }, { id: 'p2', name: 'Narrator · kokoro' }, { id: 'plain', name: 'plain' }]);
assert.deepStrictEqual(V.parseVoices({ voices: [{ voice_id: 'a' }] }), [{ id: 'a', name: 'a' }]);
assert.deepStrictEqual(V.parseVoices({ data: [{ name: 'Bob' }] }), [{ id: 'Bob', name: 'Bob' }]);
assert.deepStrictEqual(V.parseVoices({ x1: { name: 'Ann' }, x2: 'Ben' }), [{ id: 'x1', name: 'Ann' }, { id: 'x2', name: 'Ben' }]);
assert.deepStrictEqual(V.parseVoices(null), []);
assert.strictEqual(V.spoken('1 Samuel', 3, 1, 'And the  child Samuel ministered'), 'First Samuel, chapter 3. And the child Samuel ministered');
assert.strictEqual(V.spoken('Psalms', 23, 1, 'The LORD is my shepherd'), 'Psalm 23. The LORD is my shepherd');
assert.strictEqual(V.spoken('John', 3, 16, ' For God so loved '), 'For God so loved');

(async function () {
  const seen = [];
  const srv = http.createServer(function (req, res) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', function () {
      seen.push(req.method + ' ' + req.url + ' ' + body);
      if (req.url === '/v1/audio/voices') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ voices: [{ id: 'v9', name: 'Warm' }] })); }
      if (req.url === '/v1/audio/speech') {
        const j = JSON.parse(body);
        if (j.voice === 'broken') { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ error: { message: 'no such voice' } })); }
        res.setHeader('Content-Type', 'audio/mpeg'); return res.end(Buffer.alloc(2000, 7));
      }
      res.statusCode = 404; res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  assert.deepStrictEqual(await V.voices(port), [{ id: 'v9', name: 'Warm' }]);
  const mp3 = await V.speak('In the beginning', 'v9', port);
  assert.strictEqual(mp3.length, 2000);
  const asked = JSON.parse(seen[1].split(' ').slice(2).join(' '));
  assert.deepStrictEqual(asked, { model: 'tts-1', voice: 'v9', input: 'In the beginning', response_format: 'mp3' });
  await V.speak('x', '', port);
  assert.strictEqual(JSON.parse(seen[2].split(' ').slice(2).join(' ')).voice, 'default', 'no voice picked: VoiceStudio\'s default');
  await assert.rejects(V.speak('x', 'broken', port), /no such voice/);
  srv.close();
  // nothing running there
  await assert.rejects(V.voices(port), function (e) { return e.code === 'off' && /isn't running/.test(e.message); });
  console.log('voicestudio: ok');
})().catch((e) => { console.error(e); process.exit(1); });
