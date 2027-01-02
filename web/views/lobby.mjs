// Lobby: continue watching, scenes, projector, lights, just added and the pre-show music bar.

import { useState, useRef, useEffect } from 'preact/hooks';
import { html, Icon, Play, Pause, Prev, Next, Skip, Seg, Range, Header, H2 } from '../lib/ui.mjs';
import { get, post, act, useLoad, useStore, useEntity, useAdminHere, runtime, endsAt, livePosition, mmss, toast, celebrate, clearMystery, christmasCountdown, openTonight, openSound } from '../lib/api.mjs';
import { go, route } from '../app.mjs';
import { EffectPreview, EffectTile, byMood, familyOf, curated } from '../lib/effects.mjs';
import { StreamsChip, StreamsSheet } from './streams.mjs';
import { MysterySheet } from './mystery.mjs';
import { SleepChip } from './sleep.mjs';
import { DayCard } from './calendar.mjs';

const SCENES = [
  { name: 'pre_show', label: 'Pre-show', desc: 'Warm lights · music', icon: 'music' },
  { name: 'movie_time', label: 'Movie time', desc: 'Lights fade · projector on', icon: 'film' },
  { name: 'intermission', label: 'Intermission', desc: 'Pause · lights 30%', icon: 'cup' },
  { name: 'lights_up', label: 'Lights up', desc: 'Full bright · music off', icon: 'sun' },
];

export function Lobby() {
  const ents = useStore((s) => s.entities);
  const temp = useEntity(ents.temperature);
  const occ = useEntity(ents.occupancy);
  const plan = useStore((s) => s.tonight);
  const soundbar = useStore((s) => s.entities.soundbar);
  // A rear speaker left off its dock is the thing that goes wrong with detachable rears.
  const undocked = useStore((s) => (s.entities.soundbar?.rears || []).filter((r) => s.states[r.docked]?.state === 'off').map((r) => r.channel));
  const tv = useEntity(ents.appleTv);
  const [requests] = useLoad(() => get('/api/seerr/requests?take=10').catch(() => null), []);
  const downloading = requests?.results?.filter((r) => r.label === 'Downloading').length || 0;
  // Steam downloads on the gaming PC, for a pill of their own.
  const [gamesHead] = useLoad(() => get('/api/games'), []);
  const steamDl = gamesHead?.pc?.downloads || [];
  useArrivals();   // confetti when a request lands
  const [streamsOpen, setStreamsOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  // "#/lobby?mystery=1" opens the box straight away - handy from a Home Assistant automation
  // ("surprise me") and for screenshots.
  const [mystery, setMystery] = useState(route.params.mystery === '1' || typeof route.params.mystery === 'number');
  // "Hey Jarvis, surprise me": the server picked and pushed it to every panel.
  const spoken = useStore((s) => s.mystery);
  useEffect(() => { if (spoken) setMystery(false); }, [spoken]);   // its own sheet takes over
  // Answered here: the other panels put theirs away.
  const dismiss = () => { if (spoken) { clearMystery(); post('/api/mystery/dismiss', { id: spoken.shared }).catch(() => {}); } };
  const services = useStore((s) => s.services) || {};
  const countdown = christmasCountdown(new Date(), route.params.countdown === '1');
  const weekday = new Date().toLocaleDateString('en-US', { weekday: 'long' });
  const part = new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening';

  return html`<main class="view">
    <${Header} title="Home Theater" kicker=${countdown ? `${weekday} ${part} · ${countdown.text}` : `${weekday} ${part}`}>
      <${StreamsChip} onClick=${() => setStreamsOpen(true)} />
      <button type="button" class=${`chip ${plan ? 'on' : ''}`} onClick=${() => openTonight()}><${Icon} name="film" size=${20} />${plan ? `Tonight · ${plan.at ? new Date(plan.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : plan.state === 'feature' ? 'on' : 'ready'}` : 'Tonight'}</button>
      ${soundbar && html`<button type="button" class=${`chip ${undocked.length ? 'warn' : ''}`} onClick=${() => openSound()}><${Icon} name="spk" size=${20} />${undocked.length ? `${undocked.join(' and ')} rear off its dock` : 'Sound'}</button>`}
      <button type="button" class="chip" onClick=${() => go('pick')}><${Icon} name="dice" size=${20} />Movie night</button>
      <${SleepChip} />
      ${downloading > 0 && html`<button type="button" class="chip warn" onClick=${() => go('request')}><${Icon} name="dl" size=${20} />${downloading} downloading</button>`}
      ${steamDl.length > 0 && html`<button type="button" class="chip warn" onClick=${() => go('games')}><${Icon} name="pad" size=${20} />${steamDl.length === 1 ? `${steamDl[0].name} · ${steamDl[0].percent}%` : `${steamDl.length} games downloading`}</button>`}
    <//>
    <div class="lobby-grid">
      <${Continue} />
      <${Projector} />
      <${Lights} />
      <div class="right-col">
        <${Scenes} />
        <${DayCard} />
        <${MusicBar} />
      </div>
    </div>
    ${streamsOpen && html`<${StreamsSheet} onClose=${() => setStreamsOpen(false)} />`}
    ${scanOpen && html`<${ScanToRequest} onClose=${() => setScanOpen(false)} />`}
    ${(mystery || spoken) && html`<${MysterySheet} initial=${spoken} key=${spoken?.item?.id || 'box'} onClose=${() => { setMystery(false); dismiss(); }} onStart=${() => { setMystery(false); clearMystery(); }}
      onElse=${() => { setMystery(true); dismiss(); }} />`}
  </main>`;
}

// A guest with a phone can add something to the request queue without borrowing the panel: the
// QR opens Seerr's own search page. The panel only draws the code; Seerr handles the sign-in.
function ScanToRequest({ onClose }) {
  const [url] = useLoad(() => get('/api/seerr/url').catch(() => null), []);
  const link = url?.url || '';
  return html`<div class="sheet dark tx-suede" role="dialog" aria-label="Scan to request">
    <div class="h">
      <div><div class="eyebrow">Anything missing?</div><div class="t">Scan to request</div></div>
      <button type="button" class="icon-btn" style="width:46px;height:46px;background:rgba(0,0,0,.25)" aria-label="Close" onClick=${onClose}><${Icon} name="x" color="#F4F0E8" /></button>
    </div>
    <div class="scan-body">
      ${link
        ? html`<img class="qr" src=${`/api/vote/qr.svg?url=${encodeURIComponent(link)}`} alt="" />
          <div class="scan-text">
            <p>Point a phone at the code, search for the film or show, and ask for it. It lands in the request queue and the panel says so when it arrives in Plex.</p>
            <code>${link.replace(/^https?:\/\//, '')}</code>
          </div>`
        : html`<p class="empty">Seerr is not set up yet.</p>`}
    </div>
  </div>`;
}

// Requested titles that landed in Plex in the last two days, newest first, minus ones dismissed on
// this panel.
function useArrivals() {
  const [all] = useLoad(() => get('/api/seerr/arrivals').catch(() => []), []);
  const [gone, setGone] = useState(() => { try { return JSON.parse(localStorage.getItem('tp-dismissed') || '[]'); } catch { return []; } });
  // The first sight of a new arrival is worth confetti; after that it is just a chip.
  useEffect(() => {
    if (!all?.length) return;
    let seen = [];
    try { seen = JSON.parse(localStorage.getItem('tp-seen-arrivals') || '[]'); } catch {}
    const fresh = all.map((a) => a.id).filter((id) => !seen.includes(id));
    if (!fresh.length) return;
    try { localStorage.setItem('tp-seen-arrivals', JSON.stringify([...seen, ...fresh].slice(-80))); } catch {}
    if (seen.length) celebrate();          // not on this panel's very first load
  }, [all]);
  const dismiss = (id) => {
    const next = [...gone, id].slice(-50);
    setGone(next);
    try { localStorage.setItem('tp-dismissed', JSON.stringify(next)); } catch {}
  };
  return { list: (all || []).filter((a) => !gone.includes(a.id)), dismiss };
}

function Continue() {
  const [deck, deckErr, retry] = useLoad(() => get('/api/plex/ondeck?size=8'), []);
  const from = useStore((s) => s.deckFrom) || 'Plex';   // the demo's titles come from Seerr
  const [i, setI] = useState(0);
  const [drag, setDrag] = useState(0);
  const sessions = useStore((s) => s.sessions);
  const app = useStore((s) => s.appSession);
  const apps = useStore((s) => s.projectorApps) || [];
  const swipe = useRef(null);
  const swallowUntil = useRef(0);
  // Something from another app (SmartTube) is on the projector and Plex has nothing playing: the card
  // shows it, with the same buttons, rather than the next film on deck.
  if (app && app.state !== 'idle' && !sessions?.[0]) {
    const name = apps.find((a) => a.package === app.app)?.name || 'Projector';
    const paused = app.state === 'paused';
    return html`<section class="hero dark tx-suede">
      <div class="slide">
      ${app.thumb
        ? html`<div class="art"><img src=${app.thumb} alt="" draggable="false" /></div>`
        : html`<div class="art" style="display:flex;align-items:center;justify-content:center"><${Icon} name="youtube" size=${140} color="#F4F0E8" /></div>`}
      <div class="body">
        <div class="eyebrow" style="white-space:nowrap">${paused ? 'Paused' : 'Now playing'} · ${name}</div>
        <div class="sub clamp3" style="font-size:34px;line-height:1.15">${app.title}</div>
        <div style="flex-grow:1"></div>
        <div style="display:flex;gap:12px">
          <button type="button" class="btn primary" style="height:66px;flex-grow:1" onClick=${() => act({ action: 'transport', cmd: paused ? 'play' : 'pause' })}>${paused ? html`<${Play} />Resume` : html`<${Pause} />Pause`}</button>
          <button type="button" class="btn ghost" style="height:66px;width:66px;padding:0;flex-shrink:0" aria-label="Stop" onClick=${() => act({ action: 'transport', cmd: 'stop' })}><${Icon} name="x" size=${28} color="#F4F0E8" /></button>
        </div>
      </div>
      </div>
    </section>`;
  }
  if (!deck && deckErr) return html`<section class="hero dark tx-suede"><div class="empty" style="flex-grow:1;display:flex;flex-direction:column;gap:14px;align-items:center;justify-content:center">${from} isn't answering, trying again<button type="button" class="btn ghost" onClick=${retry}>Retry now</button></div></section>`;
  if (!deck) return html`<section class="hero dark tx-suede"><div class="empty" style="flex-grow:1">Loading ${from}…</div></section>`;
  if (!deck.length) return html`<section class="hero dark tx-suede"><div class="empty" style="flex-grow:1;color:#C7B39E">Nothing in progress. Pick something from Watch.</div></section>`;
  const it = deck[i % deck.length];
  // When the theater is already playing this title the card follows the live session, not the deck.
  const live = sessions?.find((x) => String(x.id) === String(it.id));
  const pos = live?.viewOffset ?? it.viewOffset;
  const pct = it.duration ? Math.round((pos / it.duration) * 100) : 0;
  // Coming back after days away: when it was, how far in, and who was watching.
  const rewind = it.viewOffset > 0 && it.lastViewedAt && Date.now() - it.lastViewedAt > 36 * 3600e3
    ? `Last time ${ago(it.lastViewedAt)} · ${runtime(it.viewOffset)} in${it.who ? ` · with ${it.who}` : ''}` : '';
  const left = (it.duration || 0) - (pos || 0);
  const name = it.showTitle || it.title;
  const n = deck.length;
  const at = i % n;

  // Swipe left/right to move through the deck. A swipe never counts as a tap on the buttons.
  const down = (e) => { if (n > 1 && live) swipe.current = { x: e.clientX, y: e.clientY, moved: false }; };
  const move = (e) => {
    const s = swipe.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    if (!s.moved && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(e.clientY - s.y)) s.moved = true;
    if (s.moved) setDrag(dx);
  };
  const up = (e) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s?.moved) return;
    const dx = e.clientX - s.x;
    if (dx < -70) setI((at + 1) % n);
    else if (dx > 70) setI((at - 1 + n) % n);
    setDrag(0);
    swallowUntil.current = Date.now() + 400; // the click that ends a drag is not a tap
  };
  const guard = (e) => { if (Date.now() < swallowUntil.current) { e.stopPropagation(); e.preventDefault(); } };
  const cancel = () => { swipe.current = null; setDrag(0); };

  return html`<section class="hero dark tx-suede swipe" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${cancel} onPointerLeave=${cancel} onClickCapture=${guard}>
    <div class="slide" key=${it.id} style=${drag ? `transform:translateX(${drag * 0.6}px);opacity:${Math.max(0.35, 1 - Math.abs(drag) / 500)};transition:none` : ''}>
    <div class="art">
      <img src=${it.art || it.still} alt="" draggable="false" />
            <div class="name">${name}</div>
    </div>
    <div class="body">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div class="eyebrow" style="white-space:nowrap">${live ? (live.state === 'paused' ? 'Paused' : 'Now playing') : 'Continue watching'}</div>

      </div>
      ${it.showTitle && html`<div class="sub">Season ${it.season}, Episode ${it.episode}${it.title && ` · ${it.title}`}</div>`}
      <p>${it.summary}</p>
      <div style="flex-grow:1"></div>
      <div>
        <div class=${pct ? "bar" : "bar none"} style=${`--p:${pct}`}><i style=${`width:${pct}%`}></i></div>
        <div class="times"><span>${[it.year, it.viewOffset ? `${runtime(left)} left` : runtime(left)].filter(Boolean).join(' · ')}</span>${live && live.state !== 'paused' && html`<span>ends ${endsAt(left)}</span>`}</div>
      </div>
      ${rewind && html`<div class="rewind"><${Icon} name="moon" size=${18} color="var(--gold)" />${rewind}</div>`}
      <div style="display:flex;gap:12px">
        ${live
          ? html`<button type="button" class="btn primary" style="height:66px;flex-grow:1" onClick=${() => act({ action: 'transport', cmd: 'play_pause' })}>${live.state === 'paused' ? html`<${Play} />Resume` : html`<${Pause} />Pause`}</button>
            <button type="button" class="btn ghost" style="height:66px;width:66px;padding:0;flex-shrink:0" aria-label="Stop" onClick=${() => act({ action: 'transport', cmd: 'stop' })}><${Icon} name="x" size=${28} color="#F4F0E8" /></button>`
          : html`<button type="button" class="btn primary" style="height:66px;flex-grow:1" onClick=${() => play(it, true)}><${Play} />${it.viewOffset ? 'Resume' : 'Play'}</button>`}
        ${!live && rewind && html`<button type="button" class="btn ghost" style="height:66px;flex-shrink:0" title="Play the last two minutes again first" onClick=${() => play(it, true, { offset: Math.max(0, it.viewOffset - 120000) })}><${Icon} name="back" size=${24} color="#F4F0E8" />Recap</button>`}
        ${!live && it.viewOffset > 0 && html`<button type="button" class="btn ghost" style="height:66px;width:66px;padding:0;flex-shrink:0" aria-label="Start over" title="Start over" onClick=${() => play(it, false)}><${Icon} name="back" size=${28} color="#F4F0E8" /></button>`}
        ${!live && it.type === 'movie' && !it.viewOffset && html`<button type="button" class="btn ghost" style="height:66px;flex-shrink:0" title="Plan the evening around it" onClick=${() => openTonight(it)}><${Icon} name="film" size=${24} color="#F4F0E8" />Tonight</button>`}
      </div>
    </div>
    </div>
  </section>`;
}

const ago = (ms) => { const d = Math.round((Date.now() - ms) / 86400e3); return d <= 1 ? 'yesterday' : d < 14 ? `${d} days ago` : d < 60 ? `${Math.round(d / 7)} weeks ago` : `${Math.round(d / 30)} months ago`; };

export async function play(item, resume = true, extra = {}) {
  const r = await act({ action: 'play', ratingKey: item.id, type: item.type, offset: resume ? item.viewOffset : 0, ...extra });
  if (!r) return;
  const name = `${item.showTitle ? `${item.showTitle}: ` : ''}${item.title}`;
  toast(r.preroll ? `Lights down… ${name} in ${r.preroll}s` : `Starting ${name}`);
  go('showtime');
}

function Scenes() {
  const scene = useEntity('input_select.theater_scene')?.state;
  const map = { 'Pre-show': 'pre_show', 'Movie time': 'movie_time', Intermission: 'intermission', 'Lights up': 'lights_up' };
  const active = map[scene];
  return html`<section class="scenes tx-maple" aria-label="Scenes">
    <div class="grid">
      ${SCENES.map((s) => html`<button type="button" class="scene" aria-pressed=${s.name === active ? 'true' : 'false'} onClick=${async () => { const ok = await act({ action: 'scene', name: s.name }); if (ok && s.name === 'intermission') go('intermission', { auto: true }); }}>
        <${Icon} name=${s.icon} size=${38} color=${s.name === active ? 'var(--gold)' : 'var(--acc)'} />
        <span><span class="n">${s.label}</span><br /><span class="d">${s.desc}</span></span>
      </button>`)}
    </div>
  </section>`;
}

// Sources: the Apple TV, then what is wired straight to the projector (the Unraid VM), then the
// consoles on the HDMI switcher, all from games.json. Apps open on the projector's own Android.
const SOURCE_ICONS = { tv: 'tv', pad: 'pad', joystick: 'joystick', remote: 'remote', monitor: 'server', server: 'server', steam: 'playc' };
const APP_ICONS = [[/plex|plezy/i, 'plex'], [/you ?tube|smarttube/i, 'youtube'], [/moonlight|parsec|steam link/i, 'pad']];
const appIcon = (a) => a.icon || APP_ICONS.find(([re]) => re.test(a.name))?.[1] || 'app';

// What is on screen: the theater's Plex session (when PLEX_PLAYER_NAME pins it down), else the
// Apple TV's own now-playing when it is the source.
// What is on the wall when nothing above is playing: the source on the projector's input (from
// the plugin's Showing sensor, which follows inputs changed anywhere), else the last one picked here.
function sourceLine(showing, current, games) {
  const sources = games?.sources || [];
  const input = showing && showing.match(/^HDMI \d/)?.[0];
  if (showing && !input) return showing;   // an app on the projector itself
  const picked = sources.find((x) => x.id === current);
  if (!input) return picked?.name || null;
  const direct = sources.find((x) => x.via !== 'switcher' && x.projectorInput === input);
  if (direct) {
    if (!/^(windows|steam|pc|gaming)/i.test(direct.id)) return direct.name;
    const bits = [direct.name, games?.pc?.playing?.name, games?.pc?.streamingTo && `streaming to ${games.pc.streamingTo}`].filter(Boolean);
    return bits.join(' · ');
  }
  if (games?.switcher?.projectorInput === input) return picked?.via === 'switcher' ? picked.name : 'Game switcher';
  return showing;
}

// The panel source on the projector's input: a source wired straight to that input, or the one
// the game switcher has selected when the input is the switcher's.
function sourceOnWall(showing, games, switcher) {
  const input = showing && showing.match(/^HDMI \d/)?.[0];
  if (!input) return null;
  const sources = games?.sources || [];
  const direct = sources.find((x) => x.via !== 'switcher' && x.projectorInput === input);
  if (direct) return direct.id;
  if (games?.switcher?.projectorInput !== input || !switcher) return null;
  const n = (switcher.attributes?.options || []).indexOf(switcher.state) + 1;
  return sources.find((x) => x.via === 'switcher' && (x.option === switcher.state || x.input === n))?.id || null;
}

function useNowPlaying(on, current, tv, games) {
  const showing = useEntity(useStore((s) => s.entities.projectorShowing))?.state;
  const sessions = useStore((s) => s.sessions);
  const own = useStore((s) => s.ui?.theaterSessions);
  const appSession = useStore((s) => s.appSession);
  if (!on) return null;
  const s = own && sessions?.[0];
  if (s) {
    const left = (s.duration || 0) - (s.viewOffset || 0);
    const name = s.type === 'episode' ? `${s.showTitle} S${s.season}·E${s.episode}` : s.title;
    return `${s.state === 'paused' ? 'Paused · ' : ''}${name}${left > 0 ? ` · ${runtime(left)} left` : ''}`;
  }
  if (current === 'appletv' && tv && ['playing', 'paused'].includes(tv.state) && tv.attributes?.media_title) {
    const a = tv.attributes;
    return `${tv.state === 'paused' ? 'Paused · ' : ''}${a.media_series_title ? `${a.media_series_title} · ` : ''}${a.media_title}`;
  }
  const app = appSession && appSession.state !== 'idle' ? appSession : null;
  if (app) return `${app.state === 'paused' ? 'Paused · ' : ''}${app.title}`;
  // The projector's sensor says SmartTube; the panel calls it YouTube.
  return sourceLine(['unknown', 'unavailable'].includes(showing) ? null : showing?.replace(/smarttube/i, 'YouTube'), current, games);
}

function Projector() {
  const ents = useStore((s) => s.entities);
  const apps = useStore((s) => s.projectorApps) || [];
  const proj = useEntity(ents.projector);
  const tv = useEntity(ents.appleTv);
  const [games, gamesErr, reload] = useLoad(() => get('/api/games'), []);
  // What the PC is playing changes; ask again now and then.
  useEffect(() => { if (!games?.pc) return undefined; const t = setInterval(reload, 30000); return () => clearInterval(t); }, [games?.pc != null]);
  const [picked, setPicked] = useState(null);
  const [pickedApp, setPickedApp] = useState(null);   // an app just tapped, lit until the projector confirms (its Showing sensor lags ~20 s)
  const [menu, setMenu] = useState(false);
  const [want, setWant] = useState(null);   // a picture mode asked for, until the projector reports it
  const menuRef = useRef(null);
  // A tap anywhere outside the open menu closes it.
  useEffect(() => {
    if (!menu) return undefined;
    const close = (e) => { if (!menuRef.current?.contains(e.target)) setMenu(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);
  const adminHere = useAdminHere();
  const hasProj = Boolean(ents.projector);
  // Until the projector's own entity exists, the Apple TV's power state stands in for it (CEC).
  const pictureOff = useEntity(ents.projectorPictureSwitch)?.state === 'off';
  const on = hasProj ? proj && !pictureOff && !['off', 'standby', 'unavailable'].includes(proj.state) : tv && !['off', 'standby', 'unavailable'].includes(tv.state);
  const pictureEnt = useEntity(ents.pictureMode);
  const picture = pictureEnt?.state;
  const proj_modes = pictureEnt?.attributes?.options;
  const applied = useEntity(ents.projectorPicture)?.state;
  const confirmed = applied && !['unknown', 'unavailable'].includes(applied) ? applied : picture;
  useEffect(() => { if (want && confirmed === want) setWant(null); }, [confirmed, want]);
  useEffect(() => { if (!want) return undefined; const t = setTimeout(() => setWant(null), 12000); return () => clearTimeout(t); }, [want]);
  const modeOk = picture && !['unknown', 'unavailable'].includes(picture);
  const appId = on ? proj?.attributes?.app_id : null;
  // The Showing sensor names an app on the projector ("Plezy"); an input reads "HDMI 2 ..."
  const showing = useEntity(ents.projectorShowing)?.state;
  const appShown = on && showing && !/^(HDMI \d|unknown|unavailable)/.test(showing) ? showing : null;
  const shownApp = apps.find((a) => a.package === appId || a.package === appShown) || apps.find((a) => appShown && a.name.toLowerCase() === appShown.toLowerCase());
  const runningApp = picked ? null : pickedApp || shownApp;
  useEffect(() => { if (pickedApp && shownApp === pickedApp) setPickedApp(null); }, [shownApp, pickedApp]);
  useEffect(() => { if (!pickedApp && !picked) return undefined; const t = setTimeout(() => { setPickedApp(null); setPicked(null); }, 25000); return () => clearTimeout(t); }, [pickedApp, picked]);

  // In the order set on the admin page.
  const sources = (games?.sources || []).map((s) => ({ ...s, icon: s.icon?.includes(':') ? s.icon : SOURCE_ICONS[s.icon] || (s.via === 'switcher' ? 'pad' : 'screen') }));
  // Lit from what the projector shows (its Showing sensor and, behind the game switcher, the
  // switcher's input); the last source picked here only while that is unknown.
  const switcher = useEntity(games?.switcher?.entity);
  const current = picked || (runningApp || appShown ? null : sourceOnWall(showing, games, switcher) || games?.active);
  const onWall = shownApp || appShown ? null : sourceOnWall(showing, games, switcher);
  useEffect(() => { if (picked && onWall === picked) setPicked(null); }, [onWall, picked]);

  async function pickSource(s) {
    setPicked(s.id);
    const ok = await act({ action: 'game_source', id: s.id });
    if (ok) toast(`Projector: ${s.name}`); else setPicked(null);
    reload();
  }
  async function openApp(a) {
    setPicked(null); setPickedApp(a);
    if (await act({ action: 'projector_app', package: a.package })) toast(on ? `Opening ${a.name}` : `Waking the projector for ${a.name}`); else setPickedApp(null);
    reload();
  }

  return html`<section class="card proj">
    <${H2} title="Projector">${on
      ? html`<span class="modemenu" ref=${menuRef}><button type="button" class="aside mode" aria-haspopup="menu" aria-expanded=${menu} onClick=${() => setMenu(!menu)}>
          <span class=${`dot ${want ? 'dim' : 'on'}`}></span>${want || (modeOk ? picture : 'On')}<span aria-hidden="true">▾</span></button>
          ${menu && html`<div class="menu" role="menu">
            ${(proj_modes || []).map((m) => html`<button type="button" role="menuitem" aria-current=${m === picture} onClick=${() => { setMenu(false); setWant(m); act({ action: 'picture_set', option: m }); }}>${m}</button>`)}
            <button type="button" role="menuitem" class="off" onClick=${() => { setMenu(false); act({ action: 'projector', cmd: 'power_off' }); }}>Off</button></div>`}</span>`
      : html`<button type="button" class="aside mode pwr" aria-label="Turn projector on" onClick=${() => act({ action: 'projector', cmd: 'power_on' })}><${Icon} name="power" size=${18} w=${2.4} />Power on</button>`}<//>
    ${gamesErr && !games && html`<div class="empty" style="padding:6px 0;font-size:15px">Couldn't load the sources: ${gamesErr.message}. Trying again…</div>`}
    <div class="label" style="margin:22px 0 12px">Source</div>
    <div class="tiles">${sources.map((s) => html`<button type="button" class="tile" aria-pressed=${current === s.id ? 'true' : 'false'} disabled=${!hasProj} onClick=${() => pickSource(s)}>
      <${Icon} name=${s.icon} size=${38} /><span>${s.name}</span></button>`)}</div>
    ${(apps.length > 0 || appShown) && html`<div class="label" style="margin:26px 0 12px">Apps</div>
    <div class="tiles">${apps.map((a) => html`<button type="button" class="tile" aria-pressed=${runningApp === a ? 'true' : 'false'} disabled=${!hasProj || (a.admin && !adminHere)} title=${a.admin && !adminHere ? 'Only when the admin is in the room' : undefined} onClick=${() => openApp(a)}>
      <${Icon} name=${appIcon(a)} size=${38} /><span>${a.name}</span></button>`)}
      ${appShown && !runningApp && html`<button type="button" class="tile" aria-pressed="true" disabled><${Icon} name="app" size=${38} /><span>${appShown}</span></button>`}</div>`}
  </section>`;
}

const LIGHT_META = {
  'light.media_room_downlights': { name: 'Downlights', fill: '#B8792F' },
  'light.home_theater_accent_lights': { name: 'Accent lights', fill: '#C9772F' },
  'light.home_theater_wled': { name: 'LED strip', fill: '#9C4A1E' },
};

function Lights() {
  const ids = useStore((s) => s.entities.lights || []);
  const [picking, setPicking] = useState(null);
  return html`<section class="card lights-card">
    <${H2} title="Lights"><button type="button" class="link" onClick=${() => act({ action: 'aisle_glow' })}>Aisle glow</button><//>
    <div style="display:flex;flex-direction:column;gap:16px;margin-top:16px">
      ${ids.map((id) => html`<${LightRow} id=${id} onEffects=${setPicking} />`)}
    </div>
    ${(picking || (route.params.fxopen && ids.find((x) => /accent/.test(x)))) && html`<${EffectSheet} id=${picking || ids.find((x) => /accent/.test(x))} onClose=${() => setPicking(null)} />`}
  </section>`;
}

// Variant B (mockup, #/lobby?fx=b): the row itself is the picker — swipe through effects, the
// neighbours peek at the edges, tap the middle to apply.
function EffectCarousel({ id, effects, current }) {
  const list = effects.filter((e) => e !== 'None' && !/^Calibrate/i.test(e));
  const [i, setI] = useState(() => Math.max(0, list.indexOf(current)));
  const swipe = useRef(null);
  const at = (n) => list[(n + list.length) % list.length];
  const down = (e) => { swipe.current = e.clientX; };
  const up = (e) => {
    const x0 = swipe.current; swipe.current = null;
    if (x0 == null) return;
    const dx = e.clientX - x0;
    if (dx < -40) setI((v) => (v + 1) % list.length);
    else if (dx > 40) setI((v) => (v - 1 + list.length) % list.length);
    else act({ action: 'light_effect', entity_id: id, effect: at(i) });
  };
  return html`<div class="fx-carousel" onPointerDown=${down} onPointerUp=${up}>
    <div class="strip">
      <${EffectPreview} name=${at(i - 1)} h=${40} cls="side" />
      <div class="cur"><${EffectPreview} name=${at(i)} h=${52} />${at(i) === current && html`<span class="live">On</span>`}</div>
      <${EffectPreview} name=${at(i + 1)} h=${40} cls="side" />
    </div>
    <div class="name">${at(i)}<small>${at(i) === current ? 'playing · swipe for more' : 'tap to apply'}</small></div>
  </div>`;
}

// Favourites first, then every effect the light has, grouped by mood; speed and intensity at the
// bottom drive the same helpers the basement card uses.
const FAVOURITES = ['Candle Flicker', '2D Hearth', '2D Pacifica', '2D Aurora (Solar Storm)', 'Rolling Fog', '2D Clouds', 'Heartbeat Pulse', 'TwinkleFox'];

function EffectSheet({ id, onClose }) {
  const st = useEntity(id);
  const ents = useStore((s) => s.entities);
  const speedEnt = useEntity(ents.accentSpeed);
  const chosen = useStore((stt) => stt.effectFavourites);
  const [section, setSection] = useState('Favourites');
  const scroller = useRef();
  // The accent lights carry the room's named moods; other lights (the WLED strip) are offered the
  // same ones rather than WLED's own few hundred.
  const accentList = useStore((stt) => stt.states[(stt.entities.lights || []).find((id) => /accent/.test(id))]?.attributes?.effect_list);
  const all = curated((st?.attributes?.effect_list || []).filter((e) => e !== 'None' && !/^Calibrate/i.test(e)), accentList);
  const current = st?.attributes?.effect;
  const speed = Math.max(0.05, Math.min(1, (Number(speedEnt?.state) || 128) / 255));
  const favs = (chosen?.length ? chosen : FAVOURITES).filter((f) => all.includes(f)).slice(0, 8);
  // One list: favourites first, then every mood, scrolled through a section at a time.
  const sections = [{ id: 'favs', name: 'Favourites', effects: favs }, ...byMood(all)].filter((g) => g.effects.length);
  const pick = (name) => act({ action: 'light_effect', entity_id: id, effect: name });

  // The heading follows whichever section is at the top of the scroller.
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const io = new IntersectionObserver((entries) => {
      const top = entries.filter((e) => e.isIntersecting).sort((x, y) => x.boundingClientRect.top - y.boundingClientRect.top)[0];
      if (top) setSection(top.target.dataset.name);
    }, { root, rootMargin: '0px 0px -75% 0px', threshold: 0 });
    root.querySelectorAll('.fx-sec').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [sections.length]);

  return html`<div class="fx-sheet" role="dialog" aria-label="Choose an effect">
    <div class="h">
      <div><div class="eyebrow">${(st?.attributes?.friendly_name || 'Lights').replace(/^home theater\s+/i, '')}</div>
        <div class="t">Moods</div></div>
      <button type="button" class="icon-btn" style="width:46px;height:46px;background:rgba(0,0,0,.25)" aria-label="Close" onClick=${onClose}><${Icon} name="x" color="#F4F0E8" /></button>
    </div>
    <div class="fx-scroll scroll" ref=${scroller}>
      ${sections.map((g) => html`<section class="fx-sec" data-name=${g.name}>
        <div class="fx-secname">${g.name}<small>${g.effects.length}</small></div>
        <div class="fx-grid">
          ${g.effects.map((name) => html`<${EffectTile} name=${name} speed=${speed} active=${name === current} onPick=${pick} h=${34} />`)}
        </div>
      </section>`)}
    </div>
  </div>`;
}

function LightRow({ id, onEffects }) {
  const st = useEntity(id);
  const meta = LIGHT_META[id] || { name: st?.attributes?.friendly_name || id, fill: '#B8792F' };
  const on = st?.state === 'on';
  const pct = on ? Math.round(((st.attributes.brightness || 0) / 255) * 100) : 0;
  const rgb = st?.attributes?.rgb_color;
  const detail = !st ? 'Unavailable' : !on ? 'Off'
    : st.attributes.effect && st.attributes.effect !== 'Solid' ? `${pct}% · ${st.attributes.effect}`
    : st.attributes.color_mode === 'color_temp' ? `${pct}% · ${st.attributes.color_temp_kelvin}K` : `${pct}%`;
  const effects = st?.attributes?.effect_list || [];
  const effect = on && st.attributes.effect && st.attributes.effect !== 'Solid' ? st.attributes.effect : null;
  return html`<div class="light">
    <div class="head">
      <button type="button" class="name" onClick=${() => act({ action: 'light', entity_id: id, on: !on })} aria-label=${`${meta.name}: turn ${on ? 'off' : 'on'}`}>
        ${rgb && on && html`<span class="swatch" style=${`background:rgb(${rgb.join(',')})`}></span>`}${meta.name}
      </button>
      <span class="mono muted" style="font-size:15px">${detail}</span>
    </div>
    <${Range} value=${pct} label=${`${meta.name} brightness`} fill=${meta.fill}
      onCommit=${(v) => act({ action: 'light', entity_id: id, ...(v === 0 ? { on: false } : { brightness_pct: v }) })} />
    ${effects.length > 1 && route.params.fx === 'b' ? html`<${EffectCarousel} id=${id} effects=${effects} current=${effect} />`
      : effects.length > 1 && html`<button type="button" class="fx-row" onClick=${() => onEffects(id)} aria-label=${`Choose an effect for ${meta.name}`}>
      ${effect ? html`<${EffectPreview} name=${effect} h=${26} round=${8} />` : html`<span class="none">No effect</span>`}
      <span class="lbl">${effect || 'Choose'}</span><${Icon} name="chev" size=${18} color="var(--muted)" />
    </button>`}
  </div>`;
}

function MusicBar() {
  const players = useStore((s) => s.entities.musicPlayers || []);
  const id = players[0];
  const st = useEntity(id);
  const a = st?.attributes || {};
  const playing = st?.state === 'playing';
  const vol = Math.round((a.volume_level || 0) * 100);
  const pos = livePosition(st);
  const dur = a.media_duration || 0;
  const unavailable = !st || st.state === 'unavailable';
  // The art as big as the card allows; the track, then its controls under it. Which player it
  // is lives on the Music page, not here.
  return html`<section class="musicbar dark tx-suede">
    ${a.entity_picture ? html`<img class="cover" src=${`/api/ha-image?e=${encodeURIComponent(id)}&v=${encodeURIComponent(a.entity_picture)}`} alt="" />` : a.cover ? html`<img class="cover" src=${a.cover} alt="" />` : html`<div class="cover"></div>`}
    <div class="mb-body">
      <div style="min-width:0">
        <div class="ellipsis" style="font-size:24px;font-weight:600">${a.media_title || (unavailable ? 'Music player unavailable' : 'Nothing playing')}</div>
        <div class="ellipsis" style="font-size:17px;color:var(--on-choc2)">${[a.media_artist, a.media_album_name].filter(Boolean).join(' · ')}</div>
        ${dur > 0 && html`<div style="display:flex;align-items:center;gap:10px;margin-top:10px">
          <div class="bar" style="flex:1;height:5px"><i style=${`width:${Math.min(100, ((pos || 0) / dur) * 100)}%`}></i></div>
          <span class="mono" style="font-size:13px;color:var(--on-choc2)">${mmss(pos || 0)} / ${mmss(dur)}</span></div>`}
      </div>
      <div class="mb-controls">
        <button type="button" class="icon-btn" style="width:56px;height:56px" aria-label="Previous" disabled=${unavailable} onClick=${() => act({ action: 'music', cmd: 'previous', entity_id: id })}><${Prev} size=${24} color="#F4F0E8" /></button>
        <button type="button" class="icon-btn" style="width:52px;height:52px" aria-label="Back 10 seconds" disabled=${unavailable || !dur} onClick=${() => act({ action: 'music', cmd: 'seek_rel', seconds: -10, entity_id: id })}><${Skip} seconds=${-10} size=${28} color="#F4F0E8" /></button>
        <button type="button" class="icon-btn" style="width:68px;height:68px;background:var(--gold)" aria-label=${playing ? 'Pause' : 'Play'} disabled=${unavailable} onClick=${() => act({ action: 'music', cmd: 'play_pause', entity_id: id })}>
          ${playing ? html`<${Pause} size=${28} color="var(--choc2)" />` : html`<${Play} size=${28} color="var(--choc2)" />`}
        </button>
        <button type="button" class="icon-btn" style="width:52px;height:52px" aria-label="Ahead 10 seconds" disabled=${unavailable || !dur} onClick=${() => act({ action: 'music', cmd: 'seek_rel', seconds: 10, entity_id: id })}><${Skip} seconds=${10} size=${28} color="#F4F0E8" /></button>
        <button type="button" class="icon-btn" style="width:56px;height:56px" aria-label="Next" disabled=${unavailable} onClick=${() => act({ action: 'music', cmd: 'next', entity_id: id })}><${Next} size=${24} color="#F4F0E8" /></button>
        <span style="margin-left:12px;display:flex"><${Icon} name="volm" size=${22} color="var(--on-choc2)" /></span>
        <div style="flex:1;min-width:80px;max-width:200px" title="Volume"><${Range} cls="thin" value=${vol} label="Music volume" fill="var(--gold)" rest="rgba(0,0,0,.35)" onCommit=${(v) => act({ action: 'music', cmd: 'volume', level: v / 100, entity_id: id })} /></div>
      </div>
    </div>
  </section>`;
}
