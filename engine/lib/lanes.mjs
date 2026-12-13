/**
 * THE ONE READER of which tracks play which role for this client (docs/33, second client, 2026-12-11).
 *
 * Before this, eight engine files each carried their own copy of the candidate's track ids: all eight in priority order (/top20, the
 * employer universe, extended-box promotion), her three lead lanes (twice, under two names), the lanes /top20 shows with no score
 * floor, the lanes that qualify a remote employer, the precision report's order and the digest's emoji. A second client has other
 * tracks, so those lists now come from the default profile (lib/paths.mjs profilePath, youwork.json): `tracks[]` (id, priority,
 * emoji) and `lanes` (lead, top20_no_floor, remote_lane, precision_order). Every name in `lanes` must be a track id; anything
 * else throws at import, because a misspelt lane would silently empty a table.
 *
 * Code that implements ONE track's behaviour (the Portuguese language gate in lib/language-seat.mjs, the resume branches in kit.mjs)
 * is a capability, not a list, and stays where it is.
 */
import { readFileSync } from 'node:fs';
import { profilePath } from './paths.mjs';

export function lanesOf(profile, where = 'profile') {
  const tracks = [...(profile?.tracks ?? [])].sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  const ids = tracks.map(t => t.id);
  if (!ids.length) throw new Error(`${where} has no tracks`);
  const lanes = profile.lanes ?? {};
  const list = (k) => {
    const v = lanes[k];
    if (!Array.isArray(v)) throw new Error(`${where}: lanes.${k} must be a list of track ids`);
    const bad = v.filter(t => !ids.includes(t));
    if (bad.length) throw new Error(`${where}: lanes.${k} names ${bad.join(', ')}, which is not a track`);
    return Object.freeze([...v]);
  };
  return Object.freeze({
    tracks: Object.freeze(ids),
    lead: list('lead'),
    top20NoFloor: list('top20_no_floor'),
    remoteLane: list('remote_lane'),
    precisionOrder: list('precision_order'),
    // Optional: the lanes this client's strategy calls most winnable, counted by one KPI. Empty when the profile names none.
    highEv: lanes.high_ev === undefined ? Object.freeze([]) : list('high_ev'),
    emoji: Object.freeze(Object.fromEntries(tracks.filter(t => t.emoji).map(t => [t.id, t.emoji]))),
  });
}

/** The default profile's lanes, read once per process. */
export const LANES = lanesOf(JSON.parse(readFileSync(profilePath(), 'utf8')), profilePath());
