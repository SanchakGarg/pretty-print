/**
 * Matching what a printer says is in a tray to the printer's own filament
 * profiles, and the nearest of a profile's colours. Pure: no database.
 */
import { COLOUR_REACH, colourDistance, hexOfColourId, isProfileColourId, nearestColour } from "@shared/profile-colours";
import type { TrayMatch } from "@shared/profiles";
import { knownFamily } from "@shared/tray-match";

/** What a tray match needs to know of a profile. */
export type MatchProfile = {
  id: string;
  name: string;
  filamentType: string | null;
  /** The stock preset's filament_id, e.g. "GFA00". */
  filamentId: string | null;
  /** Palette ids ("red") or custom hex ids ("#1A2B3C"). */
  colours: Array<{ colourId: string }>;
};

export type MatchTray = { type: string | null; colour: string | null; infoIdx: string | null };

export type TrayPick = { profileId: string; colourId: string | null };

/** A colour id's hex: a palette colour's, or a custom colour's own. Null when unknown. */
export const colourHex = (id: string): string | null => hexOfColourId(id);
/** A palette id or a custom "#RRGGBB". */
export const isKnownColour = (id: string) => isProfileColourId(id);

export { COLOUR_REACH, colourDistance, nearestColour };

const same = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

/**
 * What a tray holds, as a profile: the admin's pick; else the profile whose
 * filament id is the tray's; else one of the tray's material. With several
 * candidates the one with a colour nearest the tray's wins (else the first).
 */
export function matchTray(tray: MatchTray, profiles: MatchProfile[], pick: TrayPick | null = null): TrayMatch | null {
  if (pick) {
    const profile = profiles.find((p) => p.id === pick.profileId);
    if (profile) return { profileId: profile.id, profileName: profile.name, colourId: pick.colourId, how: "picked" };
  }
  const byId = tray.infoIdx ? profiles.filter((p) => same(p.filamentId, tray.infoIdx)) : [];
  const how = byId.length ? "id" : "type";
  // Its type word for word first ("PLA-CF" to PLA-CF), else any profile of its kind ("SnapSeed PLA" to PLA).
  const exact = tray.type ? profiles.filter((p) => same(p.filamentType, tray.type)) : [];
  const kind = knownFamily(tray.type);
  const candidates = byId.length ? byId : exact.length ? exact : kind ? profiles.filter((p) => knownFamily(p.filamentType) === kind) : [];
  if (candidates.length === 0) return null;
  let chosen = candidates[0]!;
  let colour = nearestColour(tray.colour, chosen.colours.map((c) => c.colourId));
  for (const p of candidates.slice(1)) {
    const near = nearestColour(tray.colour, p.colours.map((c) => c.colourId));
    if (near && (!colour || near.distance < colour.distance)) {
      chosen = p;
      colour = near;
    }
  }
  return { profileId: chosen.id, profileName: chosen.name, colourId: colour?.colourId ?? null, how };
}

/** "AMS 1 · 2", "AMS HT 1", "Spool". */
export function trayLabel(tray: { index: number; unit: number; slot: number }): string {
  if (tray.unit < 0) return "Spool";
  if (tray.unit >= 128) return `AMS HT ${tray.unit - 127}`;
  return `AMS ${tray.unit + 1} · ${tray.slot + 1}`;
}
