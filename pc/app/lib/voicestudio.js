'use strict';
// VoiceStudio (the local voice app on this PC) reading the Bible aloud. It serves an OpenAI-style speech API on
// 127.0.0.1:3900 that needs no key from this PC: POST /v1/audio/speech { model, voice, input, response_format }
// gives back the audio, and GET /v1/audio/voices lists its voices. Focus asks from here (the main process), one
// verse at a time, and the Bible page plays them.
const http = require('http');

const HOST = '127.0.0.1', PORT = 3900;

function request(method, path, body, ms, port) {
  return new Promise(function (resolve, reject) {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: HOST, port: port || PORT, path: path, method: method,
      headers: Object.assign({ Accept: '*/*' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {})
    }, function (res) {
      const parts = [];
      res.on('data', function (c) { parts.push(c); });
      res.on('end', function () { resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), buf: Buffer.concat(parts) }); });
      res.on('error', reject);
    });
    req.setTimeout(ms, function () { req.destroy(new Error('VoiceStudio took too long')); });
    req.on('error', function (e) {
      reject(e && e.code === 'ECONNREFUSED' ? Object.assign(new Error('VoiceStudio isn\'t running (nothing answers on 127.0.0.1:' + (port || PORT) + ')'), { code: 'off' }) : e);
    });
    if (data) req.write(data);
    req.end();
  });
}

/** Whatever shape the voice list comes in, the voices in it: [{ id, name }]. */
function parseVoices(j) {
  let list = j;
  if (list && !Array.isArray(list) && typeof list === 'object') {
    list = list.voices || list.profiles || list.data || list.items || list.results ||
      Object.keys(list).map(function (k) { return typeof list[k] === 'object' && list[k] ? Object.assign({ id: k }, list[k]) : { id: k, name: String(list[k]) }; });
  }
  if (!Array.isArray(list)) return [];
  const seen = {}, out = [];
  list.forEach(function (v) {
    let id, name;
    if (typeof v === 'string') { id = v; name = v; }
    else if (v && typeof v === 'object') {
      id = v.id || v.profile_id || v.voice_id || v.voice || v.name;
      name = v.name || v.display_name || v.label || v.title || id;
      const by = v.engine || v.provider;
      if (by && name && String(name).indexOf(by) < 0) name = name + ' · ' + by;
    }
    if (id == null) return;
    id = String(id).slice(0, 200);
    if (seen[id]) return;
    seen[id] = true;
    out.push({ id: id, name: String(name || id).slice(0, 120) });
  });
  return out;
}

function errorText(r) {
  try {
    const j = JSON.parse(r.buf.toString('utf8'));
    const m = (j.error && (j.error.message || j.error)) || j.detail || j.message;
    if (m) return typeof m === 'string' ? m : JSON.stringify(m);
  } catch (e) { }
  return 'VoiceStudio said ' + r.status;
}

async function voices(port) {
  const r = await request('GET', '/v1/audio/voices', null, 8000, port);
  if (r.status !== 200) throw new Error(errorText(r));
  return parseVoices(JSON.parse(r.buf.toString('utf8') || '[]'));
}

/** The audio of `text` in `voice` (mp3). */
async function speak(text, voice, port) {
  const r = await request('POST', '/v1/audio/speech', {
    model: 'tts-1', voice: voice || 'default', input: String(text).slice(0, 4000), response_format: 'mp3'
  }, 180000, port);
  if (r.status !== 200) throw new Error(errorText(r));
  if (r.buf.length < 100 || /json|text/.test(r.type)) throw new Error('VoiceStudio sent no audio' + (r.buf.length ? ': ' + r.buf.toString('utf8').slice(0, 160) : ''));
  return r.buf;
}

/** How a verse is said: "1 Samuel" as "First Samuel", and the chapter named before its first verse. */
function spoken(book, chapter, verse, text) {
  const name = String(book).replace(/^1 /, 'First ').replace(/^2 /, 'Second ').replace(/^3 /, 'Third ');
  const head = verse === 1 ? (name === 'Psalms' ? 'Psalm ' + chapter : name + ', chapter ' + chapter) + '. ' : '';
  return head + String(text).replace(/\s+/g, ' ').trim();
}

module.exports = { voices, speak, parseVoices, spoken, PORT };
