# Side A: a first music room

Side A is a small prototype based on the plan in [musicroom.md](../musicroom.md). A host can create a room, approve listeners, play or pause, control the shared queue, and make someone a DJ. DJs can add music and manage the queue; listeners can join and hear the same track.

## Try it

1. Install Node.js 18 or newer. No packages need to be installed.
2. From the workspace terminal, run `npm --prefix app start`.
3. Open http://localhost:3000, create a room, and add a YouTube video link or an audio file you have the right to share.
4. On another browser or device, select a room under **Join a room**, then enter your name and the code shared by the host. Approve the request in the host's room.
5. Add several tracks to play them in queue order. Press play. A listener may need to tap **Tap to enable audio** because browsers restrict autoplay.

For uploaded music, choose an audio file your browser can play, such as MP3, M4A, or WAV. Each file must be 30 MB or smaller. Files from streaming apps may be protected or unavailable to upload; use files you have the right to share.

For another device on the same network, open `http://YOUR-COMPUTER-IP:3000` on that device and enter the room code. The server must remain running, and your firewall/network must allow the connection. `localhost` on a phone means the phone itself, not your computer.

## Learn how it was built

1. **Start with the product.** The source plan calls for a room, a queue, and people listening together. A web app lets people join from a browser without installing anything.
2. **Choose a visual direction.** The installed Unslop skill inspired the restrained controls, consistent spacing, muted surfaces, and one music-specific focal point: a record. The room screen prioritizes playback and people rather than a marketing page. Unslop is by Damir Sokolovsky and is licensed under CC BY 4.0.
3. **Build the interface.** `public/index.html` defines the forms and room controls. `public/styles.css` defines the colors, typography, record illustration, and layouts for different screen sizes. The fonts, icons, and welcome image are loaded from external services when available.
4. **Create the server.** `server.js` uses Node's built-in HTTP module. It creates room codes and random member tokens, stores only token hashes on the server, serves audio, and checks each member's role before accepting commands. It limits room creation, join attempts, room capacity, connections, and upload memory.
5. **Connect the browsers.** `public/app.js` sends commands using HTTP. The server sends updated room state to connected browsers using Server-Sent Events, so the member list and queue update without refreshing.
6. **Keep playback close.** The server records when playback started and its position. Each browser samples the server clock and compares playback with the expected position. Uploaded audio can seek or slightly adjust playback speed; YouTube uses the official visible embedded player and can seek when the difference is large. Neither method guarantees millisecond-level sync. Uploaded tracks also provide media metadata and host/DJ controls to browsers that support the Media Session API.
7. **Test the experience.** Open a host and listener session, approve the listener, add a track, and try play, pause, seek, skip, and DJ permissions. `npm --prefix app run check` checks JavaScript syntax, and `npm --prefix app test` exercises the server limits and permissions.

## Prototype limits

- Rooms, memberships, and audio are held in server memory and disappear when the server restarts. Browser session storage remembers an individual tab's token; it cannot provide shared or durable room storage. Sessions expire after 12 hours, and a room is removed when all its sessions expire. The server allows at most 100 rooms, 50 members and 50 tracks per room, 30 MB per uploaded file, 100 MB of uploaded audio per room, 256 MB of uploaded audio across the server, two concurrent uploads, three event streams per member, and 500 event streams total. These limits do not include other process memory.
- Room creation and join attempts are rate-limited by the connecting network address. Behind a reverse proxy such as Render, multiple visitors may share that address and be limited together; configure trusted proxy handling before public deployment.
- Room names are visible to visitors on the join screen. Room codes are not listed, and joining still requires host approval. Use non-sensitive room names.
- There are no accounts, durable bans, persistent storage, or production-grade abuse protections. Random room tokens expire after 12 hours; they are used in audio and event-stream URLs and may appear in server or proxy logs. Render provides HTTPS externally, but the application itself does not provide TLS. Use this prototype only on a trusted network; do not expose it publicly.
- Uploaded audio may continue while the screen is locked, depending on the phone and browser; lock-screen playback is not guaranteed and must be tested on the target device. A phone that is powered off cannot play audio. Browser autoplay, background tabs, network conditions, and Bluetooth latency can affect synchronization. There is no Bluetooth calibration or automatic latency compensation yet.
- YouTube playback requires access to YouTube and its IFrame API, and individual videos must allow embedding. Ads, buffering, regional availability, and autoplay restrictions can interrupt or desynchronize playback. YouTube's personalized recommendations are not available as a shared queue here: add individual video links in the desired order. Playlist links and automatic similar-song selection are not supported.
- Spotify is not available as a shared source. Spotify's developer policy prohibits non-interactive broadcasting of one source to multiple simultaneous listeners.
- A host or DJ must have the YouTube player loaded to provide video duration for automatic queue advancement. If the video cannot load or its duration is unavailable, skip it manually.
- Upload only music you have the rights to share. Public performance can require additional licensing.

The next production steps are persistent storage, proper authentication and authorization, HTTPS, stronger abuse controls, and a more rigorous audio-sync and calibration design.