import { Link } from "react-router";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { useHomes } from "@client/lib/home";
import { Switch } from "@client/ui/checkbox";
import { NumberField, TextArea } from "@client/ui/fields";
import { FilamentSlots, Reasons, Slot, SlotHeading } from "@client/ui/filament-slots";
import { Button } from "@client/ui/button";
import { Dialog } from "@client/ui/overlay";
import { Spool3D } from "@client/ui/spool";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Select, Swatch, type Option } from "@client/ui/select";
import { useToast } from "@client/ui/toast";
import type { PlateFilament, PrintOptions, PrinterView } from "@shared/api";
import { colourOf, filamentById, isFilamentId, type Colour } from "@shared/filaments";
import { colourDistance, family } from "@shared/tray-match";
import { colourLabel, hexOfColourId } from "@shared/profile-colours";
import { hasNozzleChoice, mm, nozzleBlock, nozzleChoices, nozzleNoun, sameNozzleSize } from "@shared/nozzles";
import { BED_TYPES, BRIM_MODES, INFILL_PATTERNS, IRONING_MODES, SEAM_AND_COLOUR_DEFAULTS, SUPPORT_STYLES, type PrintSettings } from "@shared/print-settings";

import { NozzleHeads, headsOf } from "../plate/nozzle-heads";
import { ColourSettings, SeamSettings } from "./colour-settings";
import { NEAR, isEmptyBox, materialOfSpool, paletteName, type Spool } from "./filaments";
import type { TowerBox } from "./prime-tower";
import { pickable } from "./pickable";
import { isCustom, mustPickFilament, nozzleSizesOf, nozzleWarning, onPrinter, parseProcess, presetSettings, profileLabel, profilesOf, qualityOf, settle, settleNozzle, withProfile, type Choices, type Printer } from "./choices";

/** The Quality select's value while the settings differ from the profile's. Never stored. */
const CUSTOM = "custom";

/*
 * Supports are one setting in the slicer (`support`), shown as two: where they go, and what kind they are.
 */
type SupportWhere = "off" | "everywhere" | "painted";
type SupportKind = "normal" | "tree";
const SUPPORT_WHERE: Array<{ value: SupportWhere; label: string; hint: string }> = [
  { value: "off", label: "Off", hint: "For prints that hold themselves up" },
  { value: "everywhere", label: "On everywhere", hint: "Under every overhang" },
  { value: "painted", label: "Only where painted", hint: "Where you paint them on an object" },
];
const SUPPORT_KINDS: Array<{ value: SupportKind; label: string; hint: string }> = [
  { value: "tree", label: "Tree", hint: "Branches: easy to snap off, less plastic" },
  { value: "normal", label: "Normal", hint: "Straight blocks: sturdier" },
];
const whereOf = (m: PrintSettings["support"]): SupportWhere => (m === "off" ? "off" : m === "painted" || m === "painted-tree" ? "painted" : "everywhere");
const kindOf = (m: PrintSettings["support"]): SupportKind | null => (m === "off" ? null : m === "tree" || m === "painted-tree" ? "tree" : "normal");
const supportOf = (where: SupportWhere, kind: SupportKind): PrintSettings["support"] =>
  where === "off" ? "off" : where === "painted" ? (kind === "tree" ? "painted-tree" : "painted") : kind === "tree" ? "tree" : "auto";
/** The support styles that go with a kind of support ("Default" goes with both). */
const stylesFor = (kind: SupportKind) => SUPPORT_STYLES.filter((st) => st.tree === null || st.tree === (kind === "tree"));

/** The slicers' own values where neither the plate nor its process profile says. */
const FALLBACK = { supportStyle: "default", supportTopGap: 0.2, supportInterfaceLayers: 2, supportObjectGap: 0.35, ironing: "off" } as const;

/** The plate's filament boxes, as the panel shows and changes them. The builder owns the list. */
export type Boxes = {
  /** Box 1 first: the colours the plate is painted with. */
  list: readonly PlateFilament[];
  /** Where a box prints from, in words ("AMS 1 · 3", "T2"), or "" when it is tied to no spool. */
  placeOf: (slot: number) => string;
  /** Why a box can't take this material (two kinds on one nozzle), or null when it can. */
  refuse: (slot: number, material: string) => string | null;
  /** Another material's profile may be picked (not once the plate is with its printer). */
  canSwitch: boolean;
  onProfile: (slot: number, profile: string) => void;
  onColour: (slot: number, colour: Colour) => void;
  /** Every place on the printer, for a box's popover (empty while it is offline). */
  spools: (slot: number) => BoxSpool[];
  /** How many places that is. */
  places: number;
  /** A loaded spool picked for a box: it prints from it. */
  onSpool: (slot: number, key: string) => void;
  /** The printer says what is loaded, when online. */
  reports: boolean;
  /** Adds an empty box; missing when no more fit (10, or a printer that holds one filament). */
  onAdd?: () => void;
  /** Taking a box away; missing where boxes can't be removed. */
  remove?: {
    /** Why box `slot` can't go (it is the only one), or null when it can. */
    why: (slot: number) => string | null;
    /** What prints in it ("2 objects", "the supports"): empty when nothing does, and it goes at once. */
    uses: (slot: number) => string[];
    /** The box that prints it instead, by default: the nearest of its material. */
    into: (slot: number) => number;
    /** Why box `into` can't print it instead (two kinds on one nozzle), or null when it can. */
    refuse: (slot: number, into: number) => string | null;
    onRemove: (slot: number, into: number) => void;
  };
};

/** One place on the printer, as a box's popover lists it. */
export type BoxSpool = {
  spool: Spool;
  /** The box prints from it. */
  on: boolean;
  /** Other boxes printing from it (slots from 1). */
  also: number[];
  /** Why the box can't print from it, or null when it can. */
  why: string | null;
};

type Props = {
  options: PrintOptions;
  /** Box 1's material (else the tab's): it decides the plate's own filament profile. */
  material: string;
  colourHex: string;
  /** The tab's colour, by name ("Red"): the plate prints in it, so a profile's settings for it are used. */
  colourName: string;
  /** The chosen printer as it is now (nozzles, what is loaded), once known: the nozzle is picked from it, out of sight. */
  printerView: PrinterView | undefined;
  /** Every printer as it is now, for each one's status in the list. */
  printerViews?: PrinterView[];
  /** Fill an empty nozzle choice with the best one. */
  pickNozzle: boolean;
  /** The nozzles that reach every object on the plate (an H2C's left-only strip); null when any can. */
  reach?: number[] | null;
  choices: Choices;
  onChoose: (next: Choices) => void;
  /** The filament boxes, under the printer. */
  boxes: Boxes;
  /** The plate's colour slots, slot 1 first, when it prints in more than one: its several-colour settings show. */
  colourSlots?: readonly PlateFilament[];
  /** Where the prime tower stands (several colours, tower on). */
  tower?: TowerBox | null;
};

/** The marker colour of each section's title: a dot and the word, so colour is never the only cue. */
const SECTION_TONE = {
  printer: { dot: "bg-link", text: "text-link" },
  quality: { dot: "bg-plan", text: "text-plan-deep" },
  strength: { dot: "bg-run", text: "text-run-deep" },
  supports: { dot: "bg-back", text: "text-back-deep" },
  adhesion: { dot: "bg-done", text: "text-done-deep" },
  note: { dot: "bg-wait", text: "text-wait-deep" },
  seams: { dot: "bg-part", text: "text-part-deep" },
  colours: { dot: "bg-flame", text: "text-flame-deep" },
} as const;

function Section({ tone, title, children }: { tone: keyof typeof SECTION_TONE; title: string; children: ReactNode }) {
  const t = SECTION_TONE[tone];
  return (
    <section className="flex flex-col gap-3 border-t border-rule pt-3 first:border-t-0 first:pt-0" aria-label={title}>
      <h3 className={`m-0 flex items-center gap-2 text-[0.78rem] font-bold uppercase tracking-[0.08em] ${t.text}`}>
        <span aria-hidden className={`size-2.5 flex-none rounded-full border-[1.5px] border-ink ${t.dot}`} />
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Which fine-tune rows are open, kept between visits. */
const OPEN_KEY = "pp.plate-panel.open";
function useOpenRows() {
  const [open, setOpen] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const toggle = (id: string) =>
    setOpen((now) => {
      const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* private mode: it just forgets */
      }
      return next;
    });
  return { isOpen: (id: string) => open.includes(id), toggle };
}

/**
 * One fine-tune row: an icon, its name, and what it is set to now in a line, so the settings can be read
 * without opening it. A click opens it. "Edited" says it no longer matches the quality profile.
 */
function Fold({ tone, icon, title, summary, edited, open, onToggle, children }: { tone: keyof typeof SECTION_TONE; icon: IconName; title: string; summary: string; edited?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  const id = useId();
  const t = SECTION_TONE[tone];
  return (
    <div className={`transition-colors ${open ? "bg-card" : ""}`}>
      <h4 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left outline-none transition-colors hover:bg-text/[0.04] focus-visible:bg-link-wash"
        >
          <span aria-hidden className={`grid size-8 flex-none place-items-center rounded-[9px_4px_8px_5px/5px_8px_4px_9px] border-[1.5px] border-ink bg-card ${t.text}`}>
            <PixelIcon name={icon} size={16} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2">
              <span className="text-[0.92rem] font-bold leading-tight text-text">{title}</span>
              {edited && <span className="rounded-full bg-flame-wash px-1.5 py-px text-[0.68rem] font-bold uppercase tracking-[0.05em] text-flame-deep">Edited</span>}
            </span>
            <span className="truncate text-[0.8rem] leading-snug text-quiet">{summary}</span>
          </span>
          <PixelIcon name="down" size={14} className={`text-quiet transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
        </button>
      </h4>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={id}
            role="region"
            aria-label={title}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="flex flex-col gap-3 px-3 pb-4 pt-1">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const labelOf = (list: ReadonlyArray<{ value: string; label: string }>, value: string | undefined) => list.find((o) => o.value === value)?.label ?? value ?? "";

/** How one plate prints: the printer and the basics in view, the fine-tuning in rows that say what they are set to. */
export function Panel({ options, material, colourHex, colourName, printerView, printerViews, pickNozzle, reach = null, choices: asGiven, onChoose, boxes, colourSlots, tower = null }: Props) {
  const toast = useToast();
  const printer = options.find((p) => p.code === asGiven.printerCode) ?? options[0]!;
  // A value no select offers (another printer's profile, an old plate's) shows as the nearest one it does, never blank.
  const colourId = colourOf(material, colourName)?.id ?? null;
  const choices = settleNozzle(settle(asGiven, printer, material, colourId), printerView, material, colourHex, pickNozzle, reach, printer);
  const view = printerView?.code === printer.code ? printerView : undefined;
  const heads = view && hasNozzleChoice(view, view.live) ? nozzleChoices(view, view.live) : [];
  useEffect(() => {
    if (choices === asGiven) return;
    // A part went where only another nozzle reaches: say why the nozzle changed.
    const was = asGiven.extruder;
    if (was !== null && choices.extruder !== null && choices.extruder !== was && reach && !reach.includes(was)) {
      const name = (i: number) => heads.find((h) => h.index === i)?.label.toLowerCase() ?? `nozzle ${i + 1}`;
      toast.note(`Part of the plate is where only the ${name(choices.extruder)} reaches, so it prints with the ${name(choices.extruder)} now.`);
    }
    onChoose(choices);
  }, [choices, asGiven, onChoose]);

  const set = (patch: Partial<Choices>) => onChoose({ ...choices, ...patch });
  const setting = (patch: Partial<PrintSettings>) => set({ settings: { ...choices.settings, ...patch } });
  const s = choices.settings;
  const sizes = nozzleSizesOf(printer, view);
  const size = choices.nozzle ?? printer.nozzle;
  const heldBy = (z: string) =>
    heads
      .filter((h) => h.diameter != null && sameNozzleSize(h.diameter, z))
      .map((h) => h.label.replace(/ nozzle$/, ""))
      .join(", ");
  const nozzleProblem = nozzleWarning(printer, choices);
  const custom = isCustom(choices, printer);
  const base = qualityOf(choices.processPreset);
  const pickProfile = (processPreset: string) => {
    if (processPreset === CUSTOM) return;
    onChoose(withProfile(choices, printer, processPreset));
    if (custom) toast.note(`Settings reset to ${qualityOf(processPreset).label}.`);
  };

  const rows = useOpenRows();
  // A fine-tune row is edited when it no longer matches the quality profile (the slicer's defaults stand in for unset values).
  const baseline = presetSettings(printer, choices.processPreset);
  const valueOf = (from: PrintSettings, k: keyof PrintSettings) => JSON.stringify(from[k] ?? (SEAM_AND_COLOUR_DEFAULTS as Partial<PrintSettings>)[k] ?? null);
  const edited = (...keys: Array<keyof PrintSettings>) => printer.processes.length > 0 && keys.some((k) => valueOf(s, k) !== valueOf(baseline, k));
  const scarf = s.scarf ?? SEAM_AND_COLOUR_DEFAULTS.scarf;
  // A value the plate leaves out is the profile's own; with neither, the slicer's.
  const own = <K extends keyof typeof FALLBACK>(k: K) => (s[k] ?? baseline[k] ?? FALLBACK[k]) as NonNullable<PrintSettings[K]>;
  const profileHeight = baseline.layerHeight ?? Number(parseProcess(choices.processPreset)?.height ?? 0.2);
  const layerHeight = s.layerHeight ?? profileHeight;
  // Off remembers nothing in the slicer, so the kind picked last stays here while supports are off.
  const [kindWhileOff, setKindWhileOff] = useState<SupportKind>("tree");
  const where = whereOf(s.support);
  const kind = kindOf(s.support) ?? kindWhileOff;
  const styles = stylesFor(kind);
  const style = styles.find((st) => st.value === own("supportStyle")) ?? styles[0]!;
  const setSupport = (nextWhere: SupportWhere, nextKind: SupportKind) => {
    if (nextWhere === "off") setKindWhileOff(kind);
    // A style of the other kind would not fit: back to the slicer's pick.
    const fits = stylesFor(nextKind).some((st) => st.value === own("supportStyle"));
    setting({ support: supportOf(nextWhere, nextKind), ...(fits ? {} : { supportStyle: "default" as const }) });
  };
  const ironing = own("ironing");

  return (
    <div className="flex flex-col gap-4">
      <Section tone="printer" title="Printer & filament">
        <Select
          label="Printer"
          value={printer.code}
          onChange={(code) => onChoose(onPrinter(choices, printer, options.find((p) => p.code === code)!, material, colourId))}
          options={options.map((p) => {
            const pick = pickable(p, printerViews?.find((v) => v.code === p.code));
            return { value: p.code, label: p.name, disabled: !pick.ok && p.code !== printer.code, hint: `${pick.words} · Bed ${p.bed.width} × ${p.bed.depth} mm, ${p.bed.height} mm tall` };
          })}
        />
        {sizes.length > 0 && (
          <Select
            label="Nozzle size"
            value={choices.nozzle ?? printer.nozzle}
            onChange={(size) => set({ nozzle: Number(size) === Number(printer.nozzle) ? null : size })}
            options={sizes.map((z) => ({
              value: z,
              label: mm(z),
              hint: printer.reportsNozzle ? (heldBy(z) ? `On ${heldBy(z)}` : undefined) : Number(z) === Number(printer.nozzle) ? "The printer's usual nozzle" : undefined,
            }))}
            error={nozzleProblem}
          />
        )}
        {view && heads.length >= 2 && (
          <NozzleHeads
            compact
            name="builder-head"
            legend={nozzleNoun(view)}
            heads={headsOf(view, heads, (c) => nozzleBlock(c, heads, { size, reach }))}
            value={choices.extruder}
            onChange={(extruder) => set({ extruder })}
          />
        )}
        <FilamentBoxes printer={printer} boxes={boxes} plateProfile={choices.filamentPreset} />
      </Section>

      <Section tone="quality" title="Basics">
        <Select
          label="Quality"
          value={printer.processes.length === 0 ? null : custom ? CUSTOM : choices.processPreset}
          placeholder="None yet"
          onChange={pickProfile}
          options={[
            ...printer.processes.map((p) => ({ value: p, ...qualityOf(p) })),
            ...(custom ? [{ value: CUSTOM, label: "Custom", hint: "Your own changes. Pick a profile to start again.", disabled: true }] : []),
          ]}
          hint={
            printer.processes.length === 0 ? (
              <>
                No process profile on the {printer.name} yet. Add one on <AddOnPage code={printer.code} /> to slice.
              </>
            ) : custom ? (
              <>
                Based on {base.label}
                {base.hint && ` (${base.hint})`}.{" "}
                <button type="button" className="cursor-pointer font-semibold text-link underline underline-offset-2" onClick={() => pickProfile(choices.processPreset)}>
                  Reset to profile
                </button>
              </>
            ) : undefined
          }
        />
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <NumberField
            compact
            label="Layer height (mm)"
            value={layerHeight}
            min={0.04}
            max={0.6}
            step={0.02}
            decimals={2}
            onChange={(n) => setting({ layerHeight: n })}
            hint={Math.abs(layerHeight - profileHeight) > 0.001 ? `Profile: ${profileHeight.toFixed(2)} mm` : undefined}
          />
          <NumberField compact label="Infill %" value={s.infillDensity} min={0} max={100} onChange={(infillDensity) => setting({ infillDensity })} />
          <Select label="Supports" value={where} onChange={(w) => setSupport(w, kind)} options={SUPPORT_WHERE} />
          <Select
            label="Support type"
            value={kind}
            disabled={where === "off"}
            onChange={(k) => (where === "off" ? setKindWhileOff(k) : setSupport(where, k))}
            options={SUPPORT_KINDS}
          />
        </div>
      </Section>

      <section aria-label="Fine-tune" className="flex flex-col gap-2 border-t border-rule pt-3">
        <h3 className="m-0 flex items-baseline justify-between gap-2 text-[0.78rem] font-bold uppercase tracking-[0.08em] text-quiet">
          Fine-tune
          <span className="text-[0.74rem] font-normal normal-case tracking-normal text-faint">Most prints need none of this</span>
        </h3>
        <div className="overflow-hidden rounded-[10px] border-[1.5px] border-rule bg-well/60 divide-y divide-rule">
          <Fold
            tone="strength"
            icon="layers"
            title="Walls & layers"
            summary={`${s.wallLoops} wall${s.wallLoops === 1 ? "" : "s"} · ${labelOf(INFILL_PATTERNS, s.infillPattern)} infill · ${s.topShells} top, ${s.bottomShells} bottom${ironing === "off" ? "" : " · ironed"}`}
            edited={edited("wallLoops", "infillPattern", "topShells", "bottomShells", "ironing")}
            open={rows.isOpen("walls")}
            onToggle={() => rows.toggle("walls")}
          >
            <div className="grid grid-cols-2 gap-x-3 gap-y-4">
              <NumberField compact label="Walls" value={s.wallLoops} min={1} max={12} onChange={(wallLoops) => setting({ wallLoops })} />
              <Select label="Infill pattern" value={s.infillPattern} onChange={(infillPattern) => setting({ infillPattern })} options={[...INFILL_PATTERNS]} />
              <NumberField compact label="Top layers" value={s.topShells} min={0} max={20} onChange={(topShells) => setting({ topShells })} />
              <NumberField compact label="Bottom layers" value={s.bottomShells} min={0} max={20} onChange={(bottomShells) => setting({ bottomShells })} />
            </div>
            <Select label="Ironing" value={ironing} onChange={(v) => setting({ ironing: v })} options={[...IRONING_MODES]} hint={IRONING_MODES.find((m) => m.value === ironing)?.hint} />
          </Fold>

          <Fold
            tone="supports"
            icon="brush"
            title="Support details"
            summary={
              where === "off"
                ? "Supports are off (Basics)"
                : `${style.value === "default" ? `${kind === "tree" ? "Tree" : "Normal"}, default style` : style.label} · past ${s.supportAngle}° · ${s.supportBuildPlateOnly ? "from the bed only" : "anywhere"}`
            }
            edited={edited("supportAngle", "supportBuildPlateOnly", "supportStyle", "supportTopGap", "supportInterfaceLayers", "supportObjectGap")}
            open={rows.isOpen("supports")}
            onToggle={() => rows.toggle("supports")}
          >
            {where === "off" && <p className="m-0 text-[0.8rem] leading-snug text-quiet">Supports are off. Turn them on in Basics; these apply then.</p>}
            <Select label="Support style" value={style.value} onChange={(supportStyle) => setting({ supportStyle })} options={styles.map(({ value, label, hint }) => ({ value, label, hint }))} hint={style.hint} />
            <div className="grid grid-cols-2 gap-x-3 gap-y-4">
              <NumberField compact label="Support angle °" value={s.supportAngle} min={0} max={90} onChange={(supportAngle) => setting({ supportAngle })} hint="Steeper overhangs get supports" />
              <NumberField
                compact
                label="Interface layers"
                value={own("supportInterfaceLayers")}
                min={0}
                max={10}
                onChange={(supportInterfaceLayers) => setting({ supportInterfaceLayers })}
                hint="Dense layers under the print"
              />
              <NumberField
                compact
                label="Top gap (mm)"
                value={own("supportTopGap")}
                min={0}
                max={1}
                step={0.02}
                decimals={2}
                onChange={(supportTopGap) => setting({ supportTopGap })}
                hint="Bigger snaps off easier"
              />
              <NumberField
                compact
                label="Side gap (mm)"
                value={own("supportObjectGap")}
                min={0}
                max={5}
                step={0.05}
                decimals={2}
                onChange={(supportObjectGap) => setting({ supportObjectGap })}
                hint="Space beside the walls"
              />
            </div>
            <Switch label="Supports only from the bed up" on={s.supportBuildPlateOnly} onChange={(supportBuildPlateOnly) => setting({ supportBuildPlateOnly })} />
          </Fold>

          <Fold
            tone="seams"
            icon="link"
            title="Seams"
            summary={scarf === "none" ? "Standard seam" : `Scarf seam on ${scarf === "all" ? "every wall" : "outer walls"}`}
            edited={edited("scarf", "scarfConditional", "scarfLength", "scarfSteps", "scarfAngle", "scarfInnerWalls")}
            open={rows.isOpen("seams")}
            onToggle={() => rows.toggle("seams")}
          >
            <SeamSettings s={s} setting={setting} />
          </Fold>

          {colourSlots && colourSlots.length > 1 && (
            <Fold
              tone="colours"
              icon="palette"
              title="Multi-colour"
              summary={`Prime tower ${(s.primeTower ?? SEAM_AND_COLOUR_DEFAULTS.primeTower) ? "on" : "off"}${(s.interlocking ?? SEAM_AND_COLOUR_DEFAULTS.interlocking) ? " · interlocking beams" : ""}`}
              edited={edited("primeTower", "primeTowerWidth", "primeTowerBrim", "interlocking", "interlockingWidth", "interlockingDepth", "interlockingLayers", "featureFilaments")}
              open={rows.isOpen("colours")}
              onToggle={() => rows.toggle("colours")}
            >
              <ColourSettings s={s} setting={setting} slots={colourSlots} tower={tower} />
            </Fold>
          )}

          <Fold
            tone="adhesion"
            icon="plate"
            title="Bed & sticking"
            summary={`${choices.bedType} · brim ${labelOf(BRIM_MODES, s.brim).toLowerCase()}${s.raftLayers ? ` · ${s.raftLayers} raft layer${s.raftLayers === 1 ? "" : "s"}` : ""}`}
            edited={edited("brim", "raftLayers")}
            open={rows.isOpen("bed")}
            onToggle={() => rows.toggle("bed")}
          >
            <Select label="Bed sheet" value={choices.bedType} onChange={(bedType) => set({ bedType })} options={BED_TYPES.map((b) => ({ value: b, label: b }))} />
            <div className="grid grid-cols-2 gap-x-3 gap-y-4">
              <Select label="Brim" value={s.brim} onChange={(brim) => setting({ brim })} options={[...BRIM_MODES]} />
              <NumberField compact label="Raft layers" value={s.raftLayers} min={0} max={10} onChange={(raftLayers) => setting({ raftLayers })} />
            </div>
          </Fold>

          <Fold tone="note" icon="note" title="Note" summary={choices.notes.trim() ? choices.notes.trim() : "None"} open={rows.isOpen("note")} onToggle={() => rows.toggle("note")}>
            <TextArea label="Note to yourself" optional rows={2} maxLength={1000} value={choices.notes} onChange={(e) => set({ notes: e.target.value })} />
          </Fold>
        </div>
      </section>
    </div>
  );
}

/**
 * The plate's filament boxes: one per filament the printer can hold, filled from what is loaded there, and
 * any added with the +. Under each, its profile: any of the printer's, so picking another material's makes the
 * box that material (greyed, with the reason, where that would put two kinds on one nozzle). A click on a box
 * opens its profile's colours. Box 1's profile is the plate's own (`plateProfile`, kept in step by the builder).
 */
function FilamentBoxes({ printer, boxes, plateProfile }: { printer: Printer; boxes: Boxes; plateProfile: string }) {
  const mustPick = mustPickFilament(printer);
  const one = boxes.list.length === 1 && !boxes.onAdd;
  // The box asked about before it goes, while something prints in it.
  const [removing, setRemoving] = useState<number | null>(null);
  const remove = one ? undefined : boxes.remove;
  /** Box `slot` goes: at once when nothing prints in it, else after asking where that prints instead. */
  const removeBox = (slot: number) => {
    if (!remove || remove.why(slot)) return;
    if (remove.uses(slot).length === 0) return remove.onRemove(slot, remove.into(slot) || (slot === 1 ? 2 : 1));
    setRemoving(slot);
  };
  const profileOf = (f: PlateFilament, slot: number) => (slot === 1 ? plateProfile || f.profile : f.profile);
  // What each box needs said under the row: no profile of its material yet, or one to pick by hand.
  const hints = boxes.list.flatMap((f, i) => {
    if (isEmptyBox(f)) return [];
    const slot = i + 1;
    const on = one ? "" : `${slot}: `;
    if (profilesOf(printer, f.material).length === 0)
      return [
        <Hint key={slot}>
          {on}No {f.material} profile on the {printer.name} yet. Add one on <AddOnPage code={printer.code} />.
        </Hint>,
      ];
    if (mustPick && !profileOf(f, slot)) return [<Hint key={slot}>{`${on}The ${printer.name} can't tell what is loaded: pick the profile of the ${f.material} on it.`}</Hint>];
    return [];
  });

  return (
    <div className="flex flex-col gap-2">
      <span className="text-[0.86rem] font-semibold text-text">{one ? "Filament" : "Filaments"}</span>
      <FilamentSlots label="Filaments" onAdd={boxes.onAdd} addLabel="Add a filament box">
        {boxes.list.map((f, i) => {
          const slot = i + 1;
          const empty = isEmptyBox(f);
          const profile = profileOf(f, slot);
          const place = boxes.placeOf(slot);
          const known = printer.filaments.some((p) => p.name === profile);
          const title = empty
            ? `${slot}: empty. Pick a profile under it${boxes.places ? ", or click for a loaded spool" : ""}.`
            : `${slot}: ${f.material} · ${f.colourName}${place ? `, from ${place}` : ", tied to no spool"}. Click for its colours.`;
          return (
            <Slot
              key={slot}
              n={slot}
              colourHex={f.colourHex}
              empty={empty}
              title={title}
              wrong={!empty && !known}
              popoverLabel={`Colours for ${slot}`}
              remove={remove && { label: `Remove box ${slot}`, why: remove.why(slot), onRemove: () => removeBox(slot) }}
              popover={
                empty && !boxes.places && !remove
                  ? undefined
                  : (close) => (
                      <BoxColours
                        printer={printer}
                        box={f}
                        profile={profile}
                        spools={boxes.spools(slot)}
                        reports={boxes.reports}
                        onSpool={(key) => (boxes.onSpool(slot, key), close())}
                        onPick={(c) => (boxes.onColour(slot, c), close())}
                        remove={remove && { why: remove.why(slot), onRemove: () => (close(), removeBox(slot)) }}
                      />
                    )
              }
              control={
                <Select
                  size="xs"
                  hideLabel
                  label={`Profile for ${slot}`}
                  value={known ? profile : null}
                  placeholder="Pick…"
                  title={known ? profileLabel(profile) : undefined}
                  onChange={(name) => boxes.onProfile(slot, name)}
                  options={profileOptions(printer, f, slot, boxes)}
                />
              }
            />
          );
        })}
      </FilamentSlots>
      {hints}
      {remove && removing !== null && boxes.list[removing - 1] && <RemoveBox slot={removing} list={boxes.list} remove={remove} onClose={() => setRemoving(null)} />}
    </div>
  );
}

const Hint = ({ children }: { children: ReactNode }) => <p className="m-0 text-[0.8rem] leading-snug text-quiet">{children}</p>;

/**
 * The profiles a box can take: its own material's first, best first; then, where the material may change (and
 * always for an empty box), every other material's, each refused with the reason where it would mix kinds.
 */
function profileOptions(printer: Printer, box: PlateFilament, slot: number, boxes: Boxes): Option[] {
  const empty = isEmptyBox(box);
  const own = empty ? [] : profilesOf(printer, box.material).map((p): Option => ({ value: p.name, label: profileLabel(p.name), short: shortProfile(p.name, p.type), hint: p.mine ? "Set up by the makerspace" : undefined }));
  if (!empty && !boxes.canSwitch) return own;
  const materials = [...new Set(printer.filaments.map((p) => materialOfProfile(p.type)).filter((m): m is string => Boolean(m) && m !== box.material))];
  const others = materials.flatMap((material) => {
    const why = boxes.refuse(slot, material);
    return printer.filaments
      .filter((p) => materialOfProfile(p.type) === material)
      .map(
        (p): Option => ({
          value: p.name,
          label: profileLabel(p.name),
          short: shortProfile(p.name, p.type),
          disabled: Boolean(why),
          hint: why ?? (empty ? (p.mine ? `${p.type} · set up by the makerspace` : p.type) : p.type === material ? `Makes this box ${material}` : `${p.type}: makes this box ${material}`),
        }),
      );
  });
  return [...own, ...others];
}

/** "Bambu PLA Basic @BBL H2C" → "PLA Basic": short enough for the box under a filament. */
function shortProfile(name: string, type: string): string {
  const words = profileLabel(name).split(" ");
  // The maker's name goes when the material follows it.
  const rest = words.slice(1).join(" ");
  return words.length > 1 && rest.toUpperCase().includes(type.toUpperCase()) ? rest : words.join(" ");
}

/** A profile's colours, by name and colour; the material's own when the profile has none. */
function coloursOf(printer: Printer, material: string, profile: string): Colour[] {
  const palette = filamentById(material)?.colours ?? [];
  const ids = printer.filaments.find((p) => p.name === profile)?.colours ?? [];
  if (ids.length === 0) return palette;
  return ids.map((id) => palette.find((c) => c.id === id) ?? { id, name: colourLabel(id), hex: hexOfColourId(id) ?? "#9a9a9a" });
}

/** "AMS 1 · 3" → AMS 1, 3; "AMS HT 2" → AMS HT, 2; "Ext L" → External, L; "T2" → (none), T2: a place's row and its cell there. */
function rowAndCell(place: string): { row: string; cell: string } {
  const ams = /^AMS (\d+) · (\d+)$/.exec(place);
  if (ams) return { row: `AMS ${ams[1]}`, cell: ams[2]! };
  const ht = /^AMS HT (\d+)$/.exec(place);
  if (ht) return { row: "AMS HT", cell: ht[1]! };
  if (/^Ext/.test(place)) return { row: "External", cell: place.replace(/^Ext\s*/, "") || "1" };
  return { row: "", cell: place };
}

/**
 * The printer's places, laid out as it holds them: each AMS a row of its four slots, then the AMS HT units and
 * the outside spools; or its toolheads. Empty ones greyed; ones the box can't print from greyed, with the
 * reasons under them; one another box prints from says so. A click ties the box to that spool.
 */
function LoadedSpools({ spools, toolchanger, onPick }: { spools: BoxSpool[]; toolchanger: boolean; onPick: (key: string) => void }) {
  const rows = [...new Set(spools.map((s) => rowAndCell(s.spool.place).row))];
  const reasons = [...new Set(spools.flatMap((s) => (s.why ? [s.why] : [])))];
  return (
    <>
      <SlotHeading>{toolchanger ? "On the toolheads" : spools.some((s) => /^AMS/.test(s.spool.place)) ? "In the AMS" : "Loaded"}</SlotHeading>
      <div role="radiogroup" aria-label="Loaded spools" className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <div key={row} className="flex flex-col gap-0.5">
            {row && <span className="px-1 text-[0.72rem] text-faint">{row}</span>}
            <div className="grid grid-cols-4 gap-1">
              {spools
                .filter((s) => rowAndCell(s.spool.place).row === row)
                .map(({ spool, on, also, why }) => {
                  const empty = !spool.type;
                  const off = empty || Boolean(why);
                  const material = materialOfSpool(spool);
                  const colour = empty ? "Empty" : `${spool.type} · ${paletteName(material ?? "", spool.colourHex)}`;
                  const alsoWords = also.length ? `Also box ${also.join(", ")}` : "";
                  const said = [`${spool.place}: ${colour}`, alsoWords, why].filter(Boolean).join(". ");
                  return (
                    <button
                      key={spool.key}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      aria-disabled={off || undefined}
                      aria-label={said}
                      title={said}
                      onClick={() => !off && !on && onPick(spool.key)}
                      className={`flex min-w-0 flex-col items-center gap-0.5 rounded-[7px_3px_6px_4px/4px_6px_3px_7px] px-0.5 pb-1 pt-1.5 outline-none transition-colors focus-visible:outline-3 focus-visible:outline-link ${
                        on ? "bg-link-wash text-link" : off ? "cursor-not-allowed" : "cursor-pointer hover:bg-text/[0.06]"
                      }`}
                    >
                      <Spool3D colour={empty ? null : spool.colourHex} colours={spool.colourStops} empty={empty} size={26} className={off ? "opacity-45 grayscale" : ""} />
                      <span className={`tnum max-w-full truncate text-[0.72rem] font-semibold leading-none ${off && !on ? "text-faint" : ""}`}>{rowAndCell(spool.place).cell}</span>
                      <span className={`max-w-full truncate text-[0.64rem] leading-none ${on ? "" : alsoWords ? "text-text" : "text-faint"}`}>{empty ? "Empty" : alsoWords || spool.type}</span>
                    </button>
                  );
                })}
            </div>
          </div>
        ))}
      </div>
      <Reasons reasons={reasons} />
    </>
  );
}

/**
 * What opens from a box: the spools on the printer, then its profile's colours, the box's own marked. A spool
 * ties the box to it; a colour makes the box that colour (an empty box has only the spools).
 */
function BoxColours({
  printer,
  box,
  profile,
  spools,
  reports,
  onSpool,
  onPick,
  remove,
}: {
  printer: Printer;
  box: PlateFilament;
  profile: string;
  spools: BoxSpool[];
  reports: boolean;
  onSpool: (key: string) => void;
  onPick: (colour: Colour) => void;
  /** The "Remove this box" line at the bottom, for touch screens (the × shows only on hover). */
  remove?: { why: string | null; onRemove: () => void };
}) {
  const empty = isEmptyBox(box);
  const colours = empty ? [] : coloursOf(printer, box.material, profile);
  const own = printer.filaments.find((p) => p.name === profile)?.colours?.length;
  const isOn = (c: Colour) => (box.spoolColourId ? box.spoolColourId === c.id : c.name === box.colourName || c.hex.toLowerCase() === box.colourHex.toLowerCase());
  const on = colours.find(isOn);
  const toolchanger = spools.some((s) => s.spool.toolhead !== null);
  // The AMS spool the box prints from: a colour far from it lets go of it.
  const tied = box.tray !== null ? spools.find((s) => s.on && s.spool.colourHex) : undefined;
  const far = tied ? colours.some((c) => colourDistance(c.hex, tied.spool.colourHex!) > NEAR) : false;
  return (
    <>
      {spools.length > 0 ? (
        <LoadedSpools spools={spools} toolchanger={toolchanger} onPick={onSpool} />
      ) : (
        reports && <p className="m-0 text-[0.76rem] leading-snug text-faint">The {printer.name} isn't saying what's loaded right now.</p>
      )}
      {!empty && (
        <>
          <SlotHeading>{own ? `${profileLabel(profile)} colours` : `${box.material} colours`}</SlotHeading>
          {colours.length ? (
            <div role="radiogroup" aria-label="Colour" className="grid grid-cols-2 gap-1">
              {colours.map((c) => {
                const checked = c === on;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    onClick={() => onPick(c)}
                    className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-[7px_3px_6px_4px/4px_6px_3px_7px] px-2 py-1.5 text-left text-[0.84rem] outline-none transition-colors focus-visible:outline-3 focus-visible:outline-link ${checked ? "bg-link-wash font-semibold text-link" : "hover:bg-text/[0.06]"}`}
                  >
                    <Swatch hex={c.stops?.length ? c.stops : c.hex} size={16} />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    {checked && <PixelIcon name="check" size={11} className="flex-none" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="m-0 text-[0.8rem] text-quiet">No colours for {box.material} yet.</p>
          )}
          {!own && profile && <p className="m-0 text-[0.76rem] leading-snug text-faint">{profileLabel(profile)} has no colours of its own.</p>}
          {far && <p className="m-0 text-[0.76rem] leading-snug text-faint">A colour far from {tied!.spool.place}'s unties this box from it; Send then picks the nearest spool.</p>}
        </>
      )}
      {remove && (
        <button
          type="button"
          title={remove.why ?? undefined}
          aria-disabled={Boolean(remove.why) || undefined}
          onClick={() => !remove.why && remove.onRemove()}
          className={`-mx-1 -mb-1 flex items-center gap-2 rounded-[7px_3px_6px_4px/4px_6px_3px_7px] border-t-2 border-dashed border-rule px-2 py-1.5 text-left text-[0.84rem] outline-none transition-colors focus-visible:outline-3 focus-visible:outline-link ${
            remove.why ? "cursor-not-allowed text-faint" : "cursor-pointer text-back-deep hover:bg-back-wash"
          }`}
        >
          <PixelIcon name="trash" size={12} className="flex-none" />
          Remove this box
        </button>
      )}
    </>
  );
}

/**
 * Asks before a box that something prints in goes: what does, and the box it prints in instead (the nearest
 * of its material by default; any other with a filament can be picked, unless it would mix kinds on a nozzle).
 */
function RemoveBox({ slot, list, remove, onClose }: { slot: number; list: readonly PlateFilament[]; remove: NonNullable<Boxes["remove"]>; onClose: () => void }) {
  const [into, setInto] = useState(() => remove.into(slot));
  const uses = remove.uses(slot);
  const plural = uses.length > 1 || /^\d+ objects$/.test(uses[0] ?? "");
  const boxWords = (n: number) => `box ${n} (${list[n - 1]!.material} · ${list[n - 1]!.colourName})`;
  const options = list.flatMap((f, i): Option[] => {
    const n = i + 1;
    if (n === slot || isEmptyBox(f)) return [];
    const why = n === remove.into(slot) ? null : remove.refuse(slot, n);
    return [{ value: String(n), label: `${n}: ${f.material} · ${f.colourName}`, lead: <Swatch hex={f.colourHex} size={14} />, disabled: Boolean(why), hint: why ?? undefined }];
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Remove box ${slot}?`}
      footer={
        <>
          <Button onClick={onClose} autoFocus>
            Keep it
          </Button>
          <Button kind="danger" icon="trash" disabled={!list[into - 1]} onClick={() => (remove.onRemove(slot, into), onClose())}>
            Remove
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[0.95rem] leading-snug text-quiet">
          Box {slot} is used by {joinWords(uses)}. {plural ? "They'll" : "It'll"} print in {list[into - 1] ? boxWords(into) : "another box"}.
        </p>
        <Select label="Print in" options={options} value={String(into)} onChange={(v) => setInto(Number(v))} size="s" />
      </div>
    </Dialog>
  );
}

/** "a", "a and b", "a, b and c". */
const joinWords = (words: readonly string[]) => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** "its page": the printer's page, where its profiles are added. */
function AddOnPage({ code }: { code: string }) {
  // Only admins reach printer pages: a maker asks one.
  if (!useHomes().admin) return <>its page (ask an admin)</>;
  return (
    <Link to={`/printers/${code}`} className="font-semibold text-link underline underline-offset-2">
      its page
    </Link>
  );
}

/** The material plates ask for that a profile's filament type is ("PETG-CF" is PETG), or null when none is. */
function materialOfProfile(type: string): string | null {
  const kind = family(type);
  return isFilamentId(kind) ? kind : null;
}
