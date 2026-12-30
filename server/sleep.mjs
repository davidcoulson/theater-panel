// What happens when the film ends. "Stop after this" shuts the room down; a timed sleep does it
// after so many minutes; and with nothing armed at all the lights still come up slowly, the way
// a cinema's do. The server holds all of it, not the panel, so it survives the panel reloading,
// drifting to the idle screen or being switched off in the middle of the film, and it is kept on
// disk, so it survives the server restarting too.

import { config, keep, kept } from './config.mjs';

// { mode: 'end' | 'timer', at: epoch ms | null, armedAt }
let timer = null;
let state = null;
let ctx = null;
let sawPlayback = false;
let idleSince = 0;
let viaAppleTv = false;     // the last sign of the film came from the Apple TV alone, not from Plex

// How long everything has to stay stopped before "after this" counts as the end: long enough to
// ride out the gap while a player changes titles or the Apple TV blinks through idle.
const GRACE = 45e3;
// A timer that ran out while the server was down still counts this long; later than that the room
// may be in use again.
const LATE = 5 * 60e3;

export function init(context) {
  ctx = context;
  ctx.ha.on('states', check);
  setInterval(check, 15e3).unref();
  const { sawPlayback: saw, viaAppleTv: via, ...old } = kept('sleep') || {};
  if (old.mode === 'timer' && old.at > Date.now() - LATE) {
    state = old;
    // Not before Home Assistant is there to turn anything off.
    ctx.ha.once('status', () => { if (state !== old) return; if (old.at > Date.now() - LATE) arm(); else set({}); });
  } else if (old.mode === 'end' && old.armedAt > Date.now() - 12 * 3600e3) {
    state = old;
    sawPlayback = Boolean(saw); viaAppleTv = Boolean(via);
  }
}

function arm() {
  timer = setTimeout(() => fire(`after ${state.minutes} minutes`), Math.max(0, state.at - Date.now()));
  timer.unref?.();
}
const save = () => keep('sleep', state && { ...state, sawPlayback, viaAppleTv });

export const get = () => (state ? { ...state, in: state.at ? Math.max(0, state.at - Date.now()) : null } : null);

export function set({ mode, minutes }) {
  clearTimeout(timer);
  if (mode !== 'end' && mode !== 'timer') { state = null; publish(); return get(); }
  if (mode === 'timer') {
    const m = Math.max(5, Math.min(240, Number(minutes) || 60));
    state = { mode, minutes: m, at: Date.now() + m * 60e3, armedAt: Date.now() };
    arm();
  } else {
    state = { mode, minutes: null, at: null, armedAt: Date.now() };
    sawPlayback = playing();
    idleSince = sawPlayback ? 0 : Date.now();
  }
  publish();
  return get();
}

// The players that count as "the film is running": whichever of them this room plays through.
// Not the ADB projector entity: it reads "paused" whenever Plezy is idle, so the film never ended.
// Plezy's own film shows up as a Plex session instead.
const watched = () => {
  const e = config.entities;
  return [e.appleTv, e.projectorPlexPlayer, e.plexPlayer].filter(Boolean);
};
const active = (id) => ['playing', 'paused', 'buffering'].includes(ctx?.ha.states[id]?.state);
const playing = () => ctx?.sessions().length > 0 || watched().some(active);
// Losing sight of the player is not the film ending, and neither is not having asked Plex yet after
// a restart. The entity counts only for the Apple TV: a Plex player's entity
// goes unavailable whenever its app closes, and that is how a film there ends.
const blind = () => !ctx.ha.connected || !ctx.polled() || (viaAppleTv && ['unavailable', 'unknown', undefined].includes(ctx.ha.states[config.entities.appleTv]?.state));

function check() {
  if (!ctx) return;
  if (playing()) {
    const before = `${sawPlayback} ${viaAppleTv}`;
    sawPlayback = true; idleSince = 0;
    viaAppleTv = !ctx.sessions().length && active(config.entities.appleTv);
    if (state && before !== `${sawPlayback} ${viaAppleTv}`) save();
    return;
  }
  if (!sawPlayback) return;                       // nothing has played yet: nothing to end
  if (blind()) { idleSince = 0; return; }
  if (!idleSince) { idleSince = Date.now(); return; }
  if (Date.now() - idleSince < GRACE) return;
  sawPlayback = false;                            // this ending is dealt with either way
  idleSince = 0;
  if (state?.mode === 'end') { fire('when the film ended'); return; }
  curtain();
}

// Nothing armed: bring the house lights up over a minute and a half. The HA script decides
// whether the room is still set for a movie, so this is safe to call whenever playback stops.
function curtain() {
  if (!config.curtainSeconds) return;
  ctx.script('curtain', { seconds: config.curtainSeconds })
    .then(() => console.log('[curtain] house lights up over', config.curtainSeconds, 's'))
    .catch((e) => console.warn('[curtain]', e.message));
}

// Wind the room down: stop whatever is still playing, then All off (projector, lights, music).
async function fire(why) {
  const armed = state;
  clearTimeout(timer);
  state = null;
  sawPlayback = false;
  publish({ fired: why });
  if (!armed || !ctx) return;
  try {
    if (armed.mode === 'timer') await ctx.run({ action: 'transport', cmd: 'stop' }).catch(() => {});
    await ctx.run({ action: 'scene', name: 'all_off' });
    console.log(`[sleep] room off ${why}`);
  } catch (e) { console.warn('[sleep] could not shut down:', e.message); }
}

function publish(extra = {}) { save(); ctx?.broadcast('sleep', { ...(get() || { mode: null }), ...extra }); }
