// "#/lobby?demo=1": the lobby for a picture or a visitor. The titles are real ones that have just
// come out (Seerr's trending list, the one the Request page shows); the progress, the episode
// numbers and the evenings they fall on are made up. Nothing here comes from the house's history,
// its library or what is playing.

const DAY = 86400e3, RECENT = 180;
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Trending results -> what each lobby card shows. Every title is used once.
export function demoSet(results, now = new Date()) {
  const today = localDay(now), since = localDay(new Date(now - RECENT * DAY));
  const fresh = [...new Map(results.map((r) => [r.title, r])).values()]
    .filter((r) => r.poster && r.releaseDate && r.releaseDate < today && r.releaseDate >= since);
  const shows = fresh.filter((r) => r.mediaType === 'tv'), films = fresh.filter((r) => r.mediaType === 'movie');
  // An episode a week since it started, so a new show is not on its tenth.
  const episode = (r) => 1 + Math.floor((now - new Date(`${r.releaseDate}T00:00:00`)) / (7 * DAY));
  const at = (offset, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour);
  const airing = (offset) => (r, i) => ({ kind: 'tv', pick: true, seriesId: r.id, tmdbId: r.id, title: r.title, year: r.year, poster: r.poster,
    season: 1, episode: episode(r), at: at(offset, 20 + i).toISOString(), hasFile: at(offset, 20 + i) <= now });
  const inCinemas = (offset) => (r) => ({ kind: 'movie', pick: true, id: `demo-${r.id}`, title: r.title, year: r.year, poster: r.poster, date: localDay(at(offset, 0)), release: 'cinema' });
  const [hero] = shows, [score] = films;
  return {
    deck: hero ? [{ id: 'demo', type: 'episode', showTitle: hero.title, season: 1, episode: episode(hero), summary: hero.overview, year: hero.year,
      art: hero.backdrop || hero.poster, duration: 54 * 60e3, viewOffset: 31 * 60e3 }] : [],
    events: [...shows.slice(1, 4).map(airing(-1)), ...shows.slice(4, 6).map(airing(0)), ...films.slice(1, 2).map(inCinemas(0)),
      ...shows.slice(6, 8).map(airing(1)), ...films.slice(2, 3).map(inCinemas(1))],
    music: score ? { media_title: 'Opening Titles', media_artist: score.title, media_album_name: 'Original Soundtrack', cover: score.poster } : {},
  };
}

// The lobby's own requests, answered from the set instead of the server. load() gives the set,
// call() asks the server. Any other Plex path is refused while the demo is on (see get in
// api.mjs), and the rest are asked for real.
export const DEMO_ANSWERS = {
  '/api/plex/ondeck?size=8': (load) => load().then((d) => d.deck),
  '/api/calendar?back=1&ahead=1': (load) => load().then((d) => ({ events: d.events })),
  '/api/seerr/requests?take=10': async () => null,
  '/api/seerr/arrivals': async () => [],
  '/api/games': (load, call) => call('/api/games').then((g) => ({ ...g, pc: null })),   // the sources, not what the PC is playing
};

// The live store with the room set for an evening: lights down, projector on, music playing.
export function demoState(s) {
  const e = s.entities, states = { ...s.states };
  const put = (id, state, attributes) => { if (id) states[id] = { state, attributes: { ...s.states[id]?.attributes, ...attributes } }; };
  put(e.projector, 'on', { app_id: null });
  put(e.projectorPictureSwitch, 'on');
  put(e.projectorShowing, s.projectorApps?.[0]?.package || 'unknown');
  put(e.appleTv, 'off');
  put('input_select.theater_scene', 'Pre-show');
  (e.lights || []).forEach((id, i) => {
    const list = s.states[id]?.attributes?.effect_list;
    put(id, 'on', { brightness: [102, 166, 128][i % 3], rgb_color: null, ...(list?.length > 1 ? { effect: ['Candle Flicker', 'Aurora'].find((x) => list.includes(x)) || list[1] } : { color_mode: 'color_temp', color_temp_kelvin: 2700 }) });
  });
  const player = e.musicPlayers?.[0];
  if (player) states[player] = { state: s.demo?.music.media_title ? 'playing' : 'idle', attributes: { volume_level: 0.35, media_position: 48, media_duration: 214, ...s.demo?.music } };
  return { ...s, states, entities: { ...e, dogSensors: [], ai: null, soundbar: e.soundbar && { ...e.soundbar, rears: [] } },
    sessions: [], streams: [], appSession: null, tonight: null, mystery: null, rate: null, vote: null, sleep: null, pauseWarn: null, sound: null,
    deckFrom: 'Seerr' };   // who the Continue card waits for, and names when it does not answer
}
