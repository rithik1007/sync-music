# Side A

A prototype for shared music rooms. See [the app guide](app/README.md) for local setup, how it works, and its limitations.

## Deploy to Render

This prototype is **not ready for an unrestricted public deployment**. It has no accounts or production-grade abuse protections, and uploaded files are stored in server memory. A private GitHub repository does not make a Render web service private. Add access controls, upload limits, and persistent storage before making it publicly available.

For a controlled test once those risks are understood:

1. In Render, create a **Web Service** and connect this repository.
2. Set **Root Directory** to `app`.
3. Set **Build Command** to `npm install --no-audit --no-fund`.
4. Set **Start Command** to `npm start`.
5. Deploy and open the Render URL. Render provides the `PORT` environment variable automatically.

Rooms, uploaded tracks, and memberships are held in memory. They are lost on restarts, redeploys, and when a sleeping instance is replaced. Multiple instances do not share rooms. Browser audio and YouTube embeds can also be interrupted when a phone is locked.