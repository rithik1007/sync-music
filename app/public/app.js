const byId = id => document.getElementById(id);
const audio = byId('audio');
let session = null;
let state = null;
let events = null;
let clockOffset = 0;
let toastTimer;
let audioUnlocked = false;
let audioStartPending = false;
let syncing = false;
let youtubePlayer = null;
let youtubeReady = false;
let youtubeRequested = false;
let youtubeTrack = null;
let youtubeMetadata = null;
let youtubeBlocked = false;
let youtubeError = false;
let youtubeStartPending = false;
let youtubePausePending = false;
let youtubeExpectedPause = false;
let selectedRoomId = '';
const timeSamples = [];

function notify(message) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

function formatTime(seconds) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function icons() {
  if (window.lucide) window.lucide.createIcons();
}

async function request(path, options = {}) {
  const headers = { ...options.headers };
  if (session) headers['X-Room-Token'] = session.token;
  const response = await fetch(path, { ...options, headers });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Something went wrong');
  return result;
}

function post(path, data) {
  return request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}

function roomPath(suffix) { return `/api/rooms/${session.code}/${suffix}`; }
function isController() { return state && ['admin', 'dj'].includes(state.me.role) && state.me.status === 'approved'; }
function isHost() { return state?.me.role === 'admin' && state.me.status === 'approved'; }

function showTab(tab) {
  const create = tab === 'create';
  byId('create-form').hidden = !create;
  byId('join-form').hidden = create;
  byId('create-tab').classList.toggle('active', create);
  byId('join-tab').classList.toggle('active', !create);
  byId('create-tab').setAttribute('aria-selected', String(create));
  byId('join-tab').setAttribute('aria-selected', String(!create));
  if (!create) loadRooms();
}

async function loadRooms() {
  const list = byId('available-rooms');
  try {
    const rooms = await request('/api/rooms');
    if (selectedRoomId && !rooms.some(room => room.id === selectedRoomId)) {
      selectedRoomId = '';
      byId('join-details').hidden = true;
      byId('room-code').value = '';
    }
    const buttons = rooms.map(room => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.roomId = room.id;
      button.textContent = room.name;
      button.setAttribute('aria-pressed', String(room.id === selectedRoomId));
      return button;
    });
    list.replaceChildren(...buttons);
    byId('room-list-status').textContent = rooms.length ? '' : 'No rooms available yet';
  } catch {
    byId('room-list-status').textContent = 'Could not load rooms. Try refreshing.';
  }
}

byId('create-tab').addEventListener('click', () => showTab('create'));
byId('join-tab').addEventListener('click', () => showTab('join'));
byId('refresh-rooms').addEventListener('click', loadRooms);
byId('available-rooms').addEventListener('click', event => {
  const button = event.target.closest('[data-room-id]');
  if (!button) return;
  if (selectedRoomId !== button.dataset.roomId) byId('room-code').value = '';
  selectedRoomId = button.dataset.roomId;
  for (const item of byId('available-rooms').children) item.setAttribute('aria-pressed', String(item === button));
  byId('join-details').hidden = false;
  byId('listener-name').focus();
});
byId('create-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const result = await post('/api/rooms', { name: byId('host-name').value, roomName: byId('room-name').value });
    startSession(result);
  } catch (error) { notify(error.message); }
});
byId('join-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const code = byId('room-code').value.trim().toUpperCase();
    if (!selectedRoomId) throw new Error('Select a room first');
    const result = await post(`/api/rooms/${encodeURIComponent(code)}/join`, { name: byId('listener-name').value, roomId: selectedRoomId });
    startSession(result);
  } catch (error) { notify(error.message); }
});

async function startSession(credentials) {
  session = credentials;
  try {
    const initial = await request(roomPath('state'));
    sessionStorage.setItem('side-a-session', JSON.stringify(session));
    history.replaceState(null, '', '/');
    byId('welcome').hidden = true;
    byId('room').hidden = false;
    updateState(initial);
    if (events) events.close();
    events = new EventSource(`${roomPath('events')}?token=${encodeURIComponent(session.token)}`);
    events.onmessage = event => updateState(JSON.parse(event.data));
    events.addEventListener('expired', () => {
      events.close();
      sessionStorage.removeItem('side-a-session');
      audio.pause();
      pauseYouTubePlayer();
      session = null;
      state = null;
      updateMediaSession();
      byId('room').hidden = true;
      byId('welcome').hidden = false;
      notify('Your room session expired');
    });
    events.onopen = () => { byId('connection-status').innerHTML = '<span class="status-dot"></span> Connected'; };
    events.onerror = async () => {
      byId('connection-status').textContent = 'Reconnecting...';
      try {
        const response = await fetch(roomPath('state'), { headers: { 'X-Room-Token': session.token } });
        if (response.status === 404 || response.status === 401) {
          events.close();
          sessionStorage.removeItem('side-a-session');
          audio.pause();
          pauseYouTubePlayer();
          session = null;
          state = null;
          updateMediaSession();
          byId('room').hidden = true;
          byId('welcome').hidden = false;
          notify('This room is no longer available');
        }
      } catch {}
    };
    sampleClock();
  } catch (error) {
    sessionStorage.removeItem('side-a-session');
    session = null;
    notify(error.message);
  }
}

function updateState(next) {
  if (next.me.status === 'removed') {
    sessionStorage.removeItem('side-a-session');
    if (events) events.close();
    audio.pause();
    pauseYouTubePlayer();
    session = null;
    state = null;
    updateMediaSession();
    byId('room').hidden = true;
    byId('welcome').hidden = false;
    notify('The host removed you from the room');
    return;
  }
  const previousTrack = state?.current;
  const wasApproved = state?.me.status === 'approved';
  state = next;
  if (state.playing || previousTrack !== state.current) youtubeStartPending = false;
  if (state.playing || previousTrack !== state.current) audioStartPending = false;
  if (!state.playing || previousTrack !== state.current) youtubePausePending = false;
  const waiting = state.me.status === 'pending';
  byId('waiting').hidden = !waiting;
  byId('room-content').hidden = waiting;
  byId('room-title').textContent = state.name;
  const isHost = state.me.role === 'admin';
  byId('room-code-block').hidden = !isHost;
  byId('invite-box').hidden = !isHost;
  byId('code-display').textContent = isHost ? state.code : '';
  if (!waiting) {
    if (previousTrack !== state.current || !wasApproved) {
      audio.pause();
      audioUnlocked = false;
      pauseYouTubePlayer();
      youtubeTrack = null;
      youtubeMetadata = null;
      youtubeBlocked = false;
      youtubeError = false;
      const current = state.tracks.find(track => track.id === state.current);
      byId('youtube-container').hidden = current?.source !== 'youtube';
      byId('youtube-message').hidden = true;
      byId('youtube-retry').hidden = true;
      if (current?.source === 'youtube') {
        audio.removeAttribute('src');
        loadYouTube();
      } else if (current) audio.src = `${roomPath(`audio/${state.current}`)}?token=${encodeURIComponent(session.token)}`;
      else audio.removeAttribute('src');
    }
    render();
    updateMediaSession();
    syncAudio();
  }
}

function render() {
  const current = state.tracks.find(track => track.id === state.current);
  const controller = isController();
  byId('current-title').textContent = current ? current.name : 'The floor is yours';
  byId('current-subtitle').textContent = current ? (current.source === 'youtube' ? 'YouTube video' : 'Playing for everyone in the room') : 'Add a track to get the music going';
  byId('track-count').textContent = `${String(Math.max(0, state.tracks.findIndex(track => track.id === state.current) + 1)).padStart(2, '0')} / ${String(state.tracks.length).padStart(2, '0')}`;
  byId('playback-status').innerHTML = `<span class="status-dot"></span> ${state.playing ? 'Playing together' : 'Ready to play'}`;
  byId('play').innerHTML = state.playing ? '<i data-lucide="pause">&#10074;&#10074;</i>' : '<i data-lucide="play">&#9654;</i>';
  byId('play').title = state.playing ? 'Pause' : 'Play';
  byId('play').setAttribute('aria-label', byId('play').title);
  byId('play').disabled = !isHost() || !current || (current.source === 'youtube' && (!youtubeReady || youtubeError));
  byId('skip').disabled = !controller || !current;
  byId('skip-back').disabled = !controller || !current;
  byId('seek').disabled = !controller || !current || !current.duration;
  byId('queue-actions').hidden = !controller;
  if (!controller) byId('youtube-form').hidden = true;
  byId('queue-count').textContent = `${state.tracks.length} ${state.tracks.length === 1 ? 'track' : 'tracks'}`;
  byId('queue-empty').hidden = state.tracks.length > 0;
  byId('queue').innerHTML = state.tracks.map((track, index) => `<div class="queue-row"><span class="number">${String(index + 1).padStart(2, '0')}</span><div><strong>${escapeHtml(track.name)}</strong><small>${track.id === state.current ? 'Now playing' : 'In the queue'}${track.source === 'youtube' ? ' / YouTube' : ''}</small></div><span class="length">${track.duration ? formatTime(track.duration) : '--:--'}</span>${controller ? `<button data-track="${track.id}" title="Play track" aria-label="Play ${escapeHtml(track.name)}">&#9654;</button>` : '<span></span>'}</div>`).join('');
  byId('member-count').textContent = state.members.filter(member => member.status === 'approved').length;
  byId('members').innerHTML = state.members.map(member => {
    const initial = escapeHtml(member.name.slice(0, 1).toUpperCase());
    const role = member.status === 'pending' ? 'Waiting to join' : member.role === 'admin' ? 'Host' : member.role === 'dj' ? 'DJ' : 'Listener';
    let actions = '';
    if (state.me.role === 'admin' && member.role !== 'admin') {
      actions = member.status === 'pending' ? `<button data-action="approve" data-member="${member.id}">Admit</button>` : `<button data-action="role" data-member="${member.id}">${member.role === 'dj' ? 'Remove DJ' : 'Make DJ'}</button>`;
      actions += `<button data-action="remove" data-member="${member.id}" title="Remove ${escapeHtml(member.name)}" aria-label="Remove ${escapeHtml(member.name)}">&times;</button>`;
    }
    return `<div class="member-row"><span class="avatar">${initial}</span><div class="member-info"><div class="member-name">${escapeHtml(member.name)}${member.id === state.me.id ? ' (you)' : ''}</div><div class="member-role">${role}</div></div><div class="member-actions">${actions}</div></div>`;
  }).join('');
  icons();
  renderProgress();
}

function expectedPosition() {
  if (!state) return 0;
  return state.position + (state.playing ? Math.max(0, (Date.now() + clockOffset - state.serverTime) / 1000) : 0);
}

function updateMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const current = state?.me.status === 'approved' && state.tracks.find(track => track.id === state.current);
  const uploaded = current && current.source !== 'youtube';
  if ('MediaMetadata' in window) navigator.mediaSession.metadata = uploaded ? new MediaMetadata({ title: current.name, artist: state.name }) : null;
  navigator.mediaSession.playbackState = uploaded ? (audio.paused ? 'paused' : 'playing') : 'none';
  const actions = {
    play: uploaded && isHost() ? async () => { if (!state?.playing) await startUploadedRoom(); else { try { await audio.play(); } catch { notify('Tap to enable audio'); } } } : null,
    pause: uploaded && isHost() ? () => command('pause') : null,
    nexttrack: uploaded && isController() ? () => command('skip') : null
  };
  for (const [action, handler] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch {}
  }
}

function renderProgress() {
  if (!state) return;
  const track = state.tracks.find(item => item.id === state.current);
  const duration = track?.duration || 0;
  const position = Math.min(expectedPosition(), duration || Infinity);
  byId('seek').value = duration ? Math.min(100, position / duration * 100) : 0;
  byId('elapsed').textContent = formatTime(position);
  byId('duration').textContent = formatTime(duration);
}

async function syncAudio() {
  if (!state || state.me.status !== 'approved' || !state.current || syncing) return;
  const current = state.tracks.find(track => track.id === state.current);
  if (current?.source === 'youtube') { syncYouTube(current); return; }
  syncing = true;
  try {
    const target = expectedPosition();
    if (audio.readyState >= 1 && Math.abs(audio.currentTime - target) > 0.8) audio.currentTime = target;
    if (state.playing) {
      if (audio.paused) {
        try { await audio.play(); audioUnlocked = true; } catch { audioUnlocked = false; }
      }
      if (!audio.paused && audio.readyState >= 1) {
        const drift = target - audio.currentTime;
        audio.playbackRate = Math.abs(drift) > 0.12 && Math.abs(drift) <= 0.8 ? (drift > 0 ? 1.03 : 0.97) : 1;
      }
    } else if (!audioStartPending) { audio.pause(); audio.playbackRate = 1; }
    byId('enable-audio').hidden = !state.playing || audioUnlocked;
  } finally { syncing = false; }
}

function youtubeMessage(message) {
  byId('youtube-message').textContent = message;
  byId('youtube-message').hidden = !message;
}

function loadYouTube() {
  if (youtubeReady) { cueYouTube(); return; }
  if (youtubeRequested) {
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      youtubeError = true;
      youtubeMessage('YouTube could not load. Check your connection or browser settings.');
      byId('youtube-retry').hidden = false;
    }
    return;
  }
  youtubeRequested = true;
  if (window.YT?.Player) { window.onYouTubeIframeAPIReady(); return; }
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  script.onerror = () => { script.remove(); youtubeError = true; youtubeMessage('YouTube could not load. Check your connection or browser settings.'); byId('youtube-retry').hidden = false; render(); };
  document.head.appendChild(script);
}

window.onYouTubeIframeAPIReady = () => {
  youtubePlayer = new window.YT.Player('youtube-player', {
    height: '360', width: '640',
    playerVars: { playsinline: 1, rel: 0, origin: location.origin },
    events: {
      onReady: () => { youtubeReady = true; youtubeError = false; youtubePlayer.setVolume(Number(byId('volume').value) * 100); cueYouTube(); if (state) render(); syncAudio(); },
      onStateChange: event => {
        const current = state?.tracks.find(track => track.id === state.current);
        const expectedPause = event.data === window.YT.PlayerState.PAUSED && youtubeExpectedPause;
        if (expectedPause) youtubeExpectedPause = false;
        if (current?.source === 'youtube' && event.data === window.YT.PlayerState.PLAYING && !state.playing && !youtubeStartPending && isHost()) {
          startYouTubeRoom(false);
        }
        if (current?.source === 'youtube' && event.data === window.YT.PlayerState.PAUSED && state.playing && !expectedPause && !youtubePausePending && isHost()) {
          youtubePausePending = true;
          post(roomPath('command'), { action: 'pause' }).catch(error => { youtubePausePending = false; syncAudio(); notify(error.message); });
        }
        if (state?.current) syncAudio();
      },
      onAutoplayBlocked: () => { youtubeBlocked = true; byId('enable-audio').hidden = false; },
      onError: () => { youtubeError = true; youtubeMessage('This video cannot be played here. Try another YouTube link.'); if (state) render(); }
    }
  });
};

function cueYouTube() {
  const current = state?.tracks.find(track => track.id === state.current);
  if (!youtubeReady || current?.source !== 'youtube' || youtubeTrack === current.id) return;
  youtubeTrack = current.id;
  youtubePlayer.cueVideoById(current.videoId);
}

function pauseYouTubePlayer() {
  if (!youtubeReady || youtubePlayer.getPlayerState() !== window.YT.PlayerState.PLAYING) return;
  youtubeExpectedPause = true;
  youtubePlayer.pauseVideo();
}

function syncYouTube(current) {
  if (!youtubeReady) { loadYouTube(); return; }
  if (youtubeError) return;
  cueYouTube();
  if (youtubeTrack !== current.id) return;
  const duration = youtubePlayer.getDuration();
  if (isController() && duration > 0 && youtubeMetadata !== current.id && !current.duration) {
    youtubeMetadata = current.id;
    const name = youtubePlayer.getVideoData?.()?.title || current.name;
    post(roomPath('command'), { action: 'metadata', trackId: current.id, duration, name }).catch(() => { youtubeMetadata = null; });
  }
  const playerState = youtubePlayer.getPlayerState();
  const target = expectedPosition();
  if (duration > 0 && (state.playing || playerState === window.YT.PlayerState.PAUSED) && Math.abs(youtubePlayer.getCurrentTime() - target) > 2) youtubePlayer.seekTo(Math.min(target, duration), true);
  if (state.playing && !youtubeBlocked && !youtubePausePending && [window.YT.PlayerState.CUED, window.YT.PlayerState.PAUSED, window.YT.PlayerState.UNSTARTED].includes(playerState)) youtubePlayer.playVideo();
  if (!state.playing && !youtubeStartPending && playerState === window.YT.PlayerState.PLAYING) pauseYouTubePlayer();
  if (state.playing && playerState === window.YT.PlayerState.PLAYING) { youtubeBlocked = false; byId('enable-audio').hidden = true; }
}

async function sampleClock() {
  try {
    const started = Date.now();
    const result = await request('/api/time');
    const ended = Date.now();
    timeSamples.push({ latency: ended - started, offset: result.time - (started + ended) / 2 });
    if (timeSamples.length > 12) timeSamples.shift();
    const best = [...timeSamples].sort((a, b) => a.latency - b.latency).slice(0, 5).map(sample => sample.offset).sort((a, b) => a - b);
    clockOffset = best[Math.floor(best.length / 2)];
  } catch {}
}

async function command(action, extra = {}) {
  try { await post(roomPath('command'), { action, ...extra }); } catch (error) { notify(error.message); }
}

function startYouTubeRoom(startPlayer) {
  youtubeBlocked = false;
  youtubeStartPending = true;
  if (startPlayer) youtubePlayer.playVideo();
  post(roomPath('command'), { action: 'play' }).catch(error => { youtubeStartPending = false; syncAudio(); notify(error.message); });
}

async function startUploadedRoom() {
  if (audioStartPending) return;
  const trackId = state?.current;
  audioStartPending = true;
  try {
    await audio.play();
    audioUnlocked = true;
    if (state?.current === trackId && !state.playing) await post(roomPath('command'), { action: 'play' });
  } catch (error) {
    audioStartPending = false;
    syncAudio();
    notify(error.message || 'Tap to enable audio');
  }
}

byId('play').addEventListener('click', async () => {
  const current = state.tracks.find(track => track.id === state.current);
  if (!state.playing && current?.source === 'youtube' && youtubeReady) {
    startYouTubeRoom(true);
    return;
  }
  else if (!state.playing && current?.source !== 'youtube') { await startUploadedRoom(); return; }
  command(state.playing ? 'pause' : 'play');
});
byId('enable-audio').addEventListener('click', async () => {
  if (state?.tracks.find(track => track.id === state.current)?.source === 'youtube') {
    if (youtubeReady) { youtubeBlocked = false; youtubePlayer.playVideo(); }
    else notify('YouTube is still loading');
    return;
  }
  try { await audio.play(); audioUnlocked = true; byId('enable-audio').hidden = true; syncAudio(); } catch { notify('Your browser could not play this track'); }
});
byId('skip').addEventListener('click', () => command('skip'));
byId('skip-back').addEventListener('click', () => command('seek', { position: 0 }));
byId('seek').addEventListener('change', event => {
  const track = state.tracks.find(item => item.id === state.current);
  command('seek', { position: Number(event.target.value) / 100 * (track?.duration || 0) });
});
byId('volume').addEventListener('input', event => { audio.volume = Number(event.target.value); if (youtubeReady) youtubePlayer.setVolume(audio.volume * 100); });
audio.volume = 0.8;
audio.addEventListener('loadedmetadata', syncAudio);
audio.addEventListener('play', updateMediaSession);
audio.addEventListener('pause', updateMediaSession);
byId('queue').addEventListener('click', event => { const button = event.target.closest('[data-track]'); if (button) command('select', { trackId: button.dataset.track }); });
byId('members').addEventListener('click', event => { const button = event.target.closest('[data-action]'); if (button) command(button.dataset.action, { memberId: button.dataset.member }); });
byId('youtube-toggle').addEventListener('click', () => { byId('youtube-form').hidden = false; byId('youtube-url').focus(); });
byId('youtube-retry').addEventListener('click', () => { youtubeRequested = false; youtubeError = false; youtubeMessage(''); byId('youtube-retry').hidden = true; loadYouTube(); });
byId('youtube-cancel').addEventListener('click', () => { byId('youtube-form').hidden = true; });
byId('youtube-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await post(roomPath('youtube'), { url: byId('youtube-url').value.trim() });
    byId('youtube-url').value = '';
    byId('youtube-form').hidden = true;
    notify('YouTube video added to the queue');
  } catch (error) { notify(error.message); }
});

function audioType(file) {
  if (file.type.toLowerCase().startsWith('audio/')) return file.type.toLowerCase();
  const types = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', webm: 'audio/webm' };
  const extension = file.name.toLowerCase().split('.').pop();
  return types[extension] || '';
}

function fileDuration(file) {
  return new Promise(resolve => {
    const temporary = document.createElement('audio');
    const url = URL.createObjectURL(file);
    let finished = false;
    const done = duration => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    const timeout = setTimeout(() => done(0), 10000);
    temporary.onloadedmetadata = () => done(Number.isFinite(temporary.duration) ? temporary.duration : 0);
    temporary.onerror = () => done(0);
    temporary.preload = 'metadata';
    temporary.src = url;
  });
}
byId('upload').addEventListener('change', async event => {
  const files = [...event.target.files];
  for (const file of files) {
    const type = audioType(file);
    if (!type) { notify('Choose a supported audio file'); continue; }
    if (file.size > 30 * 1024 * 1024) { notify('Tracks must be 30 MB or smaller'); continue; }
    try {
      notify(`Adding ${file.name}...`);
      const duration = await fileDuration(file);
      if (!duration) throw new Error('Your browser could not read this audio file');
      await request(roomPath('upload'), { method: 'POST', headers: { 'Content-Type': type, 'X-Track-Name': encodeURIComponent(file.name.replace(/\.[^.]+$/, '')), 'X-Track-Duration': String(duration) }, body: file });
      notify('Track added to the queue');
    } catch (error) { notify(error.message); }
  }
  event.target.value = '';
});

async function copyInvite() {
  try { await navigator.clipboard.writeText(session.code); notify('Room code copied'); }
  catch { window.prompt('Copy this room code', session.code); }
}
byId('copy-code').addEventListener('click', copyInvite);
byId('invite').addEventListener('click', copyInvite);
byId('leave-link').addEventListener('click', () => sessionStorage.removeItem('side-a-session'));
document.addEventListener('visibilitychange', () => { if (!document.hidden && state) { sampleClock(); syncAudio(); } });
setInterval(() => { if (state) { renderProgress(); syncAudio(); } }, 2000);
setInterval(() => { if (session) sampleClock(); }, 10000);
setInterval(() => { if (!session && !byId('join-form').hidden && !document.hidden) loadRooms(); }, 10000);

const inviteCode = new URLSearchParams(location.search).get('join');
if (inviteCode) { history.replaceState(null, '', '/'); showTab('join'); }
else {
  try { const saved = JSON.parse(sessionStorage.getItem('side-a-session')); if (saved?.code && saved?.token) startSession(saved); } catch { sessionStorage.removeItem('side-a-session'); }
}
icons();