import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { WebSocket } from 'ws';

process.env.DEV_MODE = '1';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'));
process.env.REPORT_TTL_MIN = '60';
process.env.PRESENCE_TTL_MIN = '30';

const { createServer } = await import('../server/index.js');
const store = await import('../server/db.js');

let server, port;
before(async () => {
  server = createServer();
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});
after(() => server.close());

function client(name, guild = 'g1', token = `dev:${name}`) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const w = waiters.shift();
    w ? w(msg) : queue.push(msg);
  });
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  const next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
  const open = new Promise((r) => ws.on('open', r));
  return {
    ws, next, closed,
    async hello() { await open; ws.send(JSON.stringify({ type: 'hello', token, guildId: guild })); return next(); },
    send: (m) => ws.send(JSON.stringify(m)),
  };
}

test('report reaches everyone in the same server, not other servers', async () => {
  const a = client('Alice'); const b = client('Bob'); const other = client('Eve', 'g2');
  await a.hello(); await b.hello(); await other.hello();
  a.send({ type: 'report', world: 0, map: 0, cc: 3, status: 'open' });
  const [sa, sb] = await Promise.all([a.next(), b.next()]);
  for (const s of [sa, sb]) {
    assert.equal(s.type, 'snapshot');
    assert.equal(s.reports.length, 1);
    assert.deepEqual([s.reports[0].cc, s.reports[0].status, s.reports[0].userName], [3, 'open', 'Alice']);
  }
  // Eve is in another server: she must have received nothing.
  other.send({ type: 'report', world: 1, map: 2, cc: 9, status: 'full' });
  const se = await other.next();
  assert.equal(se.reports.length, 1);
  assert.equal(se.reports[0].cc, 9);
  [a, b, other].forEach((c) => c.ws.close());
});

test('I am here moves a user; I am not here removes them', async () => {
  const a = client('Ann', 'g3'); const b = client('Ben', 'g3');
  await a.hello(); await b.hello();
  a.send({ type: 'here', world: 0, map: 0, cc: 5 }); await a.next(); await b.next();
  b.send({ type: 'here', world: 0, map: 0, cc: 5 });
  let s = await a.next(); await b.next();
  assert.equal(s.presence.filter((p) => p.cc === 5).length, 2);
  a.send({ type: 'here', world: 0, map: 0, cc: 6 });
  s = await a.next(); await b.next();
  assert.deepEqual(s.presence.map((p) => [p.userName, p.cc]).sort(), [['Ann', 6], ['Ben', 5]]);
  a.send({ type: 'left' });
  s = await a.next(); await b.next();
  assert.deepEqual(s.presence.map((p) => p.userName), ['Ben']);
  [a, b].forEach((c) => c.ws.close());
});

test('invalid input is ignored', async () => {
  const a = client('Mallory', 'g4');
  await a.hello();
  a.send({ type: 'report', world: 0, map: 0, cc: 99, status: 'open' });   // bad channel
  a.send({ type: 'report', world: 5, map: 0, cc: 1, status: 'open' });    // bad world
  a.send({ type: 'report', world: 0, map: 0, cc: 1, status: 'hacked' });  // bad status
  a.send({ type: 'report', world: 0, map: 0, cc: 2, status: 'full' });    // valid
  const s = await a.next();
  assert.equal(s.reports.length, 1);
  assert.equal(s.reports[0].cc, 2);
  a.ws.close();
});

test('bad login is closed with 4003', async () => {
  const a = client('x', 'not-a-guild', 'real-looking-token');
  a.hello();
  assert.equal(await a.closed, 4003);
});

test('expired reports are not served and get pruned', () => {
  const far = Date.now() + 61 * 60_000;
  assert.equal(store.snapshot('g1', far).reports.length, 0);
  assert.ok(store.prune(far) > 0);
});

test('role restriction blocks reports but allows viewing', async () => {
  process.env.REPORTER_ROLE_IDS = '111';
  process.env.DEV_ROLES = '';
  const locked = createServer();
  await new Promise((r) => locked.listen(0, r));
  const ws = new WebSocket(`ws://localhost:${locked.address().port}/ws`);
  const msgs = [];
  ws.on('message', (r) => msgs.push(JSON.parse(r.toString())));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'hello', token: 'dev:Viewer', guildId: 'g9' }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(msgs[0].type, 'welcome');
  assert.equal(msgs[0].canReport, false);
  ws.send(JSON.stringify({ type: 'report', world: 0, map: 0, cc: 1, status: 'open' }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(msgs[1].type, 'error');
  ws.close(); locked.close();
  delete process.env.REPORTER_ROLE_IDS;
});
