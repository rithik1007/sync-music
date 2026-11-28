const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function audioFixture(duration = 42) {
  const elements = new Map();
  const requests = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: id === 'volume' ? '0.8' : '', hidden: false, paused: true, readyState: 1, currentTime: 0, children: [],
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(name, handler) { this[name] = handler; },
      setAttribute() {}, removeAttribute() {}, pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); }
    });
    return elements.get(id);
  };
  const context = vm.createContext({
    window: {}, navigator: {},
    document: {
      getElementById: element, addEventListener() {},
      createElement() {
        return { duration, set src(value) { if (duration) this.onloadedmetadata(); else this.onerror(); } };
      }
    },
    sessionStorage: { getItem() { return null; } }, location: { search: '', origin: 'http://localhost' },
    URL: { createObjectURL() { return 'blob:test'; }, revokeObjectURL() {} }, URLSearchParams,
    setInterval() {}, setTimeout() { return 1; }, clearTimeout() {},
    fetch: async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({}) }; }
  });
  vm.runInContext(script, context);
  vm.runInContext("state = { code: 'TEST', name: 'Room', me: { role: 'admin', status: 'approved' }, members: [], tracks: [{ id: 'song', name: 'Song', source: 'upload', duration: 180 }], current: 'song', playing: false, position: 0, serverTime: Date.now() }; session = { code: 'TEST', token: 'token' };", context);
  return { context, element, requests };
}

test('phone audio with a missing MIME type is uploaded using its extension', async () => {
  const fixture = audioFixture();
  const file = { name: 'music.M4A', type: '', size: 1024 };
  await fixture.element('upload').change({ target: { files: [file], value: 'music.M4A' } });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].options.headers['Content-Type'], 'audio/mp4');
  assert.equal(fixture.requests[0].options.headers['X-Track-Duration'], '42');
});

test('unreadable audio is not uploaded', async () => {
  const fixture = audioFixture(0);
  await fixture.element('upload').change({ target: { files: [{ name: 'music.mp3', type: 'audio/mpeg', size: 1024 }], value: 'music.mp3' } });
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.element('toast').textContent, 'Your browser could not read this audio file');
});

test('oversized audio is rejected before upload', async () => {
  const fixture = audioFixture();
  await fixture.element('upload').change({ target: { files: [{ name: 'music.mp3', type: 'audio/mpeg', size: 30 * 1024 * 1024 + 1 }], value: 'music.mp3' } });
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.element('toast').textContent, 'Tracks must be 30 MB or smaller');
});

test('host playback is not paused before the shared play command is sent', async () => {
  const fixture = audioFixture();
  const audio = fixture.element('audio');
  let pauses = 0;
  audio.pause = () => { pauses++; audio.paused = true; };
  audio.play = () => { audio.paused = false; vm.runInContext('syncAudio()', fixture.context); return Promise.resolve(); };
  await fixture.element('play').click();
  assert.equal(pauses, 0);
  assert.equal(JSON.parse(fixture.requests[0].options.body).action, 'play');
});

test('an approved listener loads a track that was already queued', () => {
  const fixture = audioFixture();
  vm.runInContext("state.me = { id: 'guest', role: 'listener', status: 'pending' }; updateState({ code: 'TEST', name: 'Room', me: { id: 'guest', role: 'listener', status: 'approved' }, members: [], tracks: [{ id: 'song', name: 'Song', source: 'upload', duration: 180 }], current: 'song', playing: false, position: 0, serverTime: Date.now() });", fixture.context);
  assert.match(fixture.element('audio').src, /^\/api\/rooms\/TEST\/audio\/song\?token=/);
});