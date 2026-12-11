import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.DATA_DIR || './data';
fs.mkdirSync(dataDir, { recursive: true });

export const REPORT_TTL_MS = Number(process.env.REPORT_TTL_MIN || 60) * 60_000;
export const PRESENCE_TTL_MS = Number(process.env.PRESENCE_TTL_MIN || 30) * 60_000;

const db = new Database(process.env.DB_FILE || path.join(dataDir, 'board.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS reports (
  guild_id   TEXT NOT NULL,
  world      INTEGER NOT NULL,
  map        INTEGER NOT NULL,
  cc         INTEGER NOT NULL,
  status     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  user_name  TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, world, map, cc)
);
-- One location per user per server: "I am here" moves you.
CREATE TABLE IF NOT EXISTS presence (
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  user_name  TEXT NOT NULL,
  world      INTEGER NOT NULL,
  map        INTEGER NOT NULL,
  cc         INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);
`);

const q = {
  reports: db.prepare('SELECT world, map, cc, status, user_name AS userName, updated_at AS updatedAt FROM reports WHERE guild_id = ? AND updated_at > ?'),
  presence: db.prepare('SELECT world, map, cc, user_name AS userName, updated_at AS updatedAt FROM presence WHERE guild_id = ? AND updated_at > ?'),
  upsertReport: db.prepare(`INSERT INTO reports (guild_id, world, map, cc, status, user_id, user_name, updated_at)
    VALUES (@guild, @world, @map, @cc, @status, @userId, @userName, @now)
    ON CONFLICT (guild_id, world, map, cc) DO UPDATE SET status = @status, user_id = @userId, user_name = @userName, updated_at = @now`),
  upsertPresence: db.prepare(`INSERT INTO presence (guild_id, user_id, user_name, world, map, cc, updated_at)
    VALUES (@guild, @userId, @userName, @world, @map, @cc, @now)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET user_name = @userName, world = @world, map = @map, cc = @cc, updated_at = @now`),
  deletePresence: db.prepare('DELETE FROM presence WHERE guild_id = ? AND user_id = ?'),
  pruneReports: db.prepare('DELETE FROM reports WHERE updated_at <= ?'),
  prunePresence: db.prepare('DELETE FROM presence WHERE updated_at <= ?'),
};

export function snapshot(guild, now = Date.now()) {
  return {
    reports: q.reports.all(guild, now - REPORT_TTL_MS),
    presence: q.presence.all(guild, now - PRESENCE_TTL_MS),
  };
}

export function setReport({ guild, world, map, cc, status, userId, userName }) {
  q.upsertReport.run({ guild, world, map, cc, status, userId, userName, now: Date.now() });
}

export function setPresence({ guild, world, map, cc, userId, userName }) {
  q.upsertPresence.run({ guild, world, map, cc, userId, userName, now: Date.now() });
}

export function clearPresence(guild, userId) {
  q.deletePresence.run(guild, userId);
}

/** Remove expired rows. Returns how many were removed. */
export function prune(now = Date.now()) {
  return q.pruneReports.run(now - REPORT_TTL_MS).changes + q.prunePresence.run(now - PRESENCE_TTL_MS).changes;
}
