import './style.css';
import { CONFIG } from '../../shared/config.js';

const { worlds, maps, channels: TOTAL } = CONFIG;
const params = new URLSearchParams(location.search);
const inDiscord = params.has('frame_id'); // Discord adds this when it loads an Activity
const BASE = inDiscord ? '/.proxy' : '';   // Discord routes our own server through /.proxy

const STATUS = {
  open: 'Open',
  soon: 'Open soon',
  full: 'Full',
  none: 'No report',
};

const state = {
  worldIdx: 0,
  mapIdx: 0,
  menuOpen: false,
  sel: 1,
  reports: {}, // "w:m:cc" -> status
  here: {},    // "w:m:cc" -> [names]
  me: null,
  canReport: true,
  connected: false,
  fatal: null,
};

/* ---------- connection ---------- */

let socket = null;
let session = null;
let retry = 0;

async function authenticate() {
  if (!inDiscord) {
    // Plain browser testing (server needs DEV_MODE=1): ?user=Alice&guild=test
    return { token: 'dev:' + (params.get('user') || 'Tester'), guildId: params.get('guild') || 'dev-guild' };
  }
  const clientId = import.meta.env.VITE_DISCORD_CLIENT_ID;
  const { DiscordSDK } = await import('@discord/embedded-app-sdk');
  const sdk = new DiscordSDK(clientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: clientId,
    response_type: 'code',
    state: '',
    prompt: 'none',
    scope: ['identify', 'guilds.members.read'],
  });
  const res = await fetch(`${BASE}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw new Error('Login with Discord failed.');
  const { access_token } = await res.json();
  await sdk.commands.authenticate({ access_token });
  if (!sdk.guildId) throw new Error('Open this Activity inside a server, not a DM.');
  return { token: access_token, guildId: sdk.guildId };
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${proto}//${location.host}${BASE}/ws`);
  socket.onopen = () => {
    socket.send(JSON.stringify({ type: 'hello', token: session.token, guildId: session.guildId }));
  };
  socket.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'welcome') {
      retry = 0;
      state.connected = true;
      state.me = msg.user;
      state.canReport = msg.canReport;
      applySnapshot(msg.snapshot);
    } else if (msg.type === 'snapshot') {
      applySnapshot(msg);
    }
  };
  socket.onclose = (ev) => {
    state.connected = false;
    if (ev.code === 4003) state.fatal = 'Discord says you are not a member of this server, so the board is hidden.';
    else setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
    render();
  };
}

function applySnapshot({ reports, presence }) {
  state.reports = {};
  state.here = {};
  for (const r of reports) state.reports[`${r.world}:${r.map}:${r.cc}`] = r.status;
  for (const p of presence) (state.here[`${p.world}:${p.map}:${p.cc}`] ||= []).push(p.userName);
  render();
}

const send = (msg) => socket?.readyState === 1 && socket.send(JSON.stringify(msg));

/* ---------- derived values ---------- */

const key = (w, m, cc) => `${w}:${m}:${cc}`;
const statusOf = (w, m, cc) => state.reports[key(w, m, cc)] || 'none';

function counts(w, m) {
  const c = { open: 0, soon: 0, full: 0, none: 0 };
  for (let cc = 1; cc <= TOTAL; cc++) c[statusOf(w, m, cc)]++;
  return c;
}

// Green: 40%+ open. Red: 40%+ full. Yellow: everything else.
// If both reach 40%, the larger share wins (tie goes to green).
function mapColor(c) {
  const og = c.open / TOTAL >= 0.4;
  const fg = c.full / TOTAL >= 0.4;
  if (og && fg) return c.open >= c.full ? 'open' : 'full';
  if (og) return 'open';
  if (fg) return 'full';
  return 'soon';
}

function whoLabel(names) {
  if (!names?.length) return '';
  return names.length === 1 ? `@${names[0]} is here` : `@${names[0]} +${names.length - 1} here`;
}

/* ---------- tiny DOM helper (text is always set as text, never HTML) ---------- */

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const dot = (status) => h('span', { class: `dot s-${status}`, 'aria-hidden': 'true' });

/* ---------- rendering ---------- */

const root = document.getElementById('app');

function render() {
  const focusId = document.activeElement?.dataset?.fid;
  const w = state.worldIdx;
  const m = state.mapIdx;
  const c = counts(w, m);
  const canAct = state.connected && state.canReport;

  const mapColors = maps.map((_, i) => mapColor(counts(w, i)));

  const worldSelect = h('div', { class: 'field' },
    h('label', { class: 'lbl', for: 'world' }, 'Select world'),
    h('select', {
      id: 'world', class: 'ctl', 'data-fid': 'world',
      onchange: (e) => { state.worldIdx = Number(e.target.value); state.menuOpen = false; render(); },
    }, worlds.map((name, i) => h('option', { value: i, selected: i === w }, name))));

  const mapField = h('div', { class: 'field', id: 'mapfield' },
    h('span', { class: 'lbl' }, 'Select map'),
    h('button', {
      class: 'ctl mapbtn', 'data-fid': 'mapbtn', 'aria-haspopup': 'listbox', 'aria-expanded': String(state.menuOpen),
      'aria-label': `Select map: ${maps[m]}`,
      onclick: () => { state.menuOpen = !state.menuOpen; render(); },
    }, dot(mapColors[m]), h('span', { class: 'name' }, maps[m]), chevron()),
    state.menuOpen && h('div', { class: 'menu', role: 'listbox', 'aria-label': 'Maps' },
      maps.map((name, i) => {
        const mc = counts(w, i);
        return h('button', {
          role: 'option', 'aria-selected': String(i === m), 'data-fid': `map-${i}`,
          onclick: () => { state.mapIdx = i; state.menuOpen = false; render(); },
        }, dot(mapColors[i]), h('span', { class: 'name' }, name), h('span', { class: 'sum' }, `${mc.open} open · ${mc.full} full`));
      })));

  const act = (label, cls, msg) => h('button', {
    class: `act ${cls}`, disabled: !canAct, 'data-fid': `act-${cls}`,
    onclick: () => send({ ...msg, world: w, map: m, cc: state.sel }),
  }, label);

  const grid = h('div', { class: 'grid' }, Array.from({ length: TOTAL }, (_, i) => {
    const cc = i + 1;
    const st = statusOf(w, m, cc);
    const names = state.here[key(w, m, cc)];
    return h('button', {
      class: `cc s-${st}${names ? ' here' : ''}${state.sel === cc ? ' sel' : ''}`,
      'data-fid': `cc-${cc}`,
      'aria-label': `Channel ${cc}, ${STATUS[st]}${names ? `, ${names.join(', ')} here` : ''}`,
      'aria-pressed': String(state.sel === cc),
      onclick: () => { state.sel = cc; render(); },
    },
      h('span', { class: 'row' }, h('span', { class: 'n' }, `CC ${cc}`), dot(st)),
      h('span', { class: 'st' }, STATUS[st]),
      names && h('span', { class: 'who' }, whoLabel(names)));
  }));

  root.replaceChildren(h('div', { class: 'wrap' },
    state.fatal && h('div', { class: 'banner', role: 'alert' }, state.fatal),
    !state.fatal && !state.connected && h('div', { class: 'banner', role: 'status' }, 'Connecting to the board…'),
    state.connected && !state.canReport && h('div', { class: 'banner', role: 'status' }, 'You can view the board, but your server role cannot post reports.'),

    h('div', { class: 'top' },
      h('div', { class: 'title' },
        h('div', { class: 'eyebrow' }, h('span', { class: 'k' }, 'World'), h('span', { class: 'chip' }, worlds[w])),
        h('h1', {}, maps[m])),
      h('div', { class: 'pickers' }, worldSelect, mapField)),

    h('div', { class: 'bar' },
      h('div', { class: 'sel' }, h('span', { class: 'k' }, 'Selected channel'), h('span', { class: 'v' }, `CC ${state.sel}`)),
      h('div', { class: 'actions' },
        act('Mark open', 'open', { type: 'report', status: 'open' }),
        act('Mark open soon', 'soon', { type: 'report', status: 'soon' }),
        act('Mark full', 'full', { type: 'report', status: 'full' }),
        act('I am here', 'here', { type: 'here' }),
        act('I am not here', 'left', { type: 'left' }))),

    h('div', {},
      h('div', { class: 'legend' },
        legend('full', 'Red: full'), legend('open', 'Green: open'),
        legend('soon', 'Yellow: open soon or intent to open'), legend('none', 'Grey: no report')),
      h('div', { class: 'note', style: 'margin-top:8px' },
        'Map dropdown dot: green when 40% or more of the channels are open, red when 40% or more are full, yellow otherwise.')),

    grid,

    h('div', { class: 'foot' },
      h('div', { class: 'total' }, `Total ${TOTAL} channels`),
      h('div', { class: 'counts' }, `${c.open} open · ${c.soon} open soon · ${c.full} full`),
      state.me && h('div', { class: 'live' }, dot(state.connected ? 'open' : 'none'),
        state.connected ? `Live · signed in as ${state.me.name}` : 'Reconnecting…'))));

  if (focusId) root.querySelector(`[data-fid="${CSS.escape(focusId)}"]`)?.focus();
}

function legend(status, text) {
  return h('span', { class: 'i' }, dot(status), text);
}

function chevron() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '14'); svg.setAttribute('height', '14'); svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', '#A3A9B4'); svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M6 9l6 6 6-6');
  svg.append(p);
  return svg;
}

// Close the map menu when clicking anywhere outside it.
document.addEventListener('click', (e) => {
  if (state.menuOpen && !e.target.closest('#mapfield')) { state.menuOpen = false; render(); }
});

/* ---------- start ---------- */

render();
authenticate()
  .then((s) => { session = s; connect(); })
  .catch((err) => { state.fatal = err.message; render(); });
