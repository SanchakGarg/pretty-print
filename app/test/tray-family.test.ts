import { describe, expect, it } from "vitest";

import { trayOf } from "../src/server/bambu/link";
import { matchTray, type MatchProfile } from "../src/server/profile-match";
import { family, knownFamily, sameFamily } from "../src/shared/tray-match";

describe("the kind of filament a spool holds", () => {
  it("finds the material as a word anywhere in the name", () => {
    for (const name of ["PLA", "SnapSeed PLA", "PLA SnapSeed", "eSUN PLA+", "PLA Silk", "PLA-CF", "Bambu PLA Basic", "snapseed_pla", "PLA Pro"]) expect(knownFamily(name), name).toBe("PLA");
    for (const name of ["PETG", "PETG-CF", "Generic PET-G HF", "PET G Translucent", "Overture PETG"]) expect(knownFamily(name), name).toBe("PETG");
    expect(knownFamily("PA6-CF")).toBe("PA");
    expect(knownFamily("Nylon")).toBe("PA");
    expect(knownFamily("TPU 95A")).toBe("TPU");
    expect(knownFamily("TPU95A")).toBe("TPU");
    expect(knownFamily("ABS-GF")).toBe("ABS");
    expect(knownFamily("PC")).toBe("PC");
  });
  it("never reads a material out of the middle of another word", () => {
    // "PLA" inside "PLAstic", "PA" inside "PANTONE", "PC" inside "PCTG", "ABS" inside "ABSOLUTE".
    for (const name of ["SnapSeed", "Plastic", "PANTONE Blue", "PCTG", "Absolute"]) expect(knownFamily(name), name).toBeNull();
    expect(knownFamily(null)).toBeNull();
  });
  it("gives the name in capitals when it names no material", () => {
    expect(family("SnapSeed")).toBe("SNAPSEED");
    expect(family("SnapSeed PLA")).toBe("PLA");
    expect(sameFamily("SnapSeed PLA", "PLA")).toBe(true);
    expect(sameFamily("SnapSeed PLA", "PETG")).toBe(false);
  });
});

describe("a Bambu tray", () => {
  it("takes the material from its name when its type is only a brand", () => {
    const tray = trayOf({ tray_type: "SnapSeed", tray_sub_brands: "SnapSeed PLA", tray_color: "FF0000FF", remain: 50 }, 0, 0, 0, 0);
    expect(tray.type).toBe("PLA");
    expect(tray.name).toBe("SnapSeed PLA");
  });
  it("keeps a type that already says the material", () => {
    expect(trayOf({ tray_type: "PLA-CF", tray_sub_brands: "Bambu PLA-CF" }, 0, 0, 0, 0).type).toBe("PLA-CF");
    expect(trayOf({ tray_type: "SnapSeed", tray_sub_brands: "SnapSeed" }, 0, 0, 0, 0).type).toBe("SnapSeed");
  });
});

describe("a tray's profile", () => {
  const pla: MatchProfile = { id: "a", name: "eSUN PLA Basic", filamentType: "PLA", filamentId: null, colours: [] };
  const petg: MatchProfile = { id: "b", name: "eSUN PETG Basic", filamentType: "PETG", filamentId: null, colours: [] };
  it("is one of its kind when no profile has its type word for word", () => {
    expect(matchTray({ type: "SnapSeed PLA", colour: null, infoIdx: null }, [petg, pla])?.profileId).toBe("a");
  });
});
