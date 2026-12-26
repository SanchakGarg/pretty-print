import { Link } from "react-router";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { useHomes } from "@client/lib/home";
import { Switch } from "@client/ui/checkbox";
import { NumberField, TextArea } from "@client/ui/fields";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Select } from "@client/ui/select";
import { useToast } from "@client/ui/toast";
import type { PlateFilament, PrintOptions, PrinterView } from "@shared/api";
import { colourOf, isFilamentId } from "@shared/filaments";
import { family } from "@shared/tray-match";
import { NO_COLOUR_SETTINGS, colourLabel, followedSpool, hexOfColourId, profileColourFor, settingsColourId } from "@shared/profile-colours";
import { hasNozzleChoice, mm, nozzleBlock, nozzleChoices, nozzleNoun, sameNozzleSize } from "@shared/nozzles";
import { BED_TYPES, BRIM_MODES, INFILL_PATTERNS, IRONING_MODES, SEAM_AND_COLOUR_DEFAULTS, SUPPORT_STYLES, type PrintSettings } from "@shared/print-settings";

import { NozzleHeads, headsOf } from "../plate/nozzle-heads";
import { ColourSettings, SeamSettings } from "./colour-settings";
import type { TowerBox } from "./prime-tower";
import { pickable } from "./pickable";
import { isCustom, mustPickFilament, nozzleSizesOf, nozzleWarning, onPrinter, parseProcess, presetSettings, profileLabel, profilesOf, qualityOf, settle, settleNozzle, withProfile, type Choices } from "./choices";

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

type Props = {
  options: PrintOptions;
  /** The tab's material: it decides the filament profiles. */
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
  /** A profile of another material was picked: the plate (its first colour) prints in that material with it. */
  onMaterial?: (material: string, profile: string) => void;
  /** The AMS spools loaded on the printer, shown under the nozzles. */
  loaded?: ReactNode;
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

/** The colour settings choice that follows the spool loaded on the printer. */
const AUTO = "auto";

/** How one plate prints: the printer and the basics in view, the fine-tuning in rows that say what they are set to. */
export function Panel({ options, material, colourHex, colourName, printerView, printerViews, pickNozzle, reach = null, choices: asGiven, onChoose, loaded, colourSlots, tower = null, onMaterial }: Props) {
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
  const profiles = profilesOf(printer, material);
  // The printer's profiles of the other materials plates print in: picking one switches the plate's material.
  const otherProfiles = onMaterial ? printer.filaments.filter((p) => materialOfProfile(p.type) && materialOfProfile(p.type) !== material) : [];
  const mustPick = mustPickFilament(printer);
  const chosenProfile = profiles.find((p) => p.name === choices.filamentPreset);
  // The colour settings follow the filament it really prints with: the spool loaded on the printer, unless picked by hand.
  const trays = (printer.trays ?? []).filter((t) => t.type);
  // On a printer with several nozzles or toolheads, the spool on the one picked.
  const spool = chosenProfile ? followedSpool(trays, choices.extruder, chosenProfile.name, colourId) : null;
  const spoolChoice = choices.spoolColourId ?? null;
  const settingsFor = chosenProfile ? settingsColourId(spoolChoice, trays, chosenProfile.name, colourId, choices.extruder) : null;
  const applied = chosenProfile?.colours && settingsFor ? profileColourFor(settingsFor, chosenProfile.colours) : null;
  const hasColours = Boolean(chosenProfile?.colours?.length);
  const filamentHint = !chosenProfile
    ? mustPick
      ? `The ${printer.name} can't tell what is loaded: pick the profile of the ${material} on it.`
      : undefined
    : spool
      ? spool.colourId && spool.profileName === chosenProfile.name
        ? `Matches the ${colourLabel(spool.colourId)} spool in ${spool.label}.`
        : `Prints from the spool in ${spool.label}.`
      : undefined;
  const colourHint =
    spoolChoice === NO_COLOUR_SETTINGS
      ? "Uses the profile's own values."
      : applied
        ? `Uses the ${colourLabel(applied)} settings${!spoolChoice && spool ? `, because that is the colour loaded in ${spool.label}` : !spoolChoice ? `: no ${material} of this profile is loaded, so the plate's own colour` : ""}.`
        : `No settings for ${settingsFor ? colourLabel(settingsFor) : colourName}: uses the profile's own values.`;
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
        {loaded}
        <Select
          label="Filament profile"
          value={choices.filamentPreset || null}
          placeholder={profiles.length === 0 ? "None yet" : mustPick ? "Pick the loaded filament's profile" : "Pick a profile"}
          error={mustPick && profiles.length > 0 && !chosenProfile ? "Pick one to slice." : null}
          hint={
            profiles.length === 0 ? (
              <>
                No {material} profile on the {printer.name} yet. Add one on <AddOnPage code={printer.code} />.
              </>
            ) : (
              filamentHint
            )
          }
          onChange={(filamentPreset) => {
            // Another material's profile: the plate prints in that material now.
            const other = otherProfiles.find((p) => p.name === filamentPreset);
            if (other && onMaterial) return onMaterial(materialOfProfile(other.type)!, filamentPreset);
            set({ filamentPreset, spoolColourId: null });
          }}
          options={[
            ...profiles.map((p) => ({ value: p.name, label: profileLabel(p.name), hint: p.mine ? "Set up by the makerspace" : undefined })),
            ...otherProfiles.map((p) => ({ value: p.name, label: profileLabel(p.name), hint: `${p.type}: the plate prints in ${materialOfProfile(p.type)} instead` })),
          ]}
        />
        {chosenProfile && hasColours && (
          <ColourDots
            hint={colourHint}
            value={spoolChoice ?? AUTO}
            onChange={(v) => set({ spoolColourId: v === AUTO ? null : v })}
            dots={[
              {
                value: AUTO,
                hex: spool ? (spool.colourHex ?? hexOfColourId(spool.colourId)) : null,
                name: spool ? `The loaded spool${spool.colourId ? `: ${colourLabel(spool.colourId)}` : ""} (${spool.label})` : `Follow the loaded spool (none loaded: ${colourName})`,
                mark: "spool",
              },
              ...chosenProfile.colours!.map((id) => ({ value: id, hex: hexOfColourId(id), name: colourLabel(id) })),
              { value: NO_COLOUR_SETTINGS, hex: null, name: "None: the profile's own values", mark: "none" as const },
            ]}
          />
        )}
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

/**
 * The colour to print in, as dots of the real colours: hover or focus says each one's name, a click picks it
 * (and the models on the bed take that colour). The first follows the spool loaded on the printer; the last
 * uses none of the colours' own settings.
 */
function ColourDots({ dots, value, onChange, hint }: { dots: Array<{ value: string; hex: string | null; name: string; mark?: "spool" | "none" }>; value: string; onChange: (value: string) => void; hint: string }) {
  const chosen = dots.find((d) => d.value === value) ?? dots[0]!;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[0.86rem] font-semibold text-text">Colour</span>
      <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-2">
        {dots.map((d) => {
          const on = d.value === value;
          return (
            <button
              key={d.value}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={d.name}
              title={d.name}
              onClick={() => onChange(d.value)}
              className={`group relative grid size-8 place-items-center rounded-full outline-none transition-transform motion-reduce:transition-none hover:scale-110 focus-visible:ring-[3px] focus-visible:ring-link/60 ${on ? "ring-[3px] ring-link ring-offset-2 ring-offset-card" : ""}`}
            >
              <span
                aria-hidden
                className="absolute inset-0 rounded-full border-2 border-text"
                style={{ background: d.hex ?? "repeating-linear-gradient(45deg,var(--color-rule) 0 3px,var(--color-card) 3px 6px)" }}
              />
              {d.mark === "spool" && (
                <span aria-hidden className="absolute -bottom-1 -right-1 grid size-4 place-items-center rounded-full border-2 border-text bg-card text-text">
                  <PixelIcon name="spool" size={9} />
                </span>
              )}
              {d.mark === "none" && <span aria-hidden className="absolute h-[2px] w-[70%] rotate-45 rounded-full bg-text" />}
            </button>
          );
        })}
      </div>
      <span className="text-[0.8rem] leading-snug text-quiet">
        <span className="font-semibold text-text">{chosen.name}.</span> {hint}
      </span>
    </div>
  );
}


/** The material plates ask for that a profile's filament type is ("PETG-CF" is PETG), or null when none is. */
function materialOfProfile(type: string): string | null {
  const kind = family(type);
  return isFilamentId(kind) ? kind : null;
}
