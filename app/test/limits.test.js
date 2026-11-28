const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function startServer(context, extraEnv = {}) {
  const port = await availablePort();
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  context.after(() => server.kill());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', code => reject(new Error(`Server exited before starting: ${code}`)));
    server.stdout.once('data', resolve);
  });
  return `http://127.0.0.1:${port}`;
}

test('room limits and role enforcement', async context => {
  const base = await startServer(context);
  const json = async (url, input, token) => {
    const response = await fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Room-Token': token } : {}) },
      body: JSON.stringify(input)
    });
    return { status: response.status, data: await response.json() };
  };
  const host = (await json('/api/rooms', { name: 'Host', roomName: 'Test' })).data;
  assert.match(host.code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
  const room = `/api/rooms/${host.code}`;
  const guest = (await json(`${room}/join`, { name: 'Guest' })).data;
  const guestState = await (await fetch(base + `${room}/state`, { headers: { 'X-Room-Token': guest.token } })).json();
  assert.equal((await json(`${room}/command`, { action: 'approve', memberId: guestState.me.id }, host.token)).status, 200);
  assert.equal((await json(`${room}/youtube`, { url: 'https://youtu.be/0NFkK27sy8Q' }, guest.token)).status, 403);
  assert.equal((await json(`${room}/command`, { action: 'pause' }, guest.token)).status, 403);

  const streams = await Promise.all(Array.from({ length: 3 }, () => fetch(base + `${room}/events?token=${host.token}`)));
  assert.ok(streams.every(response => response.status === 200));
  const extraStream = await fetch(base + `${room}/events?token=${host.token}`);
  assert.equal(extraStream.status, 429);
  await Promise.all(streams.map(response => response.body.cancel()));

  const uploaded = await fetch(base + `${room}/upload`, { method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-Room-Token': host.token }, body: new Uint8Array([1, 2, 3]) });
  assert.equal(uploaded.status, 201);
  assert.equal((await json(`${room}/command`, { action: 'role', memberId: guestState.me.id }, host.token)).status, 200);
  assert.equal((await json(`${room}/command`, { action: 'play' }, guest.token)).status, 403);
  assert.equal((await json(`${room}/command`, { action: 'play' }, host.token)).status, 200);
  assert.equal((await json(`${room}/command`, { action: 'pause' }, guest.token)).status, 403);
  assert.equal((await json(`${room}/command`, { action: 'pause' }, host.token)).status, 200);
  const oversized = await new Promise((resolve, reject) => {
    const request = http.request(base + `${room}/upload`, { method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-Room-Token': host.token, 'Content-Length': String(30 * 1024 * 1024 + 1) } }, response => {
      response.resume();
      response.on('end', () => { resolve(response.statusCode); request.destroy(); });
    });
    request.on('error', reject);
    request.flushHeaders();
  });
  assert.equal(oversized, 413);

  const additions = await Promise.all(Array.from({ length: 60 }, () => json(`${room}/youtube`, { url: 'https://youtu.be/0NFkK27sy8Q' }, host.token)));
  assert.equal(additions.filter(result => result.status === 201).length, 49);
  assert.equal(additions.filter(result => result.status === 429).length, 11);
  const upload = await fetch(base + `${room}/upload`, { method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-Room-Token': host.token }, body: new Uint8Array([1, 2, 3]) });
  assert.equal(upload.status, 429);

  const creation = await Promise.all(Array.from({ length: 15 }, (_, index) => json('/api/rooms', { name: 'Host', roomName: `Room ${index}` })));
  assert.equal(creation.filter(result => result.status === 201).length, 9);
  assert.equal(creation.filter(result => result.status === 429).length, 6);
});

test('expired room sessions lose access and disconnect their event stream', async context => {
  const base = await startServer(context, { SESSION_TTL_MS: '1500' });
  const created = await fetch(base + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Host', roomName: 'Test' }) });
  const host = await created.json();
  const room = `${base}/api/rooms/${host.code}`;
  const stream = await fetch(`${room}/events?token=${host.token}`, { signal: AbortSignal.timeout(5000) });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const initial = await reader.read();
  assert.match(new TextDecoder().decode(initial.value), /"role":"admin"/);
  const expired = await reader.read();
  assert.match(new TextDecoder().decode(expired.value), /event: expired/);
  const response = await fetch(`${room}/state`, { headers: { 'X-Room-Token': host.token } });
  assert.ok([401, 404].includes(response.status));
  await new Promise(resolve => setTimeout(resolve, 1200));
  const rooms = await (await fetch(base + '/api/rooms')).json();
  assert.equal(rooms.length, 0);
});