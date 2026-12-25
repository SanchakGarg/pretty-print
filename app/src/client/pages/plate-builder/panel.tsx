import { Link } from "react-router";
import { useEffect, type ReactNode } from "react";

import { useHomes } from "@client/lib/home";
import { Switch } from "@client/ui/checkbox";
import { NumberField, TextArea } from "@client/ui/fields";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Select } from "@client/ui/select";
import { useToast } from "@client/ui/toast";
import type { PlateFilament, PrintOptions, PrinterView } from "@shared/api";
import { FILAMENT_IDS, colourOf } from "@shared/filaments";
import { family } from "@shared/tray-match";
import { NO_COLOUR_SETTINGS, colourLabel, followedSpool, hexOfColourId, profileColourFor, settingsColourId } from "@shared/profile-colours";
import { hasNozzleChoice, mm, nozzleBlock, nozzleChoices, nozzleNoun, sameNozzleSize } from "@shared/nozzles";
import { BED_TYPES, BRIM_MODES, INFILL_PATTERNS, type PrintSettings } from "@shared/print-settings";

import { NozzleHeads, headsOf } from "../plate/nozzle-heads";
import { ColourSettings, SeamSettings } from "./colour-settings";
import type { TowerBox } from "./prime-tower";
import { pickable } from "./pickable";
import { isCustom, mustPickFilament, nozzleSizesOf, nozzleWarning, onPrinter, profileLabel, profilesOf, qualityOf, settle, settleNozzle, withProfile, type Choices } from "./choices";

/** The Quality select's value while the settings differ from the profile's. Never stored. */
const CUSTOM = "custom";

const SUPPORTS: Array<{ value: PrintSettings["support"]; label: string; hint: string }> = [
  { value: "off", label: "None", hint: "For prints that hold themselves up" },
  { value: "tree", label: "Trees", hint: "Under overhangs, easy to snap off" },
  { value: "auto", label: "Blocks", hint: "Under overhangs, sturdier" },
  { value: "painted", label: "Painted", hint: "Only where you paint them on an object" },
  { value: "painted-tree", label: "Painted trees", hint: "Tree supports only where you paint them" },
];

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

/** The colour settings choice that follows the spool loaded on the printer. */
const AUTO = "auto";

/** How one plate prints, in sections: everything is in view, nothing folded away. */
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

      <Section tone="quality" title="Quality">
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
          <NumberField compact label="Top layers" value={s.topShells} min={0} max={20} onChange={(topShells) => setting({ topShells })} />
          <NumberField compact label="Bottom layers" value={s.bottomShells} min={0} max={20} onChange={(bottomShells) => setting({ bottomShells })} />
        </div>
      </Section>

      <Section tone="strength" title="Strength">
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <NumberField compact label="Walls" value={s.wallLoops} min={1} max={12} onChange={(wallLoops) => setting({ wallLoops })} />
          <NumberField compact label="Infill %" value={s.infillDensity} min={0} max={100} onChange={(infillDensity) => setting({ infillDensity })} />
          <Select label="Infill pattern" className="col-span-2" value={s.infillPattern} onChange={(infillPattern) => setting({ infillPattern })} options={[...INFILL_PATTERNS]} />
        </div>
      </Section>

      <Section tone="supports" title="Supports">
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <Select label="Supports" value={s.support} onChange={(support) => setting({ support })} options={SUPPORTS} />
          <NumberField
            compact
            label="Support angle °"
            value={s.supportAngle}
            min={0}
            max={90}
            onChange={(supportAngle) => setting({ supportAngle })}
            hint={s.support === "off" ? "Supports are off" : undefined}
          />
        </div>
        <Switch label="Supports only from the bed up" on={s.supportBuildPlateOnly} onChange={(supportBuildPlateOnly) => setting({ supportBuildPlateOnly })} />
      </Section>

      <Section tone="seams" title="Seams">
        <SeamSettings s={s} setting={setting} />
      </Section>

      {colourSlots && colourSlots.length > 1 && (
        <Section tone="colours" title="Several colours">
          <ColourSettings s={s} setting={setting} slots={colourSlots} tower={tower} />
        </Section>
      )}

      <Section tone="adhesion" title="Sticking to the bed">
        <Select label="Bed sheet" value={choices.bedType} onChange={(bedType) => set({ bedType })} options={BED_TYPES.map((b) => ({ value: b, label: b }))} />
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <Select label="Brim" value={s.brim} onChange={(brim) => setting({ brim })} options={[...BRIM_MODES]} />
          <NumberField compact label="Raft layers" value={s.raftLayers} min={0} max={10} onChange={(raftLayers) => setting({ raftLayers })} />
        </div>
      </Section>

      <Section tone="note" title="Notes">
        <TextArea label="Note to yourself" optional rows={2} maxLength={1000} value={choices.notes} onChange={(e) => set({ notes: e.target.value })} />
      </Section>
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
  return kind && FILAMENT_IDS.includes(kind) ? kind : null;
}
