const API = 'https://discord.com/api/v10';

/** Swap the one-time code from the Activity for an access token. */
export async function exchangeCode(code) {
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID,
      client_secret: process.env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
    }),
  });
  if (!res.ok) throw new Error(`Discord token exchange failed (${res.status})`);
  const data = await res.json();
  return data.access_token;
}

/**
 * Ask Discord who this token belongs to AND whether they are a member of the
 * server they claim to be in. The client's claim is never trusted on its own.
 * Returns { id, name, roles } or null.
 */
export async function fetchMember(token, guildId) {
  if (process.env.DEV_MODE === '1' && token.startsWith('dev:')) {
    const name = token.slice(4).slice(0, 32) || 'Tester';
    return { id: `dev-${name}`, name, roles: (process.env.DEV_ROLES || '').split(',').filter(Boolean) };
  }
  if (!/^\d{5,25}$/.test(guildId || '')) return null;
  const res = await fetch(`${API}/users/@me/guilds/${guildId}/member`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null; // not a member, token expired, or scope missing
  const m = await res.json();
  if (!m?.user?.id) return null;
  return {
    id: m.user.id,
    name: String(m.nick || m.user.global_name || m.user.username || 'Unknown').slice(0, 32),
    roles: Array.isArray(m.roles) ? m.roles : [],
  };
}
