// Dev helper: checks the lobby's demo set (web/lib/demo.mjs) without a server.
//   node tools/demo-check.mjs
import assert from 'node:assert/strict';
import { demoSet, demoState } from '../web/lib/demo.mjs';

const now = new Date(2027, 0, 1, 18, 0);
const r = (id, mediaType, releaseDate, title = `T${id}`) => ({ id, mediaType, title, releaseDate, year: 2026, overview: '', poster: `/p${id}`, backdrop: `/b${id}` });
const shows = Array.from({ length: 9 }, (_, i) => r(i + 1, 'tv', '2026-12-18'));
const set = demoSet([...shows, shows[0], r(20, 'movie', '2026-12-16'), r(21, 'movie', '2026-11-18'), r(22, 'movie', '2026-10-22'),
  r(30, 'tv', '1999-10-20', 'Old'), r(31, 'tv', '2027-01-04', 'Not out yet')], now);

const titles = [set.deck[0].showTitle, set.music.media_artist, ...set.events.map((e) => e.title)];
assert.equal(new Set(titles).size, titles.length, 'a title is on two cards');
assert.ok(!titles.includes('Old') && !titles.includes('Not out yet'), 'only what has just come out');
assert.equal(set.deck[0].episode, 3, 'an episode a week');
assert.deepEqual(set.events.filter((e) => e.kind === 'tv').map((e) => e.hasFile), [true, true, true, false, false, false, false], 'last night is in, tonight is not yet');
assert.deepEqual(demoSet([], now), { deck: [], events: [], music: {} });

const real = { title: 'SECRET' };
const s = demoState({ demo: set, entities: { projector: 'p', projectorShowing: 'sh', musicPlayers: ['m'], lights: ['l'], dogSensors: ['d'] }, projectorApps: [{ package: 'plex' }],
  states: { p: { state: 'playing', attributes: { app_id: 'SECRET' } }, sh: { state: 'SECRET' }, m: { state: 'playing', attributes: { media_title: 'SECRET' } } },
  sessions: [real], streams: [real], appSession: real, tonight: real, mystery: real, rate: real, vote: real, sound: real });
assert.ok(!JSON.stringify(s).includes('SECRET'), 'something really playing shows through');
console.log('demo set ok');
