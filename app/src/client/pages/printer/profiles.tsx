import { useMemo, useState, type MouseEvent, type ReactNode } from "react";

import { useFilaments, useMe, usePrinters } from "@client/lib/api";
import {
  useAddColour,
  useAddProfiles,
  useDuplicateProfile,
  usePatchProfile,
  usePickTray,
  usePrinterProfiles,
  useRemoveColour,
  useRemoveProfile,
  useStockPresets,
  useSyncProfiles,
} from "@client/lib/profiles";
import { Tag } from "@client/ui/badge";
import { Button, IconButton } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { useMenu, type MenuEntry } from "@client/ui/context-menu";
import { anchorFor } from "@client/ui/context-menu-logic";
import { ColourPicker, type ColourValue } from "@client/ui/colour-picker";
import { SearchField, TextField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Spool3D } from "@client/ui/spool";
import { Select, Swatch } from "@client/ui/select";
import { Skeleton } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import { choosableFilament } from "@shared/filaments";
import { isHexId } from "@shared/profile-colours";
import type { PrinterProfiles, ProfileColourView, ProfileGroupView, ProfileKind, ProfileView, TrayView } from "@shared/profiles";

import { ALL_COLOURS, profileColourLook } from "./colours";
import { ProfileEditor, type EditTarget } from "./profile-editor";

const Heading = ({ children }: { children: string }) => <h3 className="m-0 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">{children}</h3>;

const WORDS: Record<ProfileKind, { title: string; one: string; add: string }> = {
  filament: { title: "Filament profiles", one: "filament profile", add: "Add filament profiles" },
  process: { title: "Process profiles", one: "process profile", add: "Add process profiles" },
};

type Confirm = { title: string; body: string; yes: string; run: () => Promise<unknown> };

/**
 * The printer's own filament and process profiles, under its drawing. Admins
 * only. Each profile is a stock preset plus changes; filament profiles have
 * colours with changes of their own. Printers synced together share a list.
 */
export function ProfileSections({ printer }: { printer: PrinterView }) {
  const me = useMe().data;
  const admin = me?.role === "admin";
  const profiles = usePrinterProfiles(printer.code, admin);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const edit = (profile: ProfileView, colour?: ProfileColourView) => setEditing({ profile, colour, opened: Date.now() });
  const removing = useRemoving(printer.code, setConfirm);

  if (!admin) return null;
  if (!profiles.data) {
    return (
      <div className="flex flex-col gap-3 border-t border-rule pt-4">
        <Heading>Filament profiles</Heading>
        {profiles.error ? <p className="m-0 text-[0.9rem] font-semibold text-back-deep">{profiles.error.message}</p> : <Skeleton className="h-24" />}
      </div>
    );
  }
  const data = profiles.data;
  return (
    <>
      <KindSection kind="filament" printer={printer} data={data} onEdit={edit} onConfirm={setConfirm} />
      {data.reportsFilament && data.trays.length > 0 && <LoadedNow printer={printer} data={data} />}
      <KindSection kind="process" printer={printer} data={data} onEdit={edit} onConfirm={setConfirm} />
      <ProfileEditor
        code={printer.code}
        target={editing}
        onClose={() => setEditing(null)}
        onRemove={(profile, colour) => {
          setEditing(null);
          if (colour) removing.colour(profile, colour);
          else removing.profile(profile);
        }}
      />
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}

/** Removing a profile, or one of its colours: asked first, the same from the row's menu and from its settings box. */
function useRemoving(code: string, onConfirm: (c: Confirm) => void) {
  const toast = useToast();
  const remove = useRemoveProfile(code);
  const removeColour = useRemoveColour(code);
  return {
    profile: (profile: ProfileView) =>
      onConfirm({
        title: `Remove ${profile.name}?`,
        body: `New plates can't pick it any more${profile.colours.length ? `, and its ${profile.colours.length === 1 ? "colour goes" : `${profile.colours.length} colours go`} with it` : ""}.`,
        yes: "Remove",
        run: () => remove.mutateAsync(profile.id).then(() => toast.say(`${profile.name} removed.`)),
      }),
    colour: (profile: ProfileView, c: ProfileColourView) => {
      const name = profileColourLook(c).name;
      const drop = () => removeColour.mutateAsync(c.id).then(() => toast.say(`${name} removed from ${profile.name}.`));
      if (hasChanges(c.overrides)) onConfirm({ title: `Remove ${name}?`, body: `Its own settings go, and ${name} prints with ${profile.name}'s values.`, yes: "Remove", run: drop });
      else void drop().catch((e: unknown) => toast.oops(e));
    },
  };
}

function ConfirmDialog({ confirm, onClose }: { confirm: Confirm | null; onClose: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const yes = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      await confirm.run();
      onClose();
    } catch (e) {
      toast.oops(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={Boolean(confirm)}
      onClose={onClose}
      title={confirm?.title ?? ""}
      footer={
        <>
          <Button onClick={onClose} autoFocus>
            Keep it
          </Button>
          <Button kind="danger" icon="trash" busy={busy && "Removing"} onClick={() => void yes()}>
            {confirm?.yes ?? "Remove"}
          </Button>
        </>
      }
    >
      <p className="m-0 text-[0.95rem] leading-snug text-quiet">{confirm?.body}</p>
    </Dialog>
  );
}

/* ---------- one kind's section ---------- */

function KindSection({
  kind,
  printer,
  data,
  onEdit,
  onConfirm,
}: {
  kind: ProfileKind;
  printer: PrinterView;
  data: PrinterProfiles;
  onEdit: (profile: ProfileView, colour?: ProfileColourView) => void;
  onConfirm: (c: Confirm) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const list = kind === "filament" ? data.filaments : data.processes;
  const group = kind === "filament" ? data.filamentGroup : data.processGroup;
  const others = group.printers.filter((p) => p.code !== printer.code);
  const words = WORDS[kind];

  return (
    <section aria-label={words.title} className="flex flex-col gap-3 border-t border-rule pt-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <Heading>{words.title}</Heading>
          {others.length > 0 && <p className="m-0 mt-1 text-[0.84rem] text-quiet">Shared with {others.map((p) => p.name).join(", ")}</p>}
        </div>
        <div className="flex flex-none items-center gap-1">
          <IconButton size="s" icon="link" label={`Sync ${words.title.toLowerCase()} with other printers`} on={others.length > 0} onClick={() => setSyncing(true)} />
          <IconButton icon="gear" label={words.add} onClick={() => setAdding(true)} />
        </div>
      </div>

      {list.length === 0 ? (
        <p className="m-0 text-[0.9rem] leading-snug text-quiet">None added yet, so plates on this printer have no {words.one} to use. Pick some with the gear button above.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {list.map((p) => (
            <ProfileRow key={p.id} code={printer.code} profile={p} onEdit={onEdit} onConfirm={onConfirm} />
          ))}
        </ul>
      )}
      {kind === "process" && list.length === 1 && <p className="m-0 text-[0.84rem] leading-snug text-quiet">Add or duplicate a process profile to pick a different default.</p>}
      <AddDialog kind={kind} code={printer.code} list={list} open={adding} onClose={() => setAdding(false)} />
      <SyncDialog kind={kind} printer={printer} group={group} open={syncing} onClose={() => setSyncing(false)} />
    </section>
  );
}

const hasChanges = (o: Record<string, unknown>) => Object.keys(o).length > 0;
const stripPrinter = (name: string) => name.replace(/ @.*$/, "");

function ProfileRow({ code, profile, onEdit, onConfirm }: { code: string; profile: ProfileView; onEdit: (profile: ProfileView, colour?: ProfileColourView) => void; onConfirm: (c: Confirm) => void }) {
  const menu = useMenu();
  const toast = useToast();
  const duplicate = useDuplicateProfile(code);
  const patch = usePatchProfile(code);
  const removing = useRemoving(code, onConfirm);
  const addColour = useAddColour(code);
  const filament = profile.kind === "filament";

  const items = (): MenuEntry[] => [
    { label: "Edit settings", icon: "pencil", onSelect: () => onEdit(profile) },
    {
      label: "Duplicate",
      icon: "clone",
      onSelect: () => duplicate.mutate({ id: profile.id }, { onSuccess: (made) => toast.say(`Made ${made.name}.`), onError: (e) => toast.oops(e) }),
    },
    // Always there for a process, greyed out with the reason, so it can be found.
    !filament && {
      label: "Make default",
      icon: "star",
      disabled: profile.isDefault ? "Already the default" : profile.hidden ? "Hidden. Show it in the slicer list first" : null,
      onSelect: () => patch.mutate({ id: profile.id, isDefault: true }, { onSuccess: () => toast.say(`New plates start on ${profile.name}.`), onError: (e) => toast.oops(e) }),
    },
    { kind: "separator" },
    { label: "Remove", icon: "trash", danger: true, onSelect: () => removing.profile(profile) },
  ];

  const colourItems = (c: ProfileColourView): MenuEntry[] => {
    const name = profileColourLook(c).name;
    return [
      { label: `Edit ${name} settings`, icon: "pencil", onSelect: () => onEdit(profile, c) },
      { label: `Remove ${name}`, icon: "trash", danger: true, onSelect: () => removing.colour(profile, c) },
    ];
  };

  const [custom, setCustom] = useState(false);
  const added = new Set(profile.colours.map((c) => c.colourId));
  const left = ALL_COLOURS.filter((c) => !added.has(c.id));
  // Custom colours other printers' profiles of this material have already: pick one instead of making it again.
  useFilaments();
  const shared = filament ? (choosableFilament(profile.filamentType?.trim().toUpperCase())?.colours ?? []).filter((c) => isHexId(c.id) && !added.has(c.id)) : [];
  // Adding only adds: the swatch appears, and a click on it opens its settings.
  const add = (colourId: string, name?: string | null, stops?: string[] | null) =>
    addColour.mutateAsync({ profileId: profile.id, colourId, name, stops }).then((made) => {
      toast.say(`Added ${profileColourLook(made).name} to ${profile.name}.`);
      return made;
    });
  const openMenu = (e: MouseEvent<HTMLButtonElement>) => menu.open(anchorFor(e.currentTarget.getBoundingClientRect()), items, { label: profile.name, from: e.currentTarget });

  return (
    <li {...menu.bind(items, { label: profile.name })} className="px flex flex-col gap-2 bg-well px-3 py-2.5 [--px-c:var(--color-rule)]">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => onEdit(profile)} className="min-w-0 cursor-pointer truncate text-left font-semibold hover:underline hover:underline-offset-2">
              {profile.name}
            </button>
            {profile.isDefault && <Tag tone="flame">Default</Tag>}
            {filament && hasChanges(profile.overrides) && <Tag>Edited</Tag>}
            {profile.hidden && <Tag>Hidden</Tag>}
          </div>
          {stripPrinter(profile.base) !== stripPrinter(profile.name) && <p className="m-0 mt-0.5 truncate text-[0.82rem] text-quiet">Based on {profile.base}</p>}
        </div>
        <IconButton size="s" icon="dots" label={`More for ${profile.name}`} onClick={openMenu} />
      </div>
      {filament && (
        <div className="flex flex-wrap items-center gap-1.5">
          {profile.colours.map((c) => {
            const { swatch, name } = profileColourLook(c);
            return (
              <button
                key={c.id}
                type="button"
                {...menu.bind(() => colourItems(c), { label: `${profile.name} · ${name}` })}
                onClick={() => onEdit(profile, c)}
                title={`${name}${hasChanges(c.overrides) ? ", with its own settings" : ""}`}
                aria-label={`${name} settings`}
                className="relative grid size-8 cursor-pointer place-items-center rounded-[9px_4px_8px_5px/5px_8px_4px_9px] hover:bg-text/[0.06]"
              >
                <Swatch hex={swatch} size={18} />
                {hasChanges(c.overrides) && <span aria-hidden className="absolute right-0.5 top-0.5 size-2 rounded-full bg-flame shadow-[0_0_0_1.5px_var(--color-ink)]" />}
              </button>
            );
          })}
          <Select
            size="s"
            hideLabel
            label={`Add a colour to ${profile.name}`}
            className="w-[9.5rem]"
            value={null}
            placeholder="+ Colour"
            disabled={addColour.isPending}
            onChange={(colourId) => {
              if (colourId === CUSTOM) return setCustom(true);
              const from = shared.find((c) => c.id === colourId);
              void add(colourId, from?.given ?? null, from?.stops ?? null).catch((e: unknown) => toast.oops(e));
            }}
            options={[
              ...left.map((c) => ({ value: c.id, label: c.name, lead: <Swatch hex={c.hex} /> })),
              ...shared.map((c) => ({ value: c.id, label: c.name, hint: "Used on another printer", lead: <Swatch hex={c.stops && c.stops.length > 1 ? c.stops : c.hex} /> })),
              { value: CUSTOM, label: "Custom colour…", hint: "By hex code, or a gradient", lead: <span aria-hidden className="size-4 flex-none rounded-full bg-[conic-gradient(#e5383b,#ffd02e,#37b24d,#3b7dd8,#8e5bd0,#e5383b)] shadow-[0_0_0_1.5px_var(--color-ink)]" /> },
            ]}
          />
        </div>
      )}
      {filament && <CustomColourDialog open={custom} profile={profile} taken={added} busy={addColour.isPending} onAdd={add} onClose={() => setCustom(false)} />}
    </li>
  );
}

/** The "+ Colour" entry that opens the hex form. Never a colour id: those are palette ids or "#RRGGBB". */
const CUSTOM = "custom";

/** The palette as places to start from in the picker. */
const PRESETS = ALL_COLOURS.map((c) => ({ hex: c.hex, label: c.name }));
const FIRST_PICK = "#3B7DD8";

/**
 * A colour of your own: one hex code, or a gradient of 2 to 4 (silk
 * dual-colour, rainbow), with an optional name: "#1A2B3C", "Galaxy Black".
 */
function CustomColourDialog({
  open,
  profile,
  taken,
  busy,
  onAdd,
  onClose,
}: {
  open: boolean;
  profile: ProfileView;
  taken: Set<string>;
  busy: boolean;
  onAdd: (colourId: string, name: string | null, stops: string[] | null) => Promise<unknown>;
  onClose: () => void;
}) {
  const toast = useToast();
  const [value, setValue] = useState<ColourValue>(FIRST_PICK);
  const [name, setName] = useState("");
  const stops = Array.isArray(value) ? value : null;
  const hex = typeof value === "string" ? value : value[0]!;
  const already = taken.has(hex);
  const error = already ? (stops ? `${profile.name} has a colour of ${hex} already, the first stop. Change that stop.` : `${profile.name} has this colour already.`) : null;
  const close = () => {
    if (busy) return;
    setValue(FIRST_PICK);
    setName("");
    onClose();
  };
  const save = () => {
    if (already) return;
    onAdd(hex, name.trim() || null, stops).then(close, (e: unknown) => toast.oops(e));
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Custom colour"
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button kind="main" icon="check" disabled={already} busy={busy && "Adding"} onClick={save}>
            Add colour
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="m-0 text-[0.9rem] leading-snug text-quiet">For a spool the palette has no colour for. A gradient is matched by its first stop.</p>
        <ColourPicker label="Custom colour" value={value} onChange={setValue} presets={PRESETS} allowGradient />
        {error && (
          <p className="m-0 flex items-center gap-1.5 text-[0.84rem] font-medium text-back-deep">
            <PixelIcon name="warning" size={12} />
            {error}
          </p>
        )}
        <TextField label="Name" optional value={name} onChange={(e) => setName(e.target.value)} placeholder={stops ? "Silk Rainbow" : "Galaxy Black"} maxLength={60} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/* ---------- adding from stock ---------- */

function AddDialog({ kind, code, list, open, onClose }: { kind: ProfileKind; code: string; list: ProfileView[]; open: boolean; onClose: () => void }) {
  const stock = useStockPresets(code, open);
  const add = useAddProfiles(code);
  const remove = useRemoveProfile(code);
  const toast = useToast();
  const [query, setQuery] = useState("");
  /** Added ones unticked: removed on Save. */
  const [dropping, setDropping] = useState<Set<string>>(() => new Set());
  const [material, setMaterial] = useState("all");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const bases = new Set(list.map((p) => p.base));

  const rows = useMemo(() => {
    if (!stock.data) return [];
    if (kind === "filament")
      return [...stock.data.filaments].sort((a, b) => a.name.localeCompare(b.name)).map((f) => ({ name: f.name, mine: f.mine, group: f.filamentType ?? "Other", hint: f.filamentType ?? "" }));
    return [...stock.data.processes]
      .sort((a, b) => Number(a.layerHeight ?? 99) - Number(b.layerHeight ?? 99) || a.name.localeCompare(b.name))
      .map((p) => ({ name: p.name, mine: p.mine, group: "", hint: p.layerHeight ? `${Number(p.layerHeight).toFixed(2)} mm layers` : "" }));
  }, [stock.data, kind]);
  // Every material present, "Other" (no type given) last.
  const materials = kind === "filament" ? [...new Set(rows.map((r) => r.group))].sort((a, b) => Number(a === "Other") - Number(b === "Other") || a.localeCompare(b)) : [];
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => (material === "all" || r.group === material) && (!q || r.name.toLowerCase().includes(q)));
  const chosen = [...picked].filter((n) => !bases.has(n));
  const n = chosen.length;
  // Every profile built on an unticked stock preset goes, copies included: named so nobody is surprised.
  const goners = list.filter((p) => dropping.has(p.base));
  const busy = add.isPending || remove.isPending;
  const changes = n + goners.length;

  const toggle = (name: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const toggleAdded = (name: string) =>
    setDropping((now) => {
      const next = new Set(now);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const reset = () => {
    setPicked(new Set());
    setDropping(new Set());
    setQuery("");
  };
  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };
  const save = async () => {
    try {
      for (const p of goners) await remove.mutateAsync(p.id);
    } catch (e) {
      toast.oops(e);
      return;
    }
    if (n === 0) {
      toast.say(goners.length === 1 ? `Removed ${goners[0]!.name}.` : `Removed ${goners.length} ${WORDS[kind].title.toLowerCase()}.`);
      reset();
      onClose();
      return;
    }
    add.mutate(
      { kind, bases: chosen },
      {
        onSuccess: (made) => {
          const said = [made.length === 1 ? `Added ${made[0]!.name}` : `Added ${made.length} ${WORDS[kind].title.toLowerCase()}`, goners.length ? `removed ${goners.length}` : ""].filter(Boolean).join(", ");
          toast.say(`${said}.`);
          reset();
          onClose();
        },
        onError: (e) => {
          const done = (e as { added?: ProfileView[] }).added ?? [];
          setDropping(new Set());
          // Those added stay added; only the rest stay ticked, to try again.
          if (done.length) setPicked(new Set(chosen.filter((c) => !done.some((d) => d.base === c))));
          toast.oops(done.length ? new Error(`Added ${done.length} of ${chosen.length}, then: ${e.message}`) : e);
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      wide
      title={WORDS[kind].add}
      footer={
        <>
          <span className="tnum mr-auto self-center text-[0.86rem] text-quiet">
            {changes === 0 ? "Nothing changed" : [n ? `${n} to add` : "", goners.length ? `${goners.length} to remove` : ""].filter(Boolean).join(" · ")}
          </span>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button kind="main" icon={goners.length && !n ? "trash" : "check"} disabled={changes === 0} busy={busy && "Saving"} onClick={() => void save()}>
            {goners.length && !n ? (goners.length === 1 ? "Remove profile" : `Remove ${goners.length} profiles`) : n && !goners.length ? (n === 1 ? "Add profile" : `Add ${n} profiles`) : "Save"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[0.9rem] text-quiet">Tick the stock profiles this printer should have; untick one to remove it. You can change their settings and names once they are added.</p>
        {goners.length > 0 && (
          <p className="m-0 text-[0.86rem] font-semibold text-back-deep" role="status">
            Removes {goners.map((p) => p.name).join(", ")}
            {goners.some((p) => Object.keys(p.overrides).length > 0 || p.colours.length > 0) ? ", with their own settings and colours." : "."}
          </p>
        )}
        <SearchField value={query} onChange={setQuery} placeholder="Search the profiles" />
        {materials.length > 1 && <Tabs size="s" scroll label="Material" value={material} onChange={setMaterial} items={[{ value: "all", label: "All" }, ...materials.map((m) => ({ value: m, label: m }))]} />}
        <div className="max-h-[min(52vh,26rem)] overflow-y-auto">
          {stock.error ? (
            <p className="m-0 text-[0.9rem] font-semibold text-back-deep">{stock.error.message}</p>
          ) : !stock.data ? (
            <Skeleton className="h-40" />
          ) : shown.length === 0 ? (
            <p className="m-0 py-6 text-center text-[0.9rem] text-quiet">Nothing matches.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col p-0">
              {shown.map((r) => {
                const already = bases.has(r.name);
                const dropped = already && dropping.has(r.name);
                const flip = () => (already ? toggleAdded(r.name) : toggle(r.name));
                return (
                  <li key={r.name}>
                    {/* The whole row toggles; the tick box is the keyboard's way in. */}
                    <div
                      onClick={() => !busy && flip()}
                      className={`swipe flex w-full items-center gap-2.5 px-2.5 py-2 text-left ${busy ? "cursor-not-allowed" : "cursor-pointer"}`}
                    >
                      <Checkbox checked={already ? !dropped : picked.has(r.name)} disabled={busy} label={r.name} onChange={flip} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[0.92rem] font-medium">{r.name}</span>
                        {(r.hint || r.mine) && <span className="block text-[0.8rem] text-quiet">{[r.hint, r.mine ? "Set up by the makerspace" : ""].filter(Boolean).join(" · ")}</span>}
                      </span>
                      {already && <Tag>{dropped ? "Removing" : "Added"}</Tag>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/* ---------- syncing with other printers ---------- */

function SyncDialog({ kind, printer, group, open, onClose }: { kind: ProfileKind; printer: PrinterView; group: ProfileGroupView; open: boolean; onClose: () => void }) {
  const printers = usePrinters();
  const sync = useSyncProfiles(printer.code);
  const toast = useToast();
  const members = group.printers.map((p) => p.code).filter((c) => c !== printer.code);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const chosen = picked ?? new Set(members);
  const others = (printers.data ?? []).filter((p) => p.code !== printer.code);
  const why = (p: PrinterView): string | null =>
    p.engine !== printer.engine ? "Sliced with another slicer" : p.machinePreset !== printer.machinePreset ? `A different printer or nozzle (${p.model}, ${p.nozzle} mm)` : null;
  const close = () => {
    setPicked(null);
    onClose();
  };
  const save = () =>
    sync.mutate(
      { kind, printers: [...chosen] },
      {
        onSuccess: () => {
          const names = others.filter((p) => chosen.has(p.code)).map((p) => p.name);
          toast.say(names.length ? `${WORDS[kind].title} shared with ${names.join(", ")}.` : `${WORDS[kind].title} are the ${printer.name}'s own.`);
          close();
        },
        onError: (e) => toast.oops(e),
      },
    );

  return (
    <Dialog
      open={open}
      onClose={close}
      title={`Sync ${WORDS[kind].title.toLowerCase()}`}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="main" icon="check" busy={sync.isPending && "Saving"} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[0.9rem] leading-snug text-quiet">Synced printers share one list: a change on one shows on all. Profiles with the same name show once.</p>
        {others.length === 0 ? (
          <p className="m-0 text-[0.9rem] text-quiet">There are no other printers.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {others.map((p) => {
              const reason = why(p);
              const on = chosen.has(p.code);
              return (
                <li key={p.code} className="flex flex-col gap-0.5">
                  <Checkbox
                    showLabel
                    label={p.name}
                    checked={on}
                    // One already synced can always be let go, even if it no longer fits.
                    disabled={Boolean(reason) && !on}
                    onChange={(next) => {
                      const set = new Set(chosen);
                      if (next) set.add(p.code);
                      else set.delete(p.code);
                      setPicked(set);
                    }}
                  />
                  {reason && <span className="pl-[28px] text-[0.8rem] text-faint">{reason}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

/* ---------- what each tray matched ---------- */

function LoadedNow({ printer, data }: { printer: PrinterView; data: PrinterProfiles }) {
  const pickTray = usePickTray(printer.code);
  const toast = useToast();
  const [picking, setPicking] = useState<TrayView | null>(null);
  return (
    <section aria-label="Loaded now" className="flex flex-col gap-2">
      <Heading>Loaded now</Heading>
      <ul className="m-0 flex list-none flex-col divide-y divide-rule/70 p-0">
        {data.trays.map((t) => {
          const m = t.match;
          const row = m?.colourId ? data.filaments.find((p) => p.id === m.profileId)?.colours.find((c) => c.colourId === m.colourId) : undefined;
          const colour = m?.colourId ? profileColourLook(row ?? { colourId: m.colourId }) : null;
          return (
            <li key={t.tray} className="flex items-center gap-3 py-1.5">
              <span className="w-[4.5rem] flex-none font-mono text-[0.76rem] font-semibold text-quiet">{t.label}</span>
              <Spool3D colour={t.colourHex} colours={t.colourStops} empty={!t.type} size={36} />
              <span className="min-w-0 flex-1 truncate text-[0.88rem]">
                {!t.type ? (
                  <span className="text-faint">Empty</span>
                ) : m ? (
                  <span className="font-semibold">
                    {m.profileName}
                    {colour ? ` · ${colour.name}` : ""}
                  </span>
                ) : (
                  <>
                    <span className="font-semibold">{t.type}</span>
                    <span className="text-back-deep"> · No match</span>
                  </>
                )}
              </span>
              {t.type && m?.how === "picked" && (
                <Button
                  size="s"
                  kind="ghost"
                  busy={pickTray.isPending && pickTray.variables?.tray === t.tray && "Clearing"}
                  onClick={() => pickTray.mutate({ tray: t.tray, clear: true }, { onError: (e) => toast.oops(e) })}
                >
                  Clear
                </Button>
              )}
              {t.type && (
                <Button size="s" kind="ghost" onClick={() => setPicking(t)}>
                  Pick
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <PickTrayDialog printer={printer} data={data} tray={picking} onClose={() => setPicking(null)} />
    </section>
  );
}

/** "" in the colour select: the profile's own values, no colour's. */
const PROFILE_VALUES = "-";

function PickTrayDialog({ printer, data, tray, onClose }: { printer: PrinterView; data: PrinterProfiles; tray: TrayView | null; onClose: () => void }) {
  const pickTray = usePickTray(printer.code);
  const toast = useToast();
  const [profileId, setProfileId] = useState<string | null>(null);
  const [colourId, setColourId] = useState<string | null>(null);
  const profile = data.filaments.find((p) => p.id === (profileId ?? tray?.match?.profileId));
  const colour = colourId ?? (profile && profile.id === tray?.match?.profileId ? (tray.match.colourId ?? PROFILE_VALUES) : null);
  const close = () => {
    setProfileId(null);
    setColourId(null);
    onClose();
  };
  const save = () =>
    tray &&
    profile &&
    pickTray.mutate(
      { tray: tray.tray, profileId: profile.id, colourId: colour && colour !== PROFILE_VALUES ? colour : null },
      {
        onSuccess: () => {
          toast.say(`${tray.label} uses ${profile.name} now.`);
          close();
        },
        onError: (e) => toast.oops(e),
      },
    );
  const body: ReactNode =
    data.filaments.length === 0 ? (
      <p className="m-0 text-[0.9rem] text-quiet">Add a filament profile first.</p>
    ) : (
      <div className="flex flex-col gap-4">
        <p className="m-0 flex items-center gap-2 text-[0.9rem] text-quiet">
          <Swatch hex={tray?.colourStops ?? tray?.colourHex} />
          {tray?.type ?? "Filament"} in {tray?.label}
        </p>
        <Select
          label="Filament profile"
          value={profile?.id ?? null}
          placeholder="Pick a profile"
          onChange={(id) => {
            setProfileId(id);
            setColourId(PROFILE_VALUES);
          }}
          options={data.filaments.map((p) => ({ value: p.id, label: p.name, hint: p.filamentType ?? undefined }))}
        />
        <Select
          label="Colour"
          value={colour}
          locked={profile ? null : "Pick a profile first"}
          onChange={setColourId}
          options={[
            { value: PROFILE_VALUES, label: "The profile's own values" },
            ...(profile?.colours ?? []).map((c) => {
              const look = profileColourLook(c);
              return { value: c.colourId, label: look.name, lead: <Swatch hex={look.swatch} /> };
            }),
          ]}
        />
      </div>
    );
  return (
    <Dialog
      open={Boolean(tray)}
      onClose={close}
      title="What is in this slot?"
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="main" icon="check" disabled={!profile} busy={pickTray.isPending && "Saving"} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
