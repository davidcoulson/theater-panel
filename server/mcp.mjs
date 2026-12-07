// A small read-only MCP endpoint (streamable HTTP, stateless, JSON answers) so a voice
// assistant can ask what the panel already knows: the Plex watchlist, continue watching, what
// just arrived, the Sonarr/Radarr schedule and the Seerr queue. Home Assistant's "Model Context
// Protocol" integration takes http://<panel>:8787/api/mcp. Answers are short plain text, made to
// be read by a model and spoken. Days are named in the container's TZ.
import * as plex from './plex.mjs';
import * as arrs from './arrs.mjs';
import * as seerr from './seerr.mjs';

const CAP = 30;
const day = (d) => new Date(d).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const named = (it) => (it.showTitle ? `${it.showTitle} S${it.season}E${it.episode} "${it.title}"` : `${it.title}${it.year ? ` (${it.year})` : ''}`);
const list = (label, items) => (items.length ? `${label} (${items.length}): ${items.slice(0, CAP).join('; ')}${items.length > CAP ? '; and more' : ''}.` : '');
// kind=tv or kind=movies narrows a view; anything else keeps both.
const isTv = (it) => Boolean(it.showTitle) || it.mediaType === 'tv' || it.kind === 'tv' || ['show', 'season', 'episode'].includes(it.type);
const only = (kind) => (it) => (kind === 'tv' ? isTv(it) : kind === 'movies' ? !isTv(it) : true);
const what = (kind) => (kind === 'tv' ? ' (TV only)' : kind === 'movies' ? ' (movies only)' : '');
const joined = (parts, empty) => parts.filter(Boolean).join('\n') || empty;

const VIEWS = {
  async watchlist({ kind } = {}) {
    const items = ((await plex.watchlist()) || []).filter(only(kind));
    const name = (it) => `${it.title} (${it.year || '?'}, ${it.mediaType === 'tv' ? 'show' : 'movie'})`;
    return joined([
      list('In Plex and not watched yet, ready to play', items.filter((it) => it.owned && !it.watched).map(name)),
      list('In Plex, already watched', items.filter((it) => it.owned && it.watched).map(name)),
      list('On the watchlist but not in Plex yet', items.filter((it) => !it.owned).map(name)),
    ], kind === 'tv' || kind === 'movies' ? `Nothing on the Plex watchlist${what(kind)}.` : 'The Plex watchlist is empty, or no Plex account is signed in on the panel.');
  },
  async continue_watching({ kind } = {}) {
    const deck = (await plex.onDeck(30)).filter(only(kind)).slice(0, 12);
    return list(`Continue watching${what(kind)}, most recent first`, deck.map((it) => {
      const left = it.viewOffset && it.duration ? `, ${Math.round((it.duration - it.viewOffset) / 60000)} minutes left` : '';
      return `${named(it)}${left}`;
    })) || `Nothing is in progress${what(kind)}.`;
  },
  async just_added({ kind } = {}) {
    const recent = (await plex.recentlyAdded(40)).filter(only(kind)).slice(0, 20);
    return list(`Added to Plex lately${what(kind)}, newest first`, recent.map((it) => `${named(it)}, added ${day(it.addedAt * 1000)}`)) || `Nothing new in Plex${what(kind)}.`;
  },
  async schedule({ days_back: back = 1, days_ahead: ahead = 2, kind } = {}) {
    if (!arrs.configured()) return 'Sonarr and Radarr are not connected to the panel.';
    back = Math.min(Number(back) || 0, 14); ahead = Math.min(Number(ahead) || 1, 14);
    const { events } = await arrs.calendar(back, ahead);
    // The calendar hands back a wider window than asked; keep the answer to the days asked for.
    const lo = dayKey(Date.now() - back * 864e5), hi = dayKey(Date.now() + ahead * 864e5);
    const days = new Map();
    for (const e of events) {
      const at = e.at || `${e.date}T12:00:00`;
      if (dayKey(at) < lo || dayKey(at) > hi || !only(kind)(e)) continue;
      const got = e.hasFile ? 'downloaded' : 'not downloaded yet';
      const line = e.kind === 'tv'
        ? `${e.title} S${e.season}E${e.episode}${e.name ? ` "${e.name}"` : ''}${e.network ? ` on ${e.network}` : ''}, ${got}${e.pick === 'watching' ? ', a show the house is watching' : ''}${e.premiere ? ', premiere' : ''}${e.finale ? `, ${e.finale} finale` : ''}`
        : `${e.title} (movie, ${e.release || 'release'}), ${got}`;
      const k = dayKey(at);
      if (!days.has(k)) days.set(k, { label: day(at), lines: [] });
      days.get(k).lines.push(line);
    }
    const out = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, d]) => `${d.label}: ${d.lines.join('; ')}.`);
    return `Today is ${day(Date.now())}.\n${out.join('\n') || 'Nothing is scheduled in that window.'}`;
  },
  async requests() {
    const [queue, arrived] = await Promise.all([seerr.requests(12), seerr.arrivals(72).catch(() => [])]);
    const rows = queue.results || queue || [];
    return joined([
      list('Requests', rows.map((r) => `${r.title}${r.year ? ` (${r.year})` : ''}: ${r.label}${r.progress != null ? ` ${r.progress} percent` : ''}${r.requestedBy ? `, asked for by ${r.requestedBy}` : ''}`)),
      list('Requests that arrived in the last three days', arrived.map((r) => r.title).filter(Boolean)),
    ], 'There are no requests.');
  },
};

const TOOL = {
  name: 'theater_media',
  title: 'What to watch: Plex, TV schedule and requests',
  description: 'Read what the house has to watch. view=watchlist: the Plex watchlist, split into ready to play and not in Plex yet. '
    + 'view=continue_watching: films and shows in progress, with the next episode (use it for "what\'s next to watch"). '
    + 'view=just_added: what arrived in Plex lately. '
    + 'view=schedule: episodes and movie releases a day at a time from Sonarr and Radarr, with whether each was downloaded '
    + '(use it for "what came in last night", "what\'s on tonight", "when is the next episode of X" for shows the house follows). '
    + 'view=requests: titles the house asked for and how far along each is. '
    + 'When the person asks only about episodes, shows or TV, pass kind=tv; only about films or movies, kind=movies.',
  inputSchema: {
    type: 'object',
    properties: {
      view: { type: 'string', enum: Object.keys(VIEWS) },
      kind: { type: 'string', enum: ['all', 'tv', 'movies'], description: 'all views but requests: tv = shows and episodes only, movies = films only, default all' },
      days_back: { type: 'integer', minimum: 0, maximum: 14, description: 'schedule only: days before today, default 1' },
      days_ahead: { type: 'integer', minimum: 1, maximum: 14, description: 'schedule only: days after today, default 2' },
    },
    required: ['view'],
  },
  annotations: { readOnlyHint: true },
};

async function answer(msg) {
  const p = msg.params || {};
  if (msg.method === 'initialize') return { protocolVersion: p.protocolVersion || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'theater-panel', version: '1' } };
  if (msg.method === 'ping') return {};
  if (msg.method === 'tools/list') return { tools: [TOOL] };
  if (msg.method === 'tools/call') {
    const view = VIEWS[p.arguments?.view];
    if (p.name !== TOOL.name || !view) return { isError: true, content: [{ type: 'text', text: `Unknown tool or view. Views: ${Object.keys(VIEWS).join(', ')}` }] };
    try { return { content: [{ type: 'text', text: await view(p.arguments) }] }; }
    catch (e) { return { isError: true, content: [{ type: 'text', text: `Could not read that: ${e.message}` }] }; }
  }
  throw Object.assign(new Error('Method not found'), { code: -32601 });
}

// One JSON-RPC message per POST. Notifications get 202 and no body, as the spec asks.
export async function handle(res, msg) {
  if (!msg || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') { res.writeHead(400).end(); return; }
  if (msg.id == null) { res.writeHead(202).end(); return; }
  let body;
  try { body = { jsonrpc: '2.0', id: msg.id, result: await answer(msg) }; }
  catch (e) { body = { jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: e.message } }; }
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
