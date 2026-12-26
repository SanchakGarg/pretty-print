import { Switch } from "@client/ui/checkbox";
import { NumberField } from "@client/ui/fields";
import { Select, Swatch } from "@client/ui/select";
import type { PlateFilament } from "@shared/api";
import { FEATURE_FILAMENTS, SCARF_MODES, SEAM_AND_COLOUR_DEFAULTS, type FeatureFilament, type PrintSettings } from "@shared/print-settings";

import { isEmptyBox } from "./filaments";
import type { TowerBox } from "./prime-tower";

/*
 * The panel's seam and several-colour settings. A value the plate has not set shows the slicer's own (the
 * process preset's, or the slicers' default), and is only written once it is changed.
 */

type Set = (patch: Partial<PrintSettings>) => void;
const D = SEAM_AND_COLOUR_DEFAULTS;

/** Scarf seams: the seam ramps in over a short length instead of starting in one spot. */
export function SeamSettings({ s, setting }: { s: PrintSettings; setting: Set }) {
  const scarf = s.scarf ?? D.scarf;
  const conditional = s.scarfConditional ?? D.scarfConditional;
  return (
    <>
      <Select label="Scarf seam" value={scarf} onChange={(v) => setting({ scarf: v })} options={[...SCARF_MODES]} hint={SCARF_MODES.find((m) => m.value === scarf)?.hint} />
      {scarf !== "none" && (
        <>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            <NumberField compact label="Scarf length (mm)" value={Math.round(s.scarfLength ?? D.scarfLength)} min={0} max={100} onChange={(scarfLength) => setting({ scarfLength })} />
            <NumberField compact label="Scarf steps" value={s.scarfSteps ?? D.scarfSteps} min={1} max={100} onChange={(scarfSteps) => setting({ scarfSteps })} />
          </div>
          <Switch label="Conditional scarf joint" on={conditional} onChange={(scarfConditional) => setting({ scarfConditional })} />
          {conditional && (
            <NumberField
              compact
              label="Angle threshold (°)"
              hint="Sharper corners get a standard seam."
              value={s.scarfAngle ?? D.scarfAngle}
              min={0}
              max={180}
              onChange={(scarfAngle) => setting({ scarfAngle })}
            />
          )}
          <Switch label="Scarf inner walls" on={s.scarfInnerWalls ?? D.scarfInnerWalls} onChange={(scarfInnerWalls) => setting({ scarfInnerWalls })} />
        </>
      )}
    </>
  );
}

const BEAM_WIDTHS = ["0.4", "0.6", "0.8", "1.0", "1.2", "1.6", "2.0"];
const TOWER_BRIMS = [-1, 0, 2, 3, 5, 8, 10];
const EACH_OWN = "0";

/**
 * A plate of several colours: the prime tower (and where it stands), what each part of the print is printed
 * in, and beams that lock two filaments together where they meet.
 */
export function ColourSettings({ s, setting, slots, tower }: { s: PrintSettings; setting: Set; slots: readonly PlateFilament[]; tower: TowerBox | null }) {
  const on = s.primeTower ?? D.primeTower;
  const beams = s.interlocking ?? D.interlocking;
  const slotOptions = [
    { value: EACH_OWN, label: "Object default" },
    // Empty boxes have nothing to print with.
    ...slots.flatMap((f, i) => (isEmptyBox(f) ? [] : [{ value: String(i + 1), label: `${i + 1} · ${f.material} ${f.colourName}`, lead: <Swatch hex={f.colourHex} size={14} /> }])),
  ];
  const feature = (key: FeatureFilament) => {
    const n = s.featureFilaments?.[key] ?? 0;
    return n >= 1 && n <= slots.length ? String(n) : EACH_OWN;
  };
  const setFeature = (key: FeatureFilament, v: string) => setting({ featureFilaments: { ...s.featureFilaments, [key]: Number(v) } });
  return (
    <>
      <Switch label="Prime tower" on={on} onChange={(primeTower) => setting({ primeTower })} />
      {on ? (
        <>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            <NumberField compact label="Tower width (mm)" value={Math.round(s.primeTowerWidth ?? D.primeTowerWidth)} min={5} max={100} onChange={(primeTowerWidth) => setting({ primeTowerWidth })} />
            <Select
              label="Tower brim width"
              value={String(s.primeTowerBrim ?? D.primeTowerBrim)}
              onChange={(v) => setting({ primeTowerBrim: Number(v) })}
              options={TOWER_BRIMS.map((b) => ({ value: String(b), label: b < 0 ? "Auto" : b === 0 ? "None" : `${b} mm` }))}
            />
          </div>
          <p className="m-0 text-[0.8rem] leading-snug text-quiet">
            {tower ? (
              <>
                At <span className="tnum font-semibold text-text">X {tower.x} · Y {tower.y} mm</span>, approx. {tower.width} × {tower.depth} mm. Drag it on the bed to reposition.{" "}
                {tower.placed && (
                  <button type="button" className="cursor-pointer font-semibold text-link underline underline-offset-2" onClick={() => setting({ primeTowerX: undefined, primeTowerY: undefined })}>
                    Reset position
                  </button>
                )}
              </>
            ) : (
              "Drag it on the bed to reposition."
            )}
          </p>
        </>
      ) : (
        <p className="m-0 text-[0.8rem] leading-snug text-quiet">Without a prime tower, residual filament bleeds into the next colour at each change.</p>
      )}

      <div className="flex flex-col gap-3">
        <p className="m-0 text-[0.86rem] font-semibold">Feature filaments</p>
        <div className="grid grid-cols-2 gap-x-3 gap-y-3">
          {FEATURE_FILAMENTS.filter((f) => f.key !== "primeTower" || on).map((f) => (
            <Select key={f.key} size="s" label={f.label} value={feature(f.key)} onChange={(v) => setFeature(f.key, v)} options={slotOptions} />
          ))}
        </div>
        <p className="m-0 text-[0.8rem] leading-snug text-quiet">The brim uses each object's first-layer filament.</p>
      </div>

      <Switch label="Interlocking beams" on={beams} onChange={(interlocking) => setting({ interlocking })} />
      {beams ? (
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <Select
            label="Beam width"
            value={(s.interlockingWidth ?? D.interlockingWidth).toFixed(1)}
            onChange={(v) => setting({ interlockingWidth: Number(v) })}
            options={BEAM_WIDTHS.map((w) => ({ value: w, label: `${w} mm` }))}
          />
          <NumberField compact label="Interlocking depth" value={s.interlockingDepth ?? D.interlockingDepth} min={1} max={20} onChange={(interlockingDepth) => setting({ interlockingDepth })} />
          <NumberField compact label="Beam layer count" value={s.interlockingLayers ?? D.interlockingLayers} min={1} max={20} onChange={(interlockingLayers) => setting({ interlockingLayers })} />
        </div>
      ) : (
        <p className="m-0 text-[0.8rem] leading-snug text-quiet">Interleaves beams where two filaments meet, for a stronger bond between materials.</p>
      )}
    </>
  );
}
