// Everything the panel can make happen. The panel never calls arbitrary HA services: each
// action here maps to one allowlisted call, mostly the theater_* scripts in ha/theater.yaml,
// so the same behavior is available to Pico remotes, voice and automations too.

import { config } from './config.mjs';
import * as accents from './accents.mjs';
import * as plex from './plex.mjs';
import { extImage } from './images.mjs';
import * as games from './games.mjs';
import { httpError } from './admin.mjs';

const SCENES = ['pre_show', 'movie_time', 'intermission', 'lights_up', 'all_off'];
// When the room's speaker is not there, a sound goes to the wall panel instead (it plays it
// through its own speaker). index.mjs wires this to the live connection.
let toPanels = () => {};
let demoBusyUntil = 0; // the Sound sheet's Demo is queued or playing until then
// The film waiting for the pre-roll to end. All off, Stop, the projector going off or another film calls it off.
let prerollTimer = null, prerollRun = 0;
export const callOffPreroll = () => { clearTimeout(prerollTimer); prerollRun += 1; };
const sceneNow = (ha) => ha.states['input_select.theater_scene']?.state;
const lastAllOff = (ha) => ha.states['script.theater_all_off']?.attributes.last_triggered;
export const onPanelSound = (fn) => { toPanels = fn; };
const up = (ha, id) => Boolean(id) && !['unavailable', 'unknown', undefined].includes(ha.states[id]?.state);
// What the panel plays when no speaker can: its own sounds by path (so the same file plays from
// whichever address the panel was opened on), anything else by its full http(s) address, which
// the panel fetches itself (a sound under Home Assistant's www folder, say).
const panelPath = (url) => {
  try { const u = new URL(url); return u.pathname.startsWith('/assets/') ? u.pathname : /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
};

export const script = (ha, name, variables = {}) => ha.callService('script', 'turn_on', { variables }, { target: { entity_id: `script.theater_${name}` } });

export async function runAction(ha, body) {
  const e = config.entities;
  switch (body.action) {
    case 'scene': {
      if (!SCENES.includes(body.name)) throw new Error('Unknown scene');
      if (body.name === 'all_off') callOffPreroll();
      const run = await script(ha, body.name);
      // All off only sleeps the Apple TV, whose CEC standby no longer reaches a projector showing Plezy: drop the picture too.
      if (body.name === 'all_off') await runAction(ha, { action: 'projector', cmd: 'light_off' }).catch(() => {});
      // The bar follows the room: a film gets Smart mode and no Night mode, unless told otherwise.
      if (body.name === 'movie_time' && e.soundbar && config.soundbarMovieSmart) {
        soundbar(ha, { cmd: 'smart', on: true }).catch(() => {});
        soundbar(ha, { cmd: 'night', on: false }).catch(() => {});
      }
      // The break gets its jingle: the panel shows the snack bar, the room hears the march.
      if (body.name === 'intermission' && config.intermission.url && body.quiet !== true) {
        const speaker = config.soundsOnPanel ? '' : e.roomSpeaker;
        if (up(ha, speaker)) {
          script(ha, 'snipe', { speaker, url: config.intermission.url })
            .catch((err) => console.warn('[intermission] no march:', err.message));
        } else if (panelPath(config.intermission.url)) toPanels({ url: panelPath(config.intermission.url) });
      }
      return run;
    }

    case 'play': {
      // With a pre-roll configured, the swell starts on the theater speakers while the lights go
      // down and the film follows a few seconds later. Returns at once so the panel is not held
      // open for the length of the swell. A film gets it; the next episode of a sitcom does not,
      // unless the Play button says otherwise (body.preroll true or false decides).
      // Checked before anything happens in the room: a bad request must not dim the lights.
      // Both ids become path segments on the Plex server, so only plain numbers are accepted.
      if (!/^\d+$/.test(String(body.ratingKey))) throw httpError(400, 'Bad ratingKey');
      if (body.partId != null && !/^\d+$/.test(String(body.partId))) throw httpError(400, 'Bad partId');
      callOffPreroll();
      const run = prerollRun;
      if (!body.noPreroll && wantsPreroll(body)) {
        // The theater's speaker is the Apple TV over AirPlay, which is asleep whenever a film
        // plays on the projector. Then the lights still go down and the panel plays the swell.
        // From standby (picture off) the swell stays on the panel: casting to the bar wakes it, and its
        // HDMI-CEC wake lights the projector on the Apple TV's input before the film's app is open.
        const standby = ha.states[e.projectorPictureSwitch]?.state === 'off';
        const speaker = config.soundsOnPanel || standby ? '' : e.roomSpeaker;
        const url = prerollUrl();
        const onSpeaker = up(ha, speaker);
        const scene = sceneNow(ha), offBefore = lastAllOff(ha);
        await script(ha, 'preroll', { speaker, url: onSpeaker ? url : '' });
        if (!onSpeaker && panelPath(url)) toPanels({ url: panelPath(url) });
        if (run !== prerollRun) return {};   // called off while the lights were going down
        prerollTimer = setTimeout(() => {
          // All off from a remote or by voice runs in Home Assistant and never passes through here.
          // The scene alone does not tell: a film started in a dark room begins on Off.
          const offNow = lastAllOff(ha);
          if ((offNow && offNow !== offBefore) || (sceneNow(ha) === 'Off' && scene !== 'Off')) return console.log('[preroll] room turned off: film not started');
          runAction(ha, { ...body, noPreroll: true }).catch((err) => console.warn('[preroll] film did not start:', err.message));
        }, config.preroll.seconds * 1000);
        return { preroll: config.preroll.seconds };
      }
      // Store the chosen tracks on the Plex part first, then hand over to HA, which wakes the
      // projector, opens Plex on the Apple TV, starts playback and runs Movie time.
      if (body.partId && (body.audioStreamID != null || body.subtitleStreamID != null)) {
        await plex.setStreams(body.partId, body).catch((err) => console.warn('[plex] setStreams', err.message));
      }
      plex.staleMovies(); // watched / in-progress state is about to change
      if (config.playTarget === 'plezy') {
        // Plezy resumes by itself, so Start over clears the saved position first.
        if (!body.offset) await plex.clearProgress(body.ratingKey).catch((err) => console.warn('[plex] start over', err.message));
        const id = `plezy_${await plex.machineId()}_${Number(body.ratingKey)}`;
        const opened = await script(ha, 'play_projector', {
          projector: e.projector, apple_tv: e.appleTv, package: config.plezyPackage,
          uri: `plezy://play?content_id=${id}`,
        });
        // A Plezy left open and paused (a hand-pressed Off) takes the link without playing: press Play once the picture is up.
        // Only when nothing is playing by then: a Play key sent to a running Plezy just flashes its play icon over the picture.
        setTimeout(async () => {
          const live = await plex.sessions().catch(() => []);
          if (!live.some((x) => x.state === 'playing')) projectorKey(ha, { cmd: 'play' }).catch(() => {});
        }, 8000).unref?.();
        return opened;
      }
      if (config.playTarget === 'plex') {
        // The official Plex app on the projector: HA opens it, then sends its own watch link over ADB (the app
        // can't be driven as a Plex client). offset is in seconds; without one it starts from the beginning.
        const item = encodeURIComponent(`server://${await plex.machineId()}/com.plexapp.plugins.library/library/metadata/${Number(body.ratingKey)}`);
        const at = Math.round((body.offset || 0) / 1000);
        return script(ha, 'play_projector_plex', {
          projector: e.projector, apple_tv: e.appleTv, package: config.projectorPlexPackage,
          uri: `plex://watch/video?uri=${item}${at ? `&offset=${at}` : ''}`,
        });
      }
      return script(ha, 'play_plex', {
        rating_key: String(body.ratingKey),
        media_type: body.type === 'episode' ? 'episode' : 'movie',
        offset: Math.round((body.offset || 0) / 1000),
        apple_tv: e.appleTv,
        plex_player: e.plexPlayer,
      });
    }

    // Light effects and their speed / intensity helpers (the picker on the Lights card).
    case 'light_effect': {
      if (!e.lights.includes(body.entity_id)) throw new Error('Unknown light');
      const effect = String(body.effect || '').slice(0, 64);
      if (!effect) throw new Error('No effect');
      return ha.callService('light', 'turn_on', { effect }, { target: { entity_id: body.entity_id } });
    }

    case 'light_number': {
      const allowed = [e.accentSpeed, e.accentIntensity].filter(Boolean);
      if (!allowed.includes(body.entity_id)) throw new Error('Unknown helper');
      return ha.callService('input_number', 'set_value', { value: clamp(Number(body.value), 0, 255) }, { target: { entity_id: body.entity_id } });
    }

    case 'soundbar': return soundbar(ha, body);

    // The Sound sheet's pre-roll demo: the THX clip on the projector, else the swell a film is led in
    // with, on the theater speaker when it is up and on the panel itself otherwise.
    case 'preroll_demo': {
      // The THX clip in Plex plays on the projector like a film, the bar giving the sound over ARC; with
      // no such title the swell below stands in. A Plex hiccup must not break the Demo button.
      // A second press while it is queued or playing would restart the clip: ignore it until it is done.
      if (Date.now() < demoBusyUntil) return { ok: true, busy: true };
      demoBusyUntil = Date.now() + 120e3; // claimed before the lookup, so two presses at once cannot both get through
      const clip = config.thxPlexTitle && await plex.findClip(config.thxPlexTitle).catch(() => null);
      if (clip) {
        demoBusyUntil = Date.now() + (clip.duration || 70e3) + 25e3; // the clip, plus the projector waking and Plezy opening
        return runAction(ha, { action: 'play', ratingKey: clip.id, noPreroll: true }).catch((e) => { demoBusyUntil = 0; throw e; });
      }
      const url = prerollUrl();
      if (!url) { demoBusyUntil = 0; throw new Error('No pre-roll sound on the settings page'); }
      demoBusyUntil = Date.now() + config.preroll.seconds * 1000;
      // From standby the swell stays on the panel: casting to the bar wakes it and its CEC wake lights the projector.
      const speaker = config.soundsOnPanel || ha.states[e.projectorPictureSwitch]?.state === 'off' ? '' : e.roomSpeaker;
      if (up(ha, speaker)) { await script(ha, 'snipe', { speaker, url }); return { ok: true }; }
      if (panelPath(url)) { toPanels({ url: panelPath(url) }); return { panel: true }; }
      demoBusyUntil = 0;
      throw new Error('The theater speaker is not up');
    }

    case 'transport': {
      if (body.cmd === 'stop') callOffPreroll();
      // Volume and mute go to the soundbar once there is one: it is the thing making the sound.
      if (e.soundbar && ['vol_up', 'vol_down', 'mute'].includes(body.cmd)) return soundbar(ha, { cmd: body.cmd, on: body.muted });
      // Films in Plezy play on the projector's own Android, where the Apple TV cannot pause
      // them: whichever player actually has something going gets the button.
      if (transportTarget(ha) === 'projector') return projectorKey(ha, body);
      const target = { entity_id: e.appleTv };
      const map = { play_pause: 'media_play_pause', play: 'media_play', pause: 'media_pause', stop: 'media_stop', vol_up: 'volume_up', vol_down: 'volume_down' };
      if (map[body.cmd]) return ha.callService('media_player', map[body.cmd], {}, { target });
      if (body.cmd === 'mute') return ha.callService('media_player', 'volume_mute', { is_volume_muted: Boolean(body.muted) }, { target });
      if (body.cmd === 'seek_rel') {
        return seekBy(ha, e.appleTv, body.seconds);
      }
      throw new Error('Unknown transport command');
    }

    case 'light': {
      if (!e.lights.includes(body.entity_id)) throw new Error('Unknown light');
      const target = { entity_id: body.entity_id };
      if (body.on === false) return ha.callService('light', 'turn_off', {}, { target });
      const data = {};
      if (body.brightness_pct != null) data.brightness_pct = clamp(body.brightness_pct, 1, 100);
      if (body.rgb_color != null) {
        if (!Array.isArray(body.rgb_color) || body.rgb_color.length !== 3) throw httpError(400, 'rgb_color must be three numbers');
        data.rgb_color = body.rgb_color.map((n) => clamp(n, 0, 255));
      }
      if (body.color_temp_kelvin != null) data.color_temp_kelvin = clamp(body.color_temp_kelvin, 2000, 6500);
      return ha.callService('light', 'turn_on', data, { target });
    }

    case 'aisle_glow': return script(ha, 'aisle_glow');

    case 'projector': {
      const allowed = { power_on: [], power_off: [], light_on: [], light_off: [], source: ['source'], picture: ['mode'] };
      if (!(body.cmd in allowed)) throw new Error('Unknown projector command');
      if (['power_off', 'light_off'].includes(body.cmd)) callOffPreroll();
      const vars = { projector: e.projector, apple_tv: e.appleTv };
      for (const k of allowed[body.cmd]) vars[k] = String(body[k] || '');
      if (body.cmd === 'source' && vars.source === 'Apple TV') games.setActive('appletv');
      return script(ha, `projector_${body.cmd}`, vars);
    }

    case 'picture_next': {
      // Next picture mode; HA's automation applies it to the projector over ADB.
      if (!e.pictureMode) throw new Error('No picture mode entity set');
      return ha.callService('input_select', 'select_next', { cycle: true }, { target: { entity_id: e.pictureMode } });
    }

    case 'picture_set': {
      if (!e.pictureMode) throw new Error('No picture mode entity set');
      return ha.callService('input_select', 'select_option', { option: String(body.option) }, { target: { entity_id: e.pictureMode } });
    }

    case 'projector_app': {
      // Only apps listed in PROJECTOR_APPS; HA wakes the projector first if it is off.
      const app = config.projectorApps.find((a) => a.package === body.package);
      if (!app) throw new Error('Unknown projector app');
      if (app.admin && !games.adminHere(ha)) throw Object.assign(new Error('Only when the admin is in the room'), { status: 403 });
      // "appletv:<bundle id>" opens a tvOS app on the Apple TV instead (Plex = Strimr there).
      if (app.package.startsWith('appletv:')) {
        games.setActive('appletv');
        return ha.callService('media_player', 'play_media', { media_content_type: 'app', media_content_id: app.package.slice(8) }, { target: { entity_id: e.appleTv } });
      }
      games.setActive(null);
      return script(ha, 'projector_app', { projector: e.projector, apple_tv: e.appleTv, package: app.package });
    }

    case 'music': {
      const player = e.musicPlayers.includes(body.entity_id) ? body.entity_id : e.musicPlayer;
      const target = { entity_id: player };
      const simple = { play_pause: 'media_play_pause', next: 'media_next_track', previous: 'media_previous_track' };
      if (simple[body.cmd]) return ha.callService('media_player', simple[body.cmd], {}, { target });
      if (body.cmd === 'volume') return ha.callService('media_player', 'volume_set', { volume_level: clamp(body.level, 0, 1) }, { target });
      if (body.cmd === 'seek_rel') {
        return seekBy(ha, player, body.seconds);
      }
      if (body.cmd === 'shuffle') return ha.callService('media_player', 'shuffle_set', { shuffle: Boolean(body.on) }, { target });
      if (body.cmd === 'repeat') return ha.callService('media_player', 'repeat_set', { repeat: ['off', 'all', 'one'].includes(body.mode) ? body.mode : 'off' }, { target });
      if (body.cmd === 'play_media') {
        return ha.callService('music_assistant', 'play_media', {
          media_id: String(body.uri), media_type: body.media_type, enqueue: body.enqueue || 'replace',
        }, { target });
      }
      if (body.cmd === 'transfer') {
        const to = e.musicPlayers.includes(body.to) ? body.to : null;
        if (!to) throw new Error('Unknown player');
        return ha.callService('music_assistant', 'transfer_queue', { source_player: player, auto_play: true }, { target: { entity_id: to } });
      }
      throw new Error('Unknown music command');
    }

    case 'game_source': return games.selectSource(ha, String(body.id));
    case 'game_pc_power': return games.pcPower(ha, body.op || (body.on !== false ? 'start' : 'stop'));
    case 'game_launch': return games.launchSteamGame(ha, body.appid);
    case 'game_pc_desktop': return games.pcDesktop(ha);

    default: throw httpError(400, 'Unknown action');
  }
}

// Which player the Showtime buttons should drive: the Apple TV while it is actually playing or
// paused on something, otherwise the projector (Plezy or the Plex app on its own Android).
const ACTIVE = ['playing', 'paused', 'buffering'];
export function transportTarget(ha) {
  const e = config.entities;
  const atv = ha.states[e.appleTv]?.state;
  if (ACTIVE.includes(atv)) return 'appletv';
  // Third-party Plex clients (Strimr) play without the Apple TV reporting it: awake is enough.
  if (config.playTarget === 'appletv' && atv && !['off', 'unavailable', 'unknown'].includes(atv)) return 'appletv';
  const proj = ha.states[e.projector]?.state;
  if (e.projector && proj && !['unavailable', 'unknown', 'off'].includes(proj)) return 'projector';
  return 'appletv';
}

// The projector's buttons, as Android key presses over ADB. Play and pause are the separate
// keys rather than the toggle wherever the panel knows which it wants, so a missed state can't
// flip the film the wrong way. Skips are the media fast-forward / rewind keys; how far they jump
// is up to the app playing.
const KEYS = {
  play_pause: 85, play: 126, pause: 127, stop: 86,
  vol_up: 24, vol_down: 25, mute: 164,
};
function projectorKey(ha, body) {
  let code = KEYS[body.cmd];
  if (body.cmd === 'seek_rel') code = Number(body.seconds) < 0 ? 89 : 90;
  if (!code) throw new Error('Unknown transport command');
  return ha.callService('androidtv', 'adb_command', { command: `input keyevent ${code}` }, { target: { entity_id: config.entities.projector } });
}

// A relative skip on a media player: from where it really is now (paused players stay put), kept
// inside the item.
function seekBy(ha, player, seconds) {
  const st = ha.states[player];
  const a = st?.attributes || {};
  const pos = livePosition(a, st?.state);
  if (pos == null) throw new Error('Position unknown');
  const to = Math.max(0, Math.min((a.media_duration || Infinity) - 1, pos + num(seconds || 0, 'seconds')));
  return ha.callService('media_player', 'media_seek', { seek_position: to }, { target: { entity_id: player } });
}

// HA reports media_position as of media_position_updated_at; add the time since then when playing.
export function livePosition(a, state) {
  if (a.media_position == null) return null;
  let pos = a.media_position;
  if ((state ?? 'playing') === 'playing' && a.media_position_updated_at) {
    pos += (Date.now() - Date.parse(a.media_position_updated_at)) / 1000;
  }
  return pos;
}

// Numbers from the panel: anything that is not a finite number is the caller's mistake (400),
// never a NaN passed on to Home Assistant.
const num = (n, what = 'value') => {
  const v = typeof n === 'string' && n.trim() === '' ? NaN : Number(n);
  if (!Number.isFinite(v)) throw httpError(400, `${what} must be a number`);
  return v;
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, num(n)));

// The soundbar, through the JBL integration's entities: volume as a number, the modes as
// switches, the EQ as a select and seven numbers, the rest as buttons the bar's remote has.
async function soundbar(ha, body) {
  const sb = config.entities.soundbar;
  if (!sb) throw new Error('No soundbar on the settings page');
  const number = (id, value) => ha.callService('number', 'set_value', { value }, { target: { entity_id: id } });
  const press = (id) => ha.callService('button', 'press', {}, { target: { entity_id: id } });
  const flip = (id, on) => ha.callService('switch', on ? 'turn_on' : 'turn_off', {}, { target: { entity_id: id } });
  const level = () => Number(ha.states[sb.volume]?.state);
  switch (body.cmd) {
    case 'volume': return number(sb.volume, clamp(body.value, 0, 100));
    case 'vol_up': return Number.isFinite(level()) ? number(sb.volume, clamp(level() + config.soundbarStep, 0, 100)) : script(ha, 'bar_volume_up');
    case 'vol_down': return Number.isFinite(level()) ? number(sb.volume, clamp(level() - config.soundbarStep, 0, 100)) : script(ha, 'bar_volume_down');
    // The integration has no mute button any more; the script toggles it on the bar's own player.
    case 'mute': return script(ha, 'bar_mute');
    case 'night': return flip(sb.night, Boolean(body.on));
    case 'purevoice': return flip(sb.pureVoice, Boolean(body.on));
    case 'smart': return flip(sb.smart, Boolean(body.on));
    // Late night: quieter dynamics and clearer speech together, and back again.
    case 'late_night': return Promise.all([flip(sb.night, Boolean(body.on)), flip(sb.pureVoice, Boolean(body.on))]);
    case 'power': return flip(sb.power, Boolean(body.on));
    case 'preset': return ha.callService('select', 'select_option', { option: String(body.option || '').slice(0, 64) }, { target: { entity_id: sb.preset } });
    case 'band': {
      const i = Number(body.index);
      if (!Number.isInteger(i) || i < 0 || i >= sb.bands.length) throw new Error('Unknown band');
      return number(sb.bands[i], clamp(body.value, -9, 9));
    }
    case 'custom': {
      const i = Number(body.index);
      if (!Number.isInteger(i) || i < 0 || i >= sb.custom.length) throw new Error('Unknown band');
      return number(sb.custom[i], clamp(body.value, -9, 9));
    }
    case 'bass': return press(sb.buttons.bass);
    case 'rear': return press(sb.buttons.rear);
    case 'atmos': return press(sb.buttons.atmos);
    case 'moment': return press(sb.buttons.moment);
    case 'calibrate': return press(sb.buttons.calibration);
    default: throw new Error('Unknown soundbar command');
  }
}

// Which swell: the creature feature sting while the Halloween accent is up, the usual one
// otherwise. (The accent follows the calendar unless it is pinned on the settings page.)
export function prerollUrl() {
  const accent = accents.resolve(config.ui.accent, accents.parseBirthdays(config.ui.birthdays));
  return accent.id === 'halloween' && config.preroll.spookyUrl ? config.preroll.spookyUrl : config.preroll.url;
}

// Whether this Play should be led in by the swell: the panel's own choice when it made one,
// otherwise the rule (configured at all, and a film rather than an episode).
export function wantsPreroll(body = {}) {
  if (!config.preroll.url || !config.preroll.enabled) return false;
  if (body.preroll === true || body.preroll === false) return body.preroll;
  if (Number(body.offset) > 0) return false; // resuming mid-film: no fanfare unless the caller asks for one
  return !(config.preroll.moviesOnly && body.type === 'episode');
}

// ---------- Music Assistant data, read through HA's music_assistant actions ----------

let maEntry = null;
async function maEntryId(ha) {
  if (maEntry) return maEntry;
  const entries = await ha.request({ type: 'config_entries/get', domain: 'music_assistant' });
  maEntry = entries.find((x) => x.state === 'loaded')?.entry_id || entries[0]?.entry_id;
  if (!maEntry) throw new Error('Music Assistant integration not found in HA');
  return maEntry;
}

// Where an item comes from, from its URI: "apple_music://track/1" (an instance suffix,
// "plex--acuAeiV2://", dropped), or "library" for the merged library.
function providerOf(uri) {
  return String(uri || '').split('://')[0].split('--')[0] || 'library';
}

const PROVIDER_NAMES = {
  library: 'Library', apple_music: 'Apple Music', soundcloud: 'SoundCloud', spotify: 'Spotify', tidal: 'Tidal',
  qobuz: 'Qobuz', deezer: 'Deezer', ytmusic: 'YouTube Music', plex: 'Plex', jellyfin: 'Jellyfin', subsonic: 'Subsonic',
  tunein: 'TuneIn', radiobrowser: 'Radio Browser', filesystem_local: 'Files', filesystem_smb: 'Files', audible: 'Audible',
};
const providerName = (id) => PROVIDER_NAMES[id] || id.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// The providers search results have come from. HA's actions do not list Music Assistant's
// providers, so a first search for something common finds them.
const knownProviders = new Set();
function providerList() {
  return [...knownProviders].sort((a, b) => (a === 'library' ? -1 : b === 'library' ? 1 : providerName(a).localeCompare(providerName(b))))
    .map((id) => ({ id, name: providerName(id) }));
}

export async function musicProviders(ha) {
  if (knownProviders.size < 2) await musicSearch(ha, 'love').catch(() => null);
  return providerList();
}

function mapMusic(i) {
  return {
    uri: i.uri,
    provider: providerOf(i.uri),
    type: i.media_type,
    name: i.name,
    artist: (i.artists || []).map((a) => a.name).join(', ') || i.owner || undefined,
    album: i.album?.name,
    year: i.year,
    duration: i.duration,
    // MA's image proxy serves originals at size=0; ask for 512 (it accepts 80, 160, 256, 512, 1024).
    image: extImage(typeof i.image === 'string' ? i.image.replace(/([?&]size=)0\b/, '$1512') : i.image?.path),
  };
}

export async function musicLibrary(ha, { type = 'album', order = 'timestamp_added_desc', limit = 24, favorite } = {}) {
  const res = await ha.callService('music_assistant', 'get_library', {
    config_entry_id: await maEntryId(ha), media_type: type, order_by: order, limit: Number(limit),
    ...(favorite ? { favorite: true } : {}),
  }, { returnResponse: true });
  return (res?.items || []).map(mapMusic);
}

// Music Assistant shares the limit out over every provider (12 gives two or three each), so a
// search narrowed to one provider asks for more and keeps only that provider's results.
export async function musicSearch(ha, query, provider = '') {
  const res = await ha.callService('music_assistant', 'search', {
    config_entry_id: await maEntryId(ha), name: String(query), limit: provider ? 50 : 12,
  }, { returnResponse: true });
  const out = {};
  for (const k of ['artists', 'albums', 'tracks', 'playlists', 'radio']) {
    const items = (res?.[k] || []).map(mapMusic);
    for (const m of items) knownProviders.add(m.provider);
    out[k] = items.filter((m) => !provider || m.provider === provider).map((m) => ({ ...m, providerName: providerName(m.provider) }));
  }
  return out;
}

export async function musicQueue(ha, entityId) {
  const player = config.entities.musicPlayers.includes(entityId) ? entityId : config.entities.musicPlayer;
  const state = ha.states[player]?.state;
  if (!state || state === 'unavailable') return { player, unavailable: true };
  const res = await ha.callService('music_assistant', 'get_queue', {}, { target: { entity_id: player }, returnResponse: true }).catch(() => null);
  const q = res?.[player];
  if (!q) return null;
  const item = (x) => x && ({
    id: x.queue_item_id, name: x.name, duration: x.duration,
    ...(x.media_item ? mapMusic(x.media_item) : {}),
  });
  return {
    player, name: q.display_name || q.name, shuffle: q.shuffle_enabled, repeat: q.repeat_mode,
    elapsed: q.elapsed_time, current: item(q.current_item), next: item(q.next_item),
    // get_queue returns the current and next item only; items is the queue length.
    count: typeof q.items === 'number' ? q.items : (q.items || []).length,
  };
}
