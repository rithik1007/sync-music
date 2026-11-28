const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const rooms = new Map();
const joinAttempts = new Map();
const createAttempts = new Map();
const maxRooms = 100;
const maxMembersPerRoom = 50;
const maxTracksPerRoom = 50;
const maxTrackBytes = 30 * 1024 * 1024;
const maxRoomBytes = 100 * 1024 * 1024;
const maxServerBytes = 256 * 1024 * 1024;
let activeUploads = 0;
let activeStreams = 0;
const root = path.join(__dirname, 'public');
const port = Number(process.env.PORT) || 3000;
const configuredSessionTtl = Number(process.env.SESSION_TTL_MS);
const sessionTtl = Number.isSafeInteger(configuredSessionTtl) && configuredSessionTtl >= 1000 && configuredSessionTtl <= 7 * 24 * 60 * 60 * 1000 ? configuredSessionTtl : 12 * 60 * 60 * 1000;
const secret = () => crypto.randomBytes(24).toString('hex');
const id = () => crypto.randomBytes(8).toString('hex');
const codeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function body(req, limit = 16 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('File is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function position(room) {
  const elapsed = room.playing ? (Date.now() - room.updatedAt) / 1000 : 0;
  return Math.max(0, room.position + elapsed);
}

function snapshot(room, member) {
  return {
    code: room.code, name: room.name, me: { id: member.id, name: member.name, role: member.role, status: member.status },
    members: [...room.members.values()].map(({ id, name, role, status }) => ({ id, name, role, status })),
    tracks: room.tracks.map(({ id, name, duration, source, videoId }) => ({ id, name, duration, source: source || 'upload', videoId })),
    current: room.current, playing: room.playing, position: position(room), serverTime: Date.now()
  };
}

function broadcast(room) {
  for (const [memberId, connections] of room.connections) {
    const member = room.members.get(memberId);
    if (!member) continue;
    const data = `data: ${JSON.stringify(snapshot(room, member))}\n\n`;
    for (const connection of connections) connection.write(data);
  }
}

function authenticate(room, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) return undefined;
  const hash = crypto.createHash('sha256').update(token).digest();
  return [...room.members.values()].find(member => member.expiresAt > Date.now() && crypto.timingSafeEqual(member.tokenHash, hash));
}

function allowAttempt(attempts, address, limit) {
  const now = Date.now();
  const recent = (attempts.get(address) || []).filter(time => now - time < 60000);
  if (recent.length >= limit) return false;
  recent.push(now);
  attempts.set(address, recent);
  return true;
}

function next(room) {
  const index = room.tracks.findIndex(track => track.id === room.current);
  room.current = room.tracks[index + 1]?.id || null;
  room.position = 0;
  room.updatedAt = Date.now();
  if (!room.current) room.playing = false;
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    if (req.method === 'GET' && url.pathname === '/api/rooms') {
      return send(res, 200, [...rooms.values()].map(room => ({ id: room.id, name: room.name })));
    }
    if (req.method === 'POST' && url.pathname === '/api/rooms') {
      if (!allowAttempt(createAttempts, req.socket.remoteAddress, 10)) return send(res, 429, { error: 'Too many rooms created; try again in a minute' });
      if (rooms.size >= maxRooms) return send(res, 503, { error: 'The server has reached its room limit' });
      const input = JSON.parse((await body(req)).toString());
      if (rooms.size >= maxRooms) return send(res, 503, { error: 'The server has reached its room limit' });
      let code;
      do { code = Array.from(crypto.randomBytes(8), byte => codeAlphabet[byte & 31]).join(''); } while (rooms.has(code));
      const token = secret();
      const member = { id: id(), tokenHash: crypto.createHash('sha256').update(token).digest(), expiresAt: Date.now() + sessionTtl, name: String(input.name || 'Host').trim().slice(0, 30) || 'Host', role: 'admin', status: 'approved' };
      const room = { id: id(), code, name: String(input.roomName || 'Listening room').trim().slice(0, 50) || 'Listening room', members: new Map([[member.id, member]]), connections: new Map(), tracks: [], current: null, playing: false, position: 0, updatedAt: Date.now() };
      rooms.set(code, room);
      return send(res, 201, { code, token });
    }
    if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2]) {
      if (req.method === 'POST' && parts[3] === 'join') {
        if (!allowAttempt(joinAttempts, req.socket.remoteAddress, 12)) return send(res, 429, { error: 'Too many join attempts; try again in a minute' });
      }
      const room = rooms.get(parts[2].toUpperCase());
      if (!room) return send(res, 404, { error: 'Room not found' });
      if (req.method === 'POST' && parts[3] === 'join') {
        if (room.members.size >= maxMembersPerRoom) return send(res, 429, { error: 'This room is full' });
        const input = JSON.parse((await body(req)).toString());
        if (room.members.size >= maxMembersPerRoom) return send(res, 429, { error: 'This room is full' });
        const name = String(input.name || '').trim().slice(0, 30);
        if (!name) return send(res, 400, { error: 'Enter your name' });
        if (input.roomId && input.roomId !== room.id) return send(res, 400, { error: 'This code does not match the selected room' });
        const token = secret();
        const member = { id: id(), tokenHash: crypto.createHash('sha256').update(token).digest(), expiresAt: Date.now() + sessionTtl, name, role: 'listener', status: 'pending' };
        room.members.set(member.id, member);
        broadcast(room);
        return send(res, 201, { code: room.code, token });
      }
      const member = authenticate(room, req.headers['x-room-token'] || url.searchParams.get('token'));
      if (!member) return send(res, 401, { error: 'Room access expired' });
      if (req.method === 'GET' && parts[3] === 'events') {
        if (activeStreams >= 500 || (room.connections.get(member.id)?.size || 0) >= 3) return send(res, 429, { error: 'Too many active connections' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify(snapshot(room, member))}\n\n`);
        if (!room.connections.has(member.id)) room.connections.set(member.id, new Set());
        room.connections.get(member.id).add(res);
        activeStreams++;
        const expiry = setTimeout(() => { res.write('event: expired\ndata: {}\n\n'); res.end(); }, Math.max(0, member.expiresAt - Date.now()));
        req.on('close', () => { clearTimeout(expiry); activeStreams--; room.connections.get(member.id)?.delete(res); });
        return;
      }
      if (req.method === 'GET' && parts[3] === 'state') return send(res, 200, snapshot(room, member));
      if (member.status !== 'approved') return send(res, 403, { error: 'Waiting for host approval' });
      if (req.method === 'GET' && parts[3] === 'audio') {
        const track = room.tracks.find(item => item.id === parts[4]);
        if (!track || track.source === 'youtube') return send(res, 404, { error: 'Track not found' });
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), track.data.length - 1) : track.data.length - 1;
        if (start > end || start >= track.data.length) { res.writeHead(416, { 'Content-Range': `bytes */${track.data.length}` }); return res.end(); }
        res.writeHead(range ? 206 : 200, { 'Content-Type': track.type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${track.data.length}` } : {}) });
        return res.end(track.data.subarray(start, end + 1));
      }
      if (req.method === 'POST' && parts[3] === 'upload') {
        if (!['admin', 'dj'].includes(member.role)) return send(res, 403, { error: 'Only the host or a DJ can add tracks' });
        if (room.tracks.length + (room.activeUploadCount || 0) >= maxTracksPerRoom) return send(res, 429, { error: 'This room has reached its track limit' });
        const type = String(req.headers['content-type'] || '');
        if (!type.startsWith('audio/')) return send(res, 400, { error: 'Choose an audio file' });
        const declaredSize = Number(req.headers['content-length']);
        if (declaredSize > maxTrackBytes) return send(res, 413, { error: 'File is too large' });
        const reservedBytes = Number.isSafeInteger(declaredSize) && declaredSize > 0 ? declaredSize : maxTrackBytes;
        const roomBytes = room.tracks.reduce((total, track) => total + (track.data?.length || 0), 0);
        if (roomBytes + (room.reservedUploadBytes || 0) + reservedBytes > maxRoomBytes) return send(res, 413, { error: 'This room has reached its audio storage limit' });
        const serverBytes = [...rooms.values()].reduce((total, item) => total + (item.reservedUploadBytes || 0) + item.tracks.reduce((sum, track) => sum + (track.data?.length || 0), 0), 0);
        if (serverBytes + reservedBytes > maxServerBytes) return send(res, 503, { error: 'The server has reached its audio storage limit' });
        if (activeUploads >= 2) return send(res, 503, { error: 'Too many uploads in progress; try again shortly' });
        activeUploads++;
        room.activeUploadCount = (room.activeUploadCount || 0) + 1;
        room.reservedUploadBytes = (room.reservedUploadBytes || 0) + reservedBytes;
        let data;
        try { data = await body(req, maxTrackBytes); }
        finally { activeUploads--; room.activeUploadCount--; room.reservedUploadBytes -= reservedBytes; }
        if (!data.length) return send(res, 400, { error: 'The file is empty' });
        const duration = Number(req.headers['x-track-duration']);
        const track = { id: id(), name: decodeURIComponent(String(req.headers['x-track-name'] || 'Untitled')).slice(0, 100), duration: Number.isFinite(duration) && duration > 0 ? duration : 0, type, data };
        room.tracks.push(track);
        if (!room.current) room.current = track.id;
        broadcast(room);
        return send(res, 201, { ok: true });
      }
      if (req.method === 'POST' && parts[3] === 'youtube') {
        if (!['admin', 'dj'].includes(member.role)) return send(res, 403, { error: 'Only the host or a DJ can add tracks' });
        if (room.tracks.length + (room.activeUploadCount || 0) >= maxTracksPerRoom) return send(res, 429, { error: 'This room has reached its track limit' });
        const input = JSON.parse((await body(req)).toString());
        if (room.tracks.length + (room.activeUploadCount || 0) >= maxTracksPerRoom) return send(res, 429, { error: 'This room has reached its track limit' });
        let link;
        try { link = new URL(String(input.url)); } catch { return send(res, 400, { error: 'Enter a valid YouTube video link' }); }
        const hostname = link.hostname.toLowerCase();
        let videoId;
        if (link.protocol === 'https:' && hostname === 'youtu.be') videoId = link.pathname.split('/')[1];
        else if (link.protocol === 'https:' && ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(hostname)) {
          const segments = link.pathname.split('/');
          videoId = link.pathname === '/watch' ? link.searchParams.get('v') : ['shorts', 'embed', 'live'].includes(segments[1]) ? segments[2] : null;
        }
        if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return send(res, 400, { error: 'Enter a valid YouTube video link' });
        const track = { id: id(), name: 'YouTube video', duration: 0, source: 'youtube', videoId };
        room.tracks.push(track);
        if (!room.current) room.current = track.id;
        broadcast(room);
        return send(res, 201, { ok: true });
      }
      if (req.method === 'POST' && parts[3] === 'command') {
        const input = JSON.parse((await body(req)).toString());
        if (['approve', 'remove', 'role'].includes(input.action)) {
          if (member.role !== 'admin') return send(res, 403, { error: 'Only the host can manage people' });
          const target = room.members.get(input.memberId);
          if (!target || target.role === 'admin') return send(res, 400, { error: 'Member not found' });
          if (input.action === 'approve') target.status = 'approved';
          if (input.action === 'role') target.role = target.role === 'dj' ? 'listener' : 'dj';
          if (input.action === 'remove') {
            target.status = 'removed';
            broadcast(room);
            for (const connection of room.connections.get(target.id) || []) connection.end();
            room.connections.delete(target.id);
            room.members.delete(target.id);
          }
        } else {
          if (!['admin', 'dj'].includes(member.role)) return send(res, 403, { error: 'Only the host or a DJ can control playback' });
          if (['play', 'pause'].includes(input.action) && member.role !== 'admin') return send(res, 403, { error: 'Only the host can play or pause' });
          if (input.action === 'metadata') {
            const track = room.tracks.find(item => item.id === input.trackId && item.id === room.current && item.source === 'youtube');
            const duration = Number(input.duration);
            if (!track || !Number.isFinite(duration) || duration <= 0 || duration > 86400) return send(res, 400, { error: 'Invalid video metadata' });
            track.duration = duration;
            if (typeof input.name === 'string' && input.name.trim()) track.name = input.name.trim().slice(0, 100);
          }
          else if (input.action === 'play' && room.current) { if (!room.playing) room.updatedAt = Date.now(); room.playing = true; }
          else if (input.action === 'pause') { room.position = position(room); room.playing = false; room.updatedAt = Date.now(); }
          else if (input.action === 'skip') next(room);
          else if (input.action === 'seek' && Number.isFinite(Number(input.position))) { const track = room.tracks.find(item => item.id === room.current); room.position = Math.max(0, Math.min(Number(input.position), track?.duration || 0)); room.updatedAt = Date.now(); }
          else if (input.action === 'select' && room.tracks.some(track => track.id === input.trackId)) { room.current = input.trackId; room.position = 0; room.updatedAt = Date.now(); }
          else return send(res, 400, { error: 'Invalid playback command' });
        }
        broadcast(room);
        return send(res, 200, { ok: true });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/time') return send(res, 200, { time: Date.now() });
    if (req.method === 'GET') {
      const filename = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.resolve(root, filename);
      if (!file.startsWith(root + path.sep)) return send(res, 404, { error: 'Not found' });
      const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    }
    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    if (!res.headersSent) send(res, 400, { error: error.message || 'Request failed' });
    else res.end();
  }
});

setInterval(() => {
  for (const attemptsByAddress of [joinAttempts, createAttempts]) {
    for (const [address, attempts] of attemptsByAddress) {
      if (Date.now() - attempts[attempts.length - 1] >= 60000) attemptsByAddress.delete(address);
    }
  }
  for (const [code, room] of rooms) {
    for (const [memberId, member] of room.members) {
      if (member.expiresAt <= Date.now()) room.members.delete(memberId);
    }
    if (room.members.size === 0) { rooms.delete(code); continue; }
    const track = room.tracks.find(item => item.id === room.current);
    if (room.playing && track?.duration && position(room) >= track.duration) { next(room); broadcast(room); }
  }
}, 1000).unref();

server.listen(port, '0.0.0.0', () => console.log(`Music room running at http://localhost:${port}`));