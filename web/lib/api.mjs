// Talking to the panel server: JSON fetches, actions, and a live store fed by the SSE stream.

import { useEffect, useRef, useState } from 'preact/hooks';
import { DEMO_ANSWERS, demoSet, demoState } from './demo.mjs';

// Requests give up after 20 s, so one that hangs fails (and useLoad tries again) instead of
// leaving a card at "Loading..." for good. Failures are reported to the server's log.
const TIMEOUT = 20000;
async function call(path, init) {
  const started = Date.now();
  try {
    const r = await fetch(path, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
    return body;
  } catch (e) {
    const what = e.name === 'TimeoutError' ? `no answer in ${TIMEOUT / 1000} s` : e.message;
    report('request', `${init?.method || 'GET'} ${path}: ${what} (${Date.now() - started} ms)`);
    throw e.name === 'TimeoutError' ? new Error('The panel server did not answer') : e;
  }
}
// While a loader starts (see useLoad), the paths it asks for are noted: they name its answer.
let noting = null;
const DEMO_REFUSED = 'This is the demo: nothing was changed';
export const get = (path) => {
  if (demo && DEMO_ANSWERS[path]) return DEMO_ANSWERS[path](loadDemo, call);   // not noted, so never remembered as the real answer
  if (demo && path.startsWith('/api/plex/')) return Promise.reject(new Error(DEMO_REFUSED));   // anything else would be the house's library
  noting?.push(path); return call(path);
};
// The demo's titles are not in Plex and its room is not the real one: nothing it shows is sent.
export const post = (path, data) => demo ? Promise.reject(new Error(DEMO_REFUSED)) : call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });

// Errors in the page - a failed request, an exception, a promise nobody caught - go to the
// server's log with the page they happened on, so a blank card leaves a trace. A few a minute
// at most, and never about the report itself.
let reported = [];
export function report(kind, message) {
  const now = Date.now();
  reported = reported.filter((t) => now - t < 60000);
  if (reported.length >= 6) return;
  reported.push(now);
  fetch('/api/client-log', { method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ kind, message: String(message).slice(0, 500), page: location.hash.slice(0, 120) }) }).catch(() => {});
}
// Requests that were slow, with where the time went (queued before it could go, DNS, connect,
// TLS, waiting on the server, downloading), so a page that is slow to fill shows why in the log.
try {
  new PerformanceObserver((list) => {
    for (const r of list.getEntries()) {
      if (r.duration < 3000 || r.name.includes('/api/client-log')) continue;
      const ms = (a, b) => Math.max(0, Math.round(b - a));
      const start = r.connectStart || r.domainLookupStart || r.requestStart || r.fetchStart;
      report('slow', `${new URL(r.name).pathname} ${Math.round(r.duration)} ms (${r.nextHopProtocol || '?'}): queued ${ms(r.fetchStart, start)}, dns ${ms(r.domainLookupStart, r.domainLookupEnd)}, connect ${ms(r.connectStart, r.secureConnectionStart || r.connectEnd)}, tls ${r.secureConnectionStart ? ms(r.secureConnectionStart, r.connectEnd) : 0}, to request ${ms(r.connectEnd || r.fetchStart, r.requestStart)}, server ${ms(r.requestStart, r.responseStart)}, download ${ms(r.responseStart, r.responseEnd)}`);
    }
  }).observe({ type: 'resource', buffered: true });
} catch { /* an old WebView without resource timing */ }
// A watchdog for a page the browser has quietly slowed down: every 15 s, how late a 0 ms timer and
// the next frame come, and whether the page thinks it is visible. Past a second either way it goes
// to the server's log, since a throttled page draws but starts its data requests late.
// A hidden page gets no frames at all, so a frame that has not come in 5 s is reported as missing.
let leaving = false;
// A browser tab in the background is always throttled; that is only news from a kiosk's WebView.
const kiosk = /; wv\)/.test(navigator.userAgent);
addEventListener('pagehide', () => { leaving = true; });
setInterval(() => {
  const t0 = performance.now(); let timer = null, frame = null, told = false;
  const done = (force) => {
    // A hidden page is meant to be throttled (the kiosk's screensaver freeze, a background tab): that
    // shows up as the 'visibility' report below. Lag only counts while the page is visible.
    if (told || leaving || timer == null || (frame == null && !force) || document.visibilityState === 'hidden') return;
    told = true;
    if (timer > 1000 || frame == null || frame > 1000) report('lag', `timer ${timer} ms, frame ${frame == null ? 'none in 5 s' : `${frame} ms`}, ${document.visibilityState}${document.hasFocus() ? ', focused' : ''}`);
  };
  setTimeout(() => { timer = Math.round(performance.now() - t0); done(false); }, 0);
  requestAnimationFrame(() => { frame = Math.round(performance.now() - t0); done(false); });
  setTimeout(() => done(true), 5000);
}, 15000);
// A page closing (a reload, a new build) goes hidden on its way out; only the ones while it stays count.
document.addEventListener('visibilitychange', () => setTimeout(() => { if (!leaving && kiosk) report('visibility', document.visibilityState); }, 0));
addEventListener('error', (e) => report('error', `${e.message} at ${(e.filename || '').split('/').pop()}:${e.lineno}`));
addEventListener('unhandledrejection', (e) => report('rejection', e.reason?.message || String(e.reason)));

// Fire an action; failures surface as a toast instead of throwing into the UI.
export async function act(data) {
  try { return await post('/api/action', data); }
  catch (e) { toast(e.message, true); return null; }
}

// ---------- live store ----------

let real = { vote: null, sleep: null, mystery: null, rate: null, preroll: {}, streams: [], connected: null, haConnected: false, haConfigured: true, states: {}, sessions: [], entities: {}, ui: {}, theater: null, toast: null };
let state = real;     // what the page sees: the real one, or the demo's version of it
const listeners = new Set();
function set(patch) { real = { ...real, ...patch }; state = demo ? demoState(real) : real; listeners.forEach((l) => l()); }
// "#/lobby?demo=1": recent releases in place of what the house watches (see demo.mjs).
let demo = false, demoLoad = null;
// Each visit loads the set again, since its evenings are counted from today, and closes a Tonight
// sheet left open by the real lobby.
export function setDemo(on) { if (on !== demo) { demo = on; demoLoad = null; set(on ? { tonightOpen: null } : {}); } }
const loadDemo = () => (demoLoad ??= Promise.all([1, 2, 3, 4].map((p) => call(`/api/seerr/discover/trending?page=${p}`)))
  .then((pages) => { const d = demoSet(pages.flatMap((p) => p.results)); set({ demo: d }); return d; })
  .catch((e) => { demoLoad = null; throw e; }));
export const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
// Re-render only when the selected slice changes (compared shallowly by JSON for objects).
export function useStore(select = (s) => s) {
  const [, force] = useState(0);
  const last = useRef();
  const sel = useRef(select);
  sel.current = select;           // the selector changes when its inputs do (useEntity(id))
  const value = select(state);
  last.current = value;
  useEffect(() => {
    const check = () => {
      const next = sel.current(state);
      if (next === last.current) return;                       // same object: nothing to do
      if (typeof next === 'object' && next !== null && JSON.stringify(next) === JSON.stringify(last.current)) return;
      force((x) => x + 1);
    };
    const off = subscribe(check);
    // The store may have changed between this render and the subscription (a fast /api/state
    // answer lands before effects run), and that change would otherwise never reach us.
    check();
    return off;
  }, []);
  return value;
}
export const getState = () => state;
// Theater mode availability/state, set by app.mjs once Kiosk Satellite answers (or not).
export const setTheater = (theater) => set({ theater });
// Something worth a cheer just happened (a request landed): the app throws confetti.
export const celebrate = () => set({ celebrateAt: Date.now() });
// The spoken pick has been seen; the next "surprise me" is a fresh one.
export const clearMystery = () => set({ mystery: null });
// The panel's own settings sheet, opened by seven taps on the version number in the rail.
export const openTweaks = () => set({ tweaks: true });
export const closeTweaks = () => set({ tweaks: false });
// Tonight's plan sheet (the Tonight chip, a film's page) and the guest remote's QR sheet.
export const openTonight = (item = null) => (demo ? toast(DEMO_REFUSED, true) : set({ tonightOpen: { item } }));
export const closeTonight = () => set({ tonightOpen: null });
export const openGuest = () => set({ guestOpen: true });
export const closeGuest = () => set({ guestOpen: false });
export const openSound = () => set({ soundOpen: true });
export const closeSound = () => set({ soundOpen: false });

let toastTimer;
export function toast(text, err = false) {
  clearTimeout(toastTimer);
  set({ toast: { text, err } });
  toastTimer = setTimeout(() => set({ toast: null }), 3500);
}

let onNavigate = null;
let bootBuild = null;
export async function startLive({ navigate } = {}) {
  onNavigate = navigate;
  let settingsTimer;
  // Until it has loaded once the page has no entities to show, so a miss is tried again.
  const loadSettings = (wait = 1000) => get('/api/state').then((s) => set({ entities: s.entities, services: s.services, ui: s.ui || {}, projectorApps: s.projectorApps || [], effectFavourites: s.effectFavourites || [], build: s.build || {}, idleMinutes: s.idleMinutes ?? 8, sleep: s.sleep || null, pauseWarn: s.pauseWarn || null, appSession: s.appSession || null, preroll: s.preroll || {}, intermission: s.intermission || {}, soundbar: s.soundbar || {} }))
    .catch(() => { clearTimeout(settingsTimer); settingsTimer = setTimeout(loadSettings, wait, Math.min(wait * 2, 30000)); });
  const loadTonight = () => get('/api/tonight').then((d) => set({ tonight: d?.item ? d : null })).catch(() => {});
  const loadRate = () => get('/api/rate').then((v) => set({ rate: v?.id ? v : null })).catch(() => {});   // one may be waiting from before this panel loaded
  loadSettings();
  // EventSource only retries by itself on a dropped connection. A non-200 answer (502/503 while
  // the container restarts, 401 once the tp_key cookie lapses) closes it for good, so on CLOSED
  // we open a fresh one with backoff; the panel runs unattended and must not stay "offline"
  // until someone reloads it. If nothing has worked for 10 minutes, reload the whole page, but only
  // once the server answers: reloading into a dead one leaves the browser's error page up for good.
  let es, offlineTimer, retryTimer, retryMs = 1000, downSince = null;
  const RELOAD_AFTER_MS = 10 * 60 * 1000;
  const connect = () => {
    // Open the live stream before anything else so it gets a connection ahead of the posters.
    es = new EventSource('/api/events');
    es.addEventListener('hello', (e) => {
      const d = JSON.parse(e.data);
      // The server is a different build from the one this page came from (a deploy restarted it
      // and the live connection found its way back): the app reloads itself at the next quiet
      // moment rather than running yesterday's page against today's server.
      if (d.build) {
        bootBuild ??= d.build;
        if (d.build !== bootBuild) set({ stale: d.build });
      }
      // A "surprise me" pick answered while this panel was away goes; one never appears from here.
      if (real.mystery && real.mystery.shared !== d.mystery) clearMystery();
      set({ connected: true, haConnected: d.ha.connected, haConfigured: d.ha.configured, states: d.ha.states, sessions: d.sessions, streams: d.streams || [], vote: d.vote ?? null, appSession: d.appSession || null });
    });
    es.addEventListener('states', (e) => {
      const changed = JSON.parse(e.data);
      const states = { ...real.states };
      for (const [id, s] of Object.entries(changed)) { if (s) states[id] = s; else delete states[id]; }
      set({ states });
    });
    es.addEventListener('ha', (e) => set({ haConnected: JSON.parse(e.data).connected }));
    es.addEventListener('sessions', (e) => set({ sessions: JSON.parse(e.data), sessionsAt: Date.now() }));
    // Everything playing on the Plex server, behind the "N streams" pill.
    es.addEventListener('appsession', (e) => set({ appSession: JSON.parse(e.data) }));
    es.addEventListener('streams', (e) => set({ streams: JSON.parse(e.data) }));
    // Saved on the admin page: pick up the new entities, apps and display options.
    es.addEventListener('settings', () => loadSettings());
    // The sleep timer, armed from Showtime and counted down by the server.
    es.addEventListener('sleep', (e) => {
      const d = JSON.parse(e.data);
      set({ sleep: d.mode ? d : null });
      if (d.fired) toast(`Room off ${d.fired}`);
    });
    // A long pause: the projector goes to standby at d.at unless someone says Keep on.
    es.addEventListener('pausewarn', (e) => { const d = JSON.parse(e.data); set({ pauseWarn: d.at ? d : null }); });
    // "Surprise me" from voice or an automation: the server picked, the panel reveals it.
    es.addEventListener('mystery', (e) => set({ mystery: JSON.parse(e.data) }));
    // A sound the room's speaker could not take (it is asleep): the wall panel plays it.
    es.addEventListener('sound', (e) => set({ sound: { ...JSON.parse(e.data), at: Date.now() } }));
    // A film just finished: the panel asks how it was.
    es.addEventListener('rate', (e) => set({ rate: JSON.parse(e.data) }));
    // Tonight's plan: the film, the time, where the evening is. {} when there is none.
    es.addEventListener('tonight', (e) => { const d = JSON.parse(e.data); set({ tonight: d?.item ? d : null }); });
    // Movie night: the shortlist and the running tally.
    es.addEventListener('vote', (e) => set({ vote: JSON.parse(e.data) }));
    // Home Assistant (or anything with access to the panel's API) can move the panel to a route.
    es.addEventListener('navigate', (e) => { const d = JSON.parse(e.data); onNavigate?.(d.route); });
    // EventSource reconnects by itself; only call it offline if that has not worked after 8 s.
    es.onerror = () => {
      downSince = downSince || Date.now();
      if (Date.now() - downSince > RELOAD_AFTER_MS) fetch('/healthz', { cache: 'no-store' }).then((r) => { if (r.ok && downSince) location.reload(); }).catch(() => {});
      clearTimeout(offlineTimer);
      offlineTimer = setTimeout(() => { if (es.readyState !== EventSource.OPEN) set({ connected: false }); }, 8000);
      if (es.readyState !== EventSource.CLOSED) return;
      es.close();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, 30000);
    };
    es.onopen = () => {
      clearTimeout(offlineTimer);
      // What changed while the stream was down was announced to nobody: fetch it now.
      if (downSince) loadSettings();
      loadTonight(); loadRate();
      downSince = null; retryMs = 1000;
      set({ connected: true });
    };
  };
  connect();
}

export const useEntity = (id) => useStore((s) => (id ? s.states[id] : undefined));
// Is the house's admin at this panel: their room sensor says so, or one of their devices is within
// reach of it. The server's games.adminHere is the same rule and the one that is enforced.
export function useAdminHere() {
  const e = useStore((s) => s.entities) || {};
  const at = useEntity(e.adminRoomSensor)?.state;
  const near = useEntity(e.adminNearSensor)?.state || '';
  return Boolean(e.adminRoom && at && at.toLowerCase() === e.adminRoom.toLowerCase())
    || near.split(' ').some((id) => (e.adminNearIds || []).includes(id));
}

// What the theater is playing, whichever box plays it. Films in Plezy run on the projector's own
// Android, where the Apple TV sees nothing, so the theater's Plex session (PLEX_PLAYER_NAME) comes
// first and the Apple TV is the fallback. Returns 'playing', 'paused', 'buffering', or the Apple
// TV's own state ('idle', 'off', ...) when no film is running.
export function playbackState(s = state) {
  const session = s.sessions?.[0];
  if (session?.state) return session.state;
  const atv = s.states[s.entities?.appleTv]?.state;
  // SmartTube / YouTube on the projector, when the Apple TV is not what is playing.
  if (s.appSession && s.appSession.state !== 'idle' && !['playing', 'paused', 'buffering'].includes(atv)) return s.appSession.state;
  return atv;
}

// Load data once per key; returns [data, error, reload].
// Loads once and again when the deps change. A load that fails is retried with backoff until
// it succeeds, and one that failed is run again the moment the live stream comes back or the
// page is shown again: a wall panel waking from its screensaver reloads while its network and
// Plex are still coming up, and without this a row sat at "Loading Plex..." until someone
// cleared the cache. A refresh that fails keeps what was already showing.
// Every load remembers its last answer, so a page opened again - or warmed in the background by
// the app - draws at once from what it had and then refreshes. The answer is filed under the
// paths the loader asked for as it started (two loads that fetch the same thing share it; a movie
// and a show with the same id do not), so nothing a loader leaves out of its deps can mix them
// up. A loader that fetches nothing up front (a ready value, or a request made only later) is
// simply not remembered.
const remembered = new Map();
function begin(fn) {
  const paths = [];
  noting = paths;
  let promise;
  try { promise = Promise.resolve(fn()); } catch (e) { promise = Promise.reject(e); } finally { noting = null; }
  const key = paths.length ? paths.join('\n') : null;
  if (key) promise = promise.then((d) => { remembered.set(key, d); return d; });
  promise.catch(() => {});     // a page closed before its load failed: nobody is left to tell
  return { key, promise };
}
export function useLoad(fn, deps) {
  // The first load starts while drawing, so its remembered answer can be drawn straight away.
  const first = useRef(null);
  const [res, setRes] = useState(() => {
    first.current = begin(fn);
    return { data: first.current.key ? remembered.get(first.current.key) : undefined, error: null };
  });
  const [n, setN] = useState(0);
  const failed = useRef(false);
  useEffect(() => {
    let live = true; let timer; let wait = 3000;
    const run = () => {
      const load = first.current || begin(fn);
      if (!first.current && load.key && remembered.has(load.key)) setRes((r) => ({ data: remembered.get(load.key), error: r.error }));
      first.current = null;
      load.promise.then(
        (data) => { if (!live) return; failed.current = false; setRes({ data, error: null }); },
        (error) => {
          if (!live) return;
          failed.current = true;
          setRes((r) => ({ data: r.data ?? null, error }));
          timer = setTimeout(run, wait); wait = Math.min(wait * 2, 60000);
        });
    };
    setRes((r) => ({ data: r.data, error: null }));
    run();
    return () => { live = false; clearTimeout(timer); };
  }, [...deps, n]);
  useEffect(() => {
    const again = () => { if (failed.current) setN((x) => x + 1); };
    const onVisible = () => { if (document.visibilityState === 'visible') again(); };
    document.addEventListener('visibilitychange', onVisible);
    let wasConnected = state.connected;
    const unsub = subscribe(() => { if (state.connected && !wasConnected) again(); wasConnected = state.connected; });
    return () => { document.removeEventListener('visibilitychange', onVisible); unsub(); };
  }, []);
  return [res.data, res.error, () => setN((x) => x + 1)];
}

// ---------- small helpers ----------

export const clock = (d = new Date()) => {
  const h = d.getHours() % 12 || 12;
  return { hm: `${h}:${String(d.getMinutes()).padStart(2, '0')}`, ampm: d.getHours() < 12 ? 'AM' : 'PM' };
};
export const endsAt = (remainingMs) => { const c = clock(new Date(Date.now() + remainingMs)); return `${c.hm} ${c.ampm}`; };
export const runtime = (ms) => {
  if (!ms) return '';
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
export const mmss = (sec) => {
  if (sec == null || Number.isNaN(sec)) return '';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

// HA's media_position is as of media_position_updated_at; extrapolate while playing.
export function livePosition(st) {
  const a = st?.attributes || {};
  if (a.media_position == null) return null;
  let pos = a.media_position;
  if (st.state === 'playing' && a.media_position_updated_at) pos += (Date.now() - Date.parse(a.media_position_updated_at)) / 1000;
  return Math.min(pos, a.media_duration || pos);
}

// The Christmas countdown, from the first of November: "31 days until Christmas", "Christmas
// Eve", "Merry Christmas" on the day, and nothing the rest of the year. "?countdown=1" on a route
// shows it out of season.
export function christmasCountdown(now = new Date(), force = false) {
  const m = now.getMonth(), d = now.getDate();
  if (!force && !(m === 10 || (m === 11 && d <= 25))) return null;
  // Thanksgiving itself (fourth Thursday of November) greets instead of counting.
  const first = new Date(now.getFullYear(), 10, 1).getDay();
  if (m === 10 && d === 1 + ((4 - first + 7) % 7) + 21) return { days: 0, text: 'Happy Thanksgiving' };
  const xmas = new Date(now.getFullYear(), 11, 25);
  const today = new Date(now.getFullYear(), m, d);
  const days = Math.round((xmas - today) / 864e5);
  if (days < 0) return null;
  if (days === 0) return { days, text: 'Merry Christmas' };
  if (days === 1) return { days, text: "Christmas Eve" };
  return { days, text: `${days} days to Christmas` };
}
