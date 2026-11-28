const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function playerFixture(role, playing = false) {
  const elements = new Map();
  const requests = [];
  let player;
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: id === 'volume' ? '0.8' : '', hidden: false, paused: true, children: [],
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(name, handler) { this[name] = handler; },
      setAttribute() {}, removeAttribute() {}, pause() {}, play() { return Promise.resolve(); }
    });
    return elements.get(id);
  };
  const window = {
    YT: {
      PlayerState: { UNSTARTED: -1, PLAYING: 1, PAUSED: 2, CUED: 5 },
      Player: class {
        constructor(id, options) { this.events = options.events; this.status = playing ? 1 : 5; this.position = 0; this.pauses = 0; player = this; }
        setVolume() {}
        cueVideoById() { this.status = 5; }
        getDuration() { return 180; }
        getCurrentTime() { return this.position; }
        getPlayerState() { return this.status; }
        seekTo(position) { this.position = position; }
        playVideo() { this.status = 1; this.events.onStateChange({ data: 1 }); }
        pauseVideo() { this.pauses++; this.status = 2; this.events.onStateChange({ data: 2 }); }
      }
    }
  };
  const context = vm.createContext({
    window, navigator: {}, document: { getElementById: element, addEventListener() {} },
    sessionStorage: { getItem() { return null; } }, location: { search: '', origin: 'http://localhost' },
    URLSearchParams, setInterval() {}, setTimeout() {}, clearTimeout() {},
    fetch: async (url, options) => { requests.push({ url, ...JSON.parse(options.body) }); return { ok: true, json: async () => ({}) }; }
  });
  vm.runInContext(script, context);
  vm.runInContext(`state = { code: 'TEST', name: 'Room', me: { role: '${role}', status: 'approved' }, members: [], tracks: [{ id: 'song', name: 'Song', source: 'youtube', videoId: '0NFkK27sy8Q', duration: 180 }], current: 'song', playing: ${playing}, position: 0, serverTime: Date.now() }; session = { code: 'TEST', token: 'token' }; window.onYouTubeIframeAPIReady(); youtubeReady = true; youtubeTrack = 'song';`, context);
  return { player, requests, element };
}

test('host can start the shared room from the YouTube player', () => {
  const fixture = playerFixture('admin');
  fixture.player.playVideo();
  assert.equal(fixture.player.pauses, 0);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].action, 'play');
});

test('host can start the shared room from the app button', () => {
  const fixture = playerFixture('admin');
  fixture.element('play').click();
  assert.equal(fixture.player.pauses, 0);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].action, 'play');
});

test('host can pause the shared room from the YouTube player', () => {
  const fixture = playerFixture('admin', true);
  fixture.player.pauseVideo();
  assert.equal(fixture.player.status, 2);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].action, 'pause');
});

test('listeners and DJs cannot start or pause the shared room', () => {
  for (const role of ['listener', 'dj']) {
    const paused = playerFixture(role);
    paused.player.playVideo();
    assert.equal(paused.player.status, 2);
    assert.equal(paused.requests.length, 0);
    const playing = playerFixture(role, true);
    playing.player.pauseVideo();
    assert.equal(playing.player.status, 1);
    assert.equal(playing.requests.length, 0);
  }
});