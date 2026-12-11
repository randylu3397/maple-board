import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { CONFIG } from '../shared/config.js';
import * as store from './db.js';
import { exchangeCode, fetchMember } from './discord.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createServer() {
  const app = express();
  app.use(express.json({ limit: '4kb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  // Activity -> server: trade the one-time code for an access token.
  app.post('/api/token', async (req, res) => {
    try {
      const code = String(req.body?.code || '');
      if (!code) return res.status(400).json({ error: 'missing code' });
      res.json({ access_token: await exchangeCode(code) });
    } catch (err) {
      console.error(err.message);
      res.status(502).json({ error: 'token exchange failed' });
    }
  });

  // Built client (npm run build). In dev, Vite serves the client instead.
  const dist = path.join(__dirname, '..', 'dist');
  app.use(express.static(dist));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });

  /** guildId -> Set of authenticated sockets */
  const rooms = new Map();
  const reporterRoles = (process.env.REPORTER_ROLE_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);

  const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
  const broadcast = (guild) => {
    const snap = { type: 'snapshot', ...store.snapshot(guild) };
    for (const ws of rooms.get(guild) || []) send(ws, snap);
  };

  const validLocation = (m) =>
    Number.isInteger(m.world) && m.world >= 0 && m.world < CONFIG.worlds.length &&
    Number.isInteger(m.map) && m.map >= 0 && m.map < CONFIG.maps.length &&
    Number.isInteger(m.cc) && m.cc >= 1 && m.cc <= CONFIG.channels;

  wss.on('connection', (ws) => {
    ws.user = null;
    ws.guild = null;
    ws.canReport = false;
    ws.recent = [];

    // Must say hello within 10 seconds or be dropped.
    const helloTimer = setTimeout(() => !ws.user && ws.close(4001, 'hello timeout'), 10_000);

    ws.on('message', async (raw) => {
      // Crude flood control: at most 10 messages per 5 seconds.
      const now = Date.now();
      ws.recent = ws.recent.filter((t) => now - t < 5000);
      if (ws.recent.push(now) > 10) return send(ws, { type: 'error', error: 'slow down' });

      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'hello') {
        if (ws.user) return;
        const guild = String(msg.guildId || '');
        const member = await fetchMember(String(msg.token || ''), guild).catch(() => null);
        if (!member) return ws.close(4003, 'not authorised for this server');
        clearTimeout(helloTimer);
        ws.user = member;
        ws.guild = guild;
        ws.canReport = reporterRoles.length === 0 || member.roles.some((r) => reporterRoles.includes(r));
        if (!rooms.has(guild)) rooms.set(guild, new Set());
        rooms.get(guild).add(ws);
        send(ws, { type: 'welcome', user: { name: member.name }, canReport: ws.canReport, snapshot: store.snapshot(guild) });
        return;
      }

      if (!ws.user) return;
      if (!ws.canReport) return send(ws, { type: 'error', error: 'your role cannot post reports' });

      const { guild, user } = ws;
      if (msg.type === 'report') {
        if (!validLocation(msg) || !CONFIG.statuses.includes(msg.status)) return;
        store.setReport({ guild, world: msg.world, map: msg.map, cc: msg.cc, status: msg.status, userId: user.id, userName: user.name });
      } else if (msg.type === 'here') {
        if (!validLocation(msg)) return;
        store.setPresence({ guild, world: msg.world, map: msg.map, cc: msg.cc, userId: user.id, userName: user.name });
      } else if (msg.type === 'left') {
        store.clearPresence(guild, user.id);
      } else {
        return;
      }
      broadcast(guild);
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (ws.guild) rooms.get(ws.guild)?.delete(ws);
    });
  });

  // Expire old reports and tell everyone watching.
  const sweeper = setInterval(() => {
    if (store.prune() > 0) for (const guild of rooms.keys()) broadcast(guild);
  }, 30_000);
  sweeper.unref();
  server.on('close', () => clearInterval(sweeper));

  return server;
}

// Run directly: `npm start` / `npm run dev:server`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3001);
  if (process.env.DEV_MODE === '1') console.warn('DEV_MODE is on: fake logins are accepted. Do not use in production.');
  createServer().listen(port, () => console.log(`maple-board server on :${port}`));
}
