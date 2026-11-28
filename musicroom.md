Synced Music Rooms: Architecture and Plan

A web portal where an admin creates rooms with codes, music plays in each room, and everyone listening stays in sync, including people on Bluetooth earbuds.

1. Roles and Room Access
Role	Can do
Admin	Create rooms, generate room codes, approve or remove people, grant or revoke the DJ role
DJ	Queue, play, pause, skip and seek (granted by the admin)
Listener	Join and listen, no playback control

Entry flow (two layers, since only the admin decides who gets in):

The user enters a room code (random 6-8 characters, optionally expiring or single-use).
Optional admin approval before the user is let in.
The admin can kick or ban at any time.

Security notes

Rate-limit code attempts to prevent guessing.
Joining issues a short-lived signed token (JWT) tied to that room.
Only the admin and DJs can send playback commands; the server enforces this.
2. Music Source (Pluggable)

The source sits behind a provider interface so it can be swapped or extended.

Source	Sync quality	Catch
Uploaded or licensed audio files (recommended for v1)	Excellent, full control of the audio	You need rights to the music
YouTube / SoundCloud embeds	Okay (about 0.5-1 s)	Looser control, depends on the embed API
Spotify	Hard	Every listener needs their own Premium login, and Spotify does not allow rebroadcasting one stream to a group

Notes

"Connect to Spotify and play for everyone" is not possible as stated. Spotify could be added later as an optional mode where each Premium user's own player is remote-controlled in sync.
If used in a public venue, public-performance licensing is needed for copyrighted DJ music. Your own mixes or royalty-free libraries avoid this.
3. How Sync Works
The server holds the room's playback state: current track, startedAtServerTime, play/pause state and the queue.
Each client estimates its clock offset from the server using repeated ping/pong messages, taking the median of the lowest-latency samples.
The client computes the current position (serverNow - startedAt) and starts playback at that position using the Web Audio API (much tighter timing than an <audio> tag).
Every few seconds the client checks drift. Small drift is corrected by nudging the playback rate slightly; large drift by seeking.
Control commands (play, pause, skip, queue) travel over WebSockets and are accepted only from the admin or DJs.

Realistic targets

Same Wi-Fi: about 20-50 ms
Remote: about 100-300 ms
For a silent-disco venue, hosting the server on the local network gives the tightest results.
4. Bluetooth and Earbuds

The browser cannot pair or control Bluetooth audio devices. Earbuds connect at the phone or laptop OS level, and the page plays through whatever output the device is using. No Bluetooth connection from the app is needed.

The real issue is Bluetooth latency (roughly 100-300 ms, depending on earbuds and codec), which would put earbud users behind everyone else.

Fix: per-user latency offset

A slider for manual adjustment.
A "tap to calibrate" test: the app plays a click, and the user taps when they hear it.
The offset is saved per device, and the client plays that much earlier to compensate.
Read AudioContext.outputLatency where the browser supports it.
5. Stack
Frontend: React / Next.js, installable as a PWA for phones
Backend: Node.js (Fastify or NestJS) with Socket.IO or ws
State: Redis for live room state and pub/sub; Postgres for persistent data
Audio storage: S3 or Cloudflare R2 behind a CDN
Auth: email or OAuth login for admins; anonymous listeners with a display name plus a room token

Core tables

users
rooms
room_codes
memberships (role, status)
tracks
queue_items

Key socket events

request_join, approve, kick
queue_add, play, pause, seek, skip
sync_ping / sync_pong
state_update (broadcast from server)
6. Build Phases
Foundation: admin login, create room, generate code, join by code, admin approval, member list.
Shared playback: upload tracks, queue, server-authoritative play/pause/skip, clock sync, drift correction.
Roles and earbuds: DJ permission grants, latency calibration, reconnect handling.
Extras: YouTube/SoundCloud sources, auto-queue so music never stops, chat or reactions, optional Spotify mode.
7. Known Risks
iOS Safari requires a tap before audio plays, so there will be a "tap to join the music" step.
Background tabs and screen lock can break sync on phones; the app should resync automatically when the user returns.
Licensing of the music, as noted above.
8. Open Questions
Will the first version use your own uploaded mixes or YouTube links?
Will rooms be used in a public venue (licensing) or privately?
Should listeners be anonymous, or must they create accounts?