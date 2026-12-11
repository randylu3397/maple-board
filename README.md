# Channel Board: a Discord Activity

A live board where server members mark which channels (CC 1 to CC 40) of a map are open, open soon or full, and say "I am here" / "I am not here". Everyone in the same Discord server sees changes instantly.

- **Client** (`client/`): the board UI, built with Vite. Runs inside Discord via the Embedded App SDK.
- **Server** (`server/`): Express + WebSocket + SQLite. Handles Discord login, checks server membership, stores reports.
- **Config** (`shared/config.js`): worlds, maps and channel count. Edit this to match your game. Only append new worlds/maps (reports are stored by position).

## How it knows who a user is and what they can access

1. The Activity asks Discord for the user's permission (scopes `identify` and `guilds.members.read`).
2. Discord hands the page a one-time code. The page sends it to `POST /api/token`; the server swaps it for an access token using your **client secret** (which never reaches the browser).
3. The page opens a WebSocket and sends the token plus the server (guild) ID Discord says it was launched in.
4. The server asks Discord, with that token, "is this person a member of that server, and what are their name and roles?" If not, the connection is closed. The client's claim is never trusted on its own.
5. Each server gets its own board. Optionally, `REPORTER_ROLE_IDS` limits who can post (everyone else can view).

## Setup

You need Node 22+ and a free Discord developer account. Discord's portal changes sometimes; if a menu name differs, check https://discord.com/developers/docs/activities/overview.

### 1. Create the Discord app
1. Go to https://discord.com/developers/applications and click **New Application**.
2. **Activities** (left menu): turn Activities on.
3. **OAuth2**: copy the **Client ID**, and reset/copy the **Client Secret**. Under **Redirects**, add `https://127.0.0.1` (Activities need one placeholder redirect).
4. **Installation**: make sure **Guild Install** is enabled, then use the install link to add the app to a test server you own.
5. In Discord: **User Settings > Advanced > Developer Mode**: on.

### 2. Configure and run locally
```bash
npm install
cp .env.example .env     # then fill in the three client ID / secret lines
npm run dev              # server on :3001, client on :5173
```

### 3. Expose it to Discord with a tunnel
Discord can only load public HTTPS pages. In another terminal:
```bash
npx cloudflared tunnel --url http://localhost:5173
# (or: ngrok http 5173)
```
Copy the `https://something.trycloudflare.com` address. In the Developer Portal go to **Activities > URL Mappings** and add:

| Prefix | Target |
|--------|--------|
| `/`    | `something.trycloudflare.com` (no `https://`) |

### 4. Launch it
Join a voice channel in your test server, open the **App Launcher** (the rocket/apps button in the channel bar), and pick your app. Anyone joining the same server sees the same board. While the app is unpublished, usually only you and people you add to the app's **Team** can launch it.

### Test without Discord
```bash
# in .env: DEV_MODE=1
npm run dev
```
Open `http://localhost:5173/?user=Alice&guild=test` and `http://localhost:5173/?user=Bob&guild=test` in two windows. Changes appear in both. **Never set DEV_MODE=1 in production**: it accepts fake logins.

### Going live
```bash
npm run build
npm start               # serves the built client and the API on $PORT
```
Host it anywhere that runs Node 22+ and has a **persistent disk** for `DATA_DIR` (Fly.io with a volume, Railway, a small VPS). Then change the URL Mapping target `/` to your real host. To let the public use it, follow Discord's app verification / publishing steps for Activities.

## Settings (`.env`)
| Variable | Meaning |
|----------|---------|
| `REPORT_TTL_MIN` | Minutes before a status report goes back to "No report" (default 60) |
| `PRESENCE_TTL_MIN` | Minutes before "I am here" expires on its own (default 30) |
| `REPORTER_ROLE_IDS` | Comma-separated role IDs allowed to post. Empty = all members |
| `DATA_DIR` | Where the SQLite file is stored |

## Behaviour notes
- Mark open / open soon / full changes the box colour only. **I am here** adds the outline and the user's server display name. **I am not here** removes that, and leaves the status alone.
- A user can be "here" in one channel at a time per server; pressing I am here elsewhere moves them.
- Map dot: green at 40%+ open, red at 40%+ full, yellow otherwise.

## Tests
`npm test` runs the server tests (live updates, server separation, input checks, expiry, role limits).
