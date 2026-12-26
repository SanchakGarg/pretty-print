import { useId, useMemo, useRef, useState, type ReactNode } from "react";

import { useResolvedPreset, usePatchColour, usePatchProfile } from "@client/lib/profiles";
import { Button, IconButton } from "@client/ui/button";
import { Checkbox, Switch } from "@client/ui/checkbox";
import { SearchField, TextField, boxClass } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { Select, Swatch } from "@client/ui/select";
import { Skeleton } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import { OTHERS, colourGroupsOf, diffOverrides, fieldsOf, firstOf, isNumberText, isOn, isSplit, sameValue, tabsFor, withSlicerDefaults, writeAll, writeAt, type ProfileField } from "@shared/profile-fields";
import type { Overrides, ProfileColourView, ProfileValue, ProfileView } from "@shared/profiles";

import { profileColourLook } from "./colours";

/** What is being edited: a profile, or one colour of a filament profile. `opened` tells one opening from the next. */
export type EditTarget = { profile: ProfileView; colour?: ProfileColourView; opened: number };

/**
 * The slicer-style settings box. A profile inherits from its stock preset; a
 * colour inherits from that plus the profile's changes. Every field shows
 * what it inherits, greyed, until it is changed; Save sends only the keys
 * that differ from what it inherits.
 */
export function ProfileEditor({
  code,
  target,
  onClose,
  onRemove,
}: {
  code: string;
  target: EditTarget | null;
  onClose: () => void;
  /** Remove the profile, or the colour being edited (asks first). */
  onRemove: (profile: ProfileView, colour?: ProfileColourView) => void;
}) {
  // Kept while the box animates away.
  const last = useRef(target);
  if (target) last.current = target;
  const shown = last.current;
  if (!shown) return null;
  return <Editor key={`${shown.profile.id}-${shown.colour?.id ?? ""}-${shown.opened}`} code={code} target={shown} open={Boolean(target)} onClose={onClose} onRemove={onRemove} />;
}

function sameOverrides(a: Overrides, b: Overrides) {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => sameValue(a[k], b[k]));
}

const badNumber = (f: ProfileField, v: ProfileValue | undefined) => f.kind === "number" && v !== undefined && [v].flat().some((x) => x !== "" && !isNumberText(x));

function Editor({
  code,
  target,
  open,
  onClose,
  onRemove,
}: {
  code: string;
  target: EditTarget;
  open: boolean;
  onClose: () => void;
  onRemove: (profile: ProfileView, colour?: ProfileColourView) => void;
}) {
  const { profile, colour } = target;
  const kind = profile.kind;
  const toast = useToast();
  const resolved = useResolvedPreset(code, kind, profile.base, open);
  const patchProfile = usePatchProfile(code);
  const patchColour = usePatchColour(code);
  const saving = patchProfile.isPending || patchColour.isPending;

  // The slicer's own defaults fill in what stock presets leave out (pressure advance), so those settings show too.
  const inherited = useMemo<Overrides>(() => {
    if (!resolved.data) return {};
    const stock = withSlicerDefaults(profile.kind, resolved.data.values);
    return colour ? { ...stock, ...profile.overrides } : stock;
  }, [resolved.data, colour, profile.kind, profile.overrides]);
  const own = colour ? colour.overrides : profile.overrides;
  const [draft, setDraft] = useState<Overrides>(own);
  const [name, setName] = useState(profile.name);
  const [hidden, setHidden] = useState(profile.hidden);
  /** New plates start on the default process, so it is always offered. */
  const cannotHide = kind === "process" && profile.isDefault;
  const tabs = tabsFor(kind);
  const [tab, setTab] = useState<string>(tabs[0]!);
  const [query, setQuery] = useState("");

  const fields = useMemo(() => fieldsOf(kind, new Set([...Object.keys(inherited), ...Object.keys(draft)])), [kind, inherited, draft]);
  const colourGroups = useMemo(() => (colour ? colourGroupsOf(Object.keys(inherited)) : []), [colour, inherited]);
  const changed = (key: string) => key in draft && !sameValue(draft[key], inherited[key]);
  const valueOf = (key: string): ProfileValue | undefined => (key in draft ? draft[key] : inherited[key]);

  const set = (key: string, value: ProfileValue) => setDraft((d) => ({ ...d, [key]: value }));
  const reset = (key: string) =>
    setDraft((d) => {
      const next = { ...d };
      delete next[key];
      return next;
    });

  const bad = fields.filter((f) => f.key in draft && badNumber(f, draft[f.key]));
  const overrides = diffOverrides(inherited, draft);
  const renamed = !colour && name.trim() !== profile.name;
  const hideChanged = !colour && hidden !== profile.hidden;
  const dirty = renamed || hideChanged || !sameOverrides(overrides, diffOverrides(inherited, own));
  const look = colour ? profileColourLook(colour) : null;
  const colourName = look?.name ?? null;
  const title = colour ? `${profile.name} · ${colourName}` : profile.name;

  const save = () => {
    const done = {
      onSuccess: () => {
        toast.say(`Saved ${colour ? title : name.trim()}.`);
        onClose();
      },
      onError: (e: unknown) => toast.oops(e),
    };
    if (colour) patchColour.mutate({ id: colour.id, overrides }, done);
    else patchProfile.mutate({ id: profile.id, overrides, ...(renamed ? { name: name.trim() } : {}), ...(hideChanged ? { hidden } : {}) }, done);
  };

  const q = query.trim().toLowerCase();
  const shown = q ? fields.filter((f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q)) : fields.filter((f) => f.tab === tab);
  const changedIn = (t: string) => fields.filter((f) => f.tab === t && changed(f.key)).length;
  const count = Object.keys(overrides).length;
  const row = (f: ProfileField) => <FieldRow key={f.key} field={f} value={valueOf(f.key)} inherited={inherited[f.key]} edited={f.key in draft} changed={changed(f.key)} onSet={(v) => set(f.key, v)} onReset={() => reset(f.key)} />;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={
        <span className="inline-flex items-center gap-2.5">
          {look && <Swatch hex={look.swatch} size={20} />}
          {title}
        </span>
      }
      footer={
        <>
          <Button kind="danger" icon="trash" onClick={() => onRemove(profile, colour)} disabled={saving}>
            {colour ? "Remove colour" : "Remove profile"}
          </Button>
          <span className="mr-auto self-center text-[0.86rem] text-quiet">{count === 0 ? `Same as ${colour ? profile.name : "the stock profile"}` : `${count} changed`}</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="main"
            icon="check"
            disabled={!dirty || bad.length > 0 || !resolved.data || (!colour && !name.trim())}
            busy={saving && "Saving"}
            onClick={save}
            title={bad.length ? `${bad[0]!.label} needs a number.` : undefined}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {colour ? (
          <p className="m-0 text-[0.9rem] leading-snug text-quiet">
            Starts from {profile.name}. What you change here is used only for {colourName} {profile.filamentType ?? "filament"}; everything else stays the profile's.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} error={name.trim() ? null : "Give it a name."} />
            {profile.base !== profile.name && <p className="m-0 text-[0.84rem] text-quiet">Based on {profile.base}</p>}
            <div className="mt-2 flex flex-col gap-1">
              {cannotHide ? (
                <p className="m-0 text-[0.84rem] text-quiet">This is the default process, so it stays in the slicer list. Make another one the default to hide it.</p>
              ) : (
                <>
                  <div>
                    <Switch on={hidden} onChange={setHidden} label="Hide from the slicer list" />
                  </div>
                  {hidden && <p className="m-0 text-[0.84rem] text-quiet">Plates can't pick it, and {kind === "filament" ? "trays are never matched to it" : "it is left out of the list"}. Plates already saved with it still slice with it.</p>}
                </>
              )}
            </div>
          </div>
        )}

        {/* A colour changes only a few settings, all on one page. */}
        {!colour && (
          <div className="flex flex-wrap items-center gap-3">
            <Tabs
              size="s"
              label="Settings"
              value={q ? "" : tab}
              onChange={(t) => {
                setTab(t);
                setQuery("");
              }}
              items={tabs.map((t) => ({ value: t, label: t, count: changedIn(t) || undefined }))}
            />
            <SearchField className="min-w-[12rem] flex-1" value={query} onChange={setQuery} placeholder="Search a setting" label="Search a setting" />
          </div>
        )}

        <div className={`-mx-2 max-h-[min(56vh,32rem)] overflow-y-auto px-2 ${colour ? "" : "min-h-[16rem]"}`}>
          {resolved.error ? (
            <p className="m-0 text-[0.9rem] font-semibold text-back-deep">{resolved.error.message}</p>
          ) : !resolved.data ? (
            <div className="flex flex-col gap-2" aria-busy aria-label="Loading the settings">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-9" />
              ))}
            </div>
          ) : colour ? (
            colourGroups.length === 0 ? (
              <p className="m-0 py-6 text-center text-[0.9rem] text-quiet">This profile sets none of the settings a colour can change.</p>
            ) : (
              <Groups groups={colourGroups} row={row} />
            )
          ) : shown.length === 0 ? (
            <p className="m-0 py-6 text-center text-[0.9rem] text-quiet">{q ? `No setting matches “${query.trim()}”.` : `This profile sets nothing under ${tab}.`}</p>
          ) : q ? (
            <Groups groups={tabs.filter((t) => shown.some((f) => f.tab === t)).map((t) => ({ title: t, fields: shown.filter((f) => f.tab === t), wide: t === OTHERS }))} row={row} />
          ) : tab === OTHERS ? (
            <div className="flex flex-col gap-3">
              <p className="m-0 text-[0.84rem] leading-snug text-quiet">Every other setting this preset has, by topic. The slicer's own name is under each. Most never need changing.</p>
              <Groups groups={groupsOf(shown).map((g) => ({ ...g, wide: true }))} row={row} />
            </div>
          ) : (
            <Groups groups={groupsOf(shown)} row={row} />
          )}
        </div>
      </div>
    </Dialog>
  );
}

type FieldGroup = { title: string; fields: ProfileField[]; /** One column, for raw keys and long values. */ wide?: boolean };

/** A tab's fields in their small groups, in the order they are listed. */
function groupsOf(fields: ProfileField[]): FieldGroup[] {
  const out: FieldGroup[] = [];
  for (const f of fields) {
    const last = out[out.length - 1];
    if (last && last.title === f.group) last.fields.push(f);
    else out.push({ title: f.group, fields: [f] });
  }
  return out;
}

/** Small labelled groups with a thin rule between them; two columns on a wide screen. */
function Groups({ groups, row }: { groups: FieldGroup[]; row: (f: ProfileField) => ReactNode }) {
  return (
    <div className="flex flex-col divide-y divide-rule/70">
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title} className="py-3 first:pt-0 last:pb-0">
          <h4 className="m-0 mb-1.5 text-[0.74rem] font-semibold uppercase tracking-[0.06em] text-faint">{g.title}</h4>
          <div className={g.wide ? "flex flex-col" : "grid gap-x-6 sm:grid-cols-2"}>{g.fields.map(row)}</div>
        </section>
      ))}
    </div>
  );
}

const said = (v: string) => (v === "nil" ? "Not set" : v);

/** One setting: its name, its box (or a box per extruder when they differ), and ↺ once changed. */
function FieldRow({
  field,
  value,
  inherited,
  edited,
  changed,
  onSet,
  onReset,
}: {
  field: ProfileField;
  value: ProfileValue | undefined;
  inherited: ProfileValue | undefined;
  /** In the draft, even if it matches what it inherits (while typing). */
  edited: boolean;
  changed: boolean;
  onSet: (v: ProfileValue) => void;
  onReset: () => void;
}) {
  const id = useId();
  const like = inherited ?? value;
  const split = isSplit(value) || isSplit(inherited);
  const others = field.tab === OTHERS;

  const box = (text: string, placeholder: string, write: (t: string) => void, label: string, i?: number) => {
    const bad = field.kind === "number" && text !== "" && !isNumberText(text);
    const long = field.kind === "text" && (text.length > 48 || text.includes("\n") || placeholder.length > 48 || placeholder.includes("\n"));
    const common = {
      id: i === undefined ? id : `${id}-${i}`,
      "aria-label": label,
      "aria-invalid": bad || undefined,
      value: text,
      placeholder,
    };
    const look = `${boxClass(bad)} min-w-0 w-full px-2.5 text-[0.9rem] ${field.kind === "number" ? "tnum" : ""}`;
    return long ? (
      <textarea key={common.id} {...common} rows={3} className={`${look} resize-y py-1.5 font-mono text-[0.8rem] leading-snug`} onChange={(e) => write(e.target.value)} />
    ) : (
      <input key={common.id} {...common} inputMode={field.kind === "number" ? "decimal" : undefined} className={`${look} h-9`} onChange={(e) => write(e.target.value)} />
    );
  };

  let control: ReactNode;
  if (field.kind === "bool") {
    control = <Checkbox checked={isOn(firstOf(value))} label={field.label} onChange={(next) => onSet(writeAll(like, next ? "1" : "0"))} />;
  } else if (field.kind === "enum") {
    const now = firstOf(value);
    const options = [...(field.options ?? [])];
    if (now && !options.some((o) => o.value === now)) options.push({ value: now, label: now });
    control = <Select size="s" hideLabel label={field.label} value={now || null} onChange={(v) => onSet(writeAll(like, v))} options={options} />;
  } else if (split) {
    const from = (Array.isArray(inherited) ? inherited : (value as string[])) ?? [];
    const list = edited && Array.isArray(value) ? value : from;
    control = (
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(list.length, 4)}, minmax(0, 1fr))` }}>
        {list.map((x, i) => box(edited ? x : "", said(from[i] ?? ""), (t) => onSet(writeAt(list, i, t === "" ? (from[i] ?? "") : t)), `${field.label}, extruder ${i + 1}`, i))}
      </div>
    );
  } else {
    control = box(edited ? firstOf(value) : "", said(firstOf(inherited)), (t) => (t === "" ? onReset() : onSet(writeAll(like, t))), field.label);
  }

  return (
    <div
      className={`grid items-center gap-2.5 border-l-[3px] py-1 pl-2.5 ${others ? "grid-cols-[minmax(0,1fr)_minmax(0,15rem)_1.75rem]" : "grid-cols-[minmax(0,1fr)_minmax(0,9.5rem)_1.75rem]"} ${changed ? "border-flame" : "border-transparent"}`}
    >
      <label htmlFor={field.kind === "bool" || field.kind === "enum" ? undefined : split ? `${id}-0` : id} className="min-w-0" title={field.key}>
        <span className={`text-[0.9rem] font-medium leading-tight ${changed ? "font-semibold text-text" : ""}`}>{field.label}</span>
        {field.unit && <span className="ml-1 whitespace-nowrap text-[0.78rem] text-faint">{field.unit}</span>}
        {others && <span className="block truncate font-mono text-[0.72rem] leading-tight text-faint">{field.key}</span>}
      </label>
      <div className="min-w-0">{control}</div>
      {changed ? <IconButton size="s" icon="undo" label={`Back to ${inherited === undefined ? "not set" : said(firstOf(inherited))}`} onClick={onReset} /> : <span />}
    </div>
  );
}
