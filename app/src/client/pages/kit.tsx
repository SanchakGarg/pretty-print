import { useMemo, useState, type ReactNode } from "react";

import { FILAMENTS, filamentById } from "@shared/filaments";
import { ACCENTS, ART_BASES, ART_BASE_NAMES, lookOf, type Accent, type ArtBase, type PrinterLook } from "@shared/printer-look";
import { Badge, IdChip, JobBadge, PlateBadge, Tag, WarnTag } from "@client/ui/badge";
import { Button, IconButton } from "@client/ui/button";
import { Checkbox, Switch, type Checked } from "@client/ui/checkbox";
import { MenuPreview, useContextMenu, type MenuEntry } from "@client/ui/context-menu";
import { BODY_NAMES, Creature, POSES, cheerBuddy, framesOf, genomeOf, paletteOf, sadBuddy, withBody } from "@client/ui/creature";
import { Sprite } from "@client/ui/pixel/sprite";
import { DataTable, Pager, SelectionBar, type Column, type Sort } from "@client/ui/data-table";
import { NumberField, SearchField, TextArea, TextField } from "@client/ui/fields";
import { Dialog, Drawer } from "@client/ui/overlay";
import { FilamentChip, PartThumb, ThumbStack } from "@client/ui/part-thumb";
import { ICON_NAMES, Icon, PixelIcon } from "@client/ui/pixel/icons";
import { Logo } from "@client/ui/pixel/logo";
import { BlocksKey, CopyBlocks, PercentBar, PrintProgress, type Counts } from "@client/ui/progress";
import { Backdrop } from "@client/ui/scene/backdrop";
import { EmptyState } from "@client/ui/scene/empty-state";
import { ColourSelect, Select, Swatch } from "@client/ui/select";
import { AppShell, Page, type Scene, type ShellUser } from "@client/ui/shell";
import { JOB_LABEL, PLATE_LABEL, type JobStatus, type PlateStatus } from "@client/ui/status";
import { burst } from "@client/ui/sparks";
import { Card, Fact, PageHeader, Section, Skeleton, StatTile, Stats } from "@client/ui/surface";
import { Tabs, Tip } from "@client/ui/tabs";
import { ThemeCards } from "@client/ui/theme/theme-picker";
import { useToast } from "@client/ui/toast";
import { WOBBLE_URL } from "@client/ui/wobble";
import { SendSamples } from "./kit-send";
import { ArtFloor, PrinterArt, type Spool } from "./printers/art";
import type { Doing } from "./printers/words";

/*
 * Every part of the v2.1 design, "marker world, pixel critters", on one
 * page, to review side by side. Nothing here talks to the server.
 */

const ME: ShellUser = { id: "0193f2a1-7c3e-7b10-9d2a-3f6c1e8b4a21", code: "U-7K3Q", name: "Aarav Mehta", role: "admin", avatar: "0193f2a1-7c3e-7b10-9d2a-3f6c1e8b4a21" };

const SEEDS = ["U-7K3Q", "U-2HXM", "U-9PLD", "U-4RTA", "U-0BCE", "U-6WQZ", "U-1MNS", "U-8YKF", "U-3JGV", "U-5DUH", "U-QX12", "U-ZZ90", "U-K4P8", "U-T7RE", "U-AA01", "U-MOCH"];

type Row = {
  code: string;
  title: string;
  owner: { id: string; name: string; avatar: string };
  parts: Array<{ id: string; n: number; title: string; material: string; colourName: string; colourHex: string; quantity: number; counts: Counts }>;
  status: JobStatus;
  grams: number;
  submitted: string;
  plates: string[];
};

const hex = (m: string, c: string) => filamentById(m)?.colours.find((x) => x.name === c)?.hex ?? "#999";
const part = (id: string, n: number, title: string, material: string, colourName: string, quantity: number, counts: Partial<Counts> = {}) => {
  const c = { printed: 0, printing: 0, planned: 0, ...counts };
  return { id, n, title, material, colourName, colourHex: hex(material, colourName), quantity, counts: { ...c, waiting: quantity - c.printed - c.printing - c.planned } };
};

const ROWS: Row[] = [
  { code: "J-7K3QX", title: "Robot arm gripper", owner: { id: "U-2HXM", name: "Diya Kapoor", avatar: "U-2HXM" }, status: "queued", grams: 84, submitted: "2 h ago", plates: [], parts: [part("p1", 1, "gripper-left.stl", "PETG", "Black", 2), part("p2", 2, "gripper-right.stl", "PETG", "Black", 2), part("p3", 3, "servo-mount.stl", "PLA", "Orange", 1)] },
  { code: "J-4RT2M", title: "Desk cable clips", owner: { id: "U-9PLD", name: "Kabir Rao", avatar: "U-9PLD" }, status: "partly_printed", grams: 36, submitted: "yesterday", plates: ["P-3H7KD", "P-9QX2A"], parts: [part("p4", 1, "clip.stl", "PLA", "White", 10, { printed: 6, planned: 4 })] },
  { code: "J-9WQ1Z", title: "Phone stand v3", owner: { id: "U-4RTA", name: "Meera Iyer", avatar: "U-4RTA" }, status: "printing", grams: 52, submitted: "3 d ago", plates: ["P-2MK8C"], parts: [part("p5", 1, "stand.stl", "PLA", "Blue", 1, { printing: 1 })] },
  { code: "J-1BC7E", title: "Drone frame arms", owner: { id: "U-0BCE", name: "Rohan Das", avatar: "U-0BCE" }, status: "partly_planned", grams: 120, submitted: "4 d ago", plates: ["P-5TT3R"], parts: [part("p6", 1, "arm.stl", "PETG", "Red", 4, { planned: 2 }), part("p7", 2, "body.stl", "PETG", "Grey", 1)] },
  { code: "J-6MNS0", title: "Gear set for clock", owner: { id: "U-6WQZ", name: "Ananya Sen", avatar: "U-6WQZ" }, status: "done", grams: 64, submitted: "1 w ago", plates: ["P-8YK2F"], parts: [part("p8", 1, "gear-40t.stl", "PLA", "Yellow", 3, { printed: 3 })] },
  { code: "J-3JGV8", title: "Bike light mount", owner: { id: "U-1MNS", name: "Ishaan Joshi", avatar: "U-1MNS" }, status: "rejected", grams: 18, submitted: "1 w ago", plates: [], parts: [part("p9", 1, "mount.stl", "ABS", "Black", 1)] },
];

const COUNT_EXAMPLES: Array<[string, Counts]> = [
  ["Waiting", { printed: 0, printing: 0, planned: 0, waiting: 5 }],
  ["Partly planned", { printed: 0, printing: 0, planned: 2, waiting: 3 }],
  ["Printing", { printed: 1, printing: 2, planned: 0, waiting: 2 }],
  ["Partly printed", { printed: 6, printing: 0, planned: 4, waiting: 0 }],
  ["Done", { printed: 5, printing: 0, planned: 0, waiting: 0 }],
  ["Many copies (40)", { printed: 14, printing: 6, planned: 10, waiting: 10 }],
];

const SCENES: Scene[] = ["print", "queue", "prints", "plates", "printers", "signin"];

/** Every kind of item: a heading, actions with icons and keys, one switched off with its reason, a link, a copy, a separator and a danger. */
function menuSample(say: (text: string) => void): MenuEntry[] {
  return [
    { kind: "label", label: "J-7K3QX" },
    { label: "Open", icon: "eye", onSelect: () => say("Opening J-7K3QX.") },
    { label: "Approve", icon: "check", keys: "A", onSelect: () => say("J-7K3QX is approved and in the queue.") },
    { label: "Add to plate", icon: "plate", onSelect: () => {}, disabled: "In review: approve it first" },
    { kind: "link", label: "Open the queue in a new tab", icon: "queue", to: "/queue", newTab: true },
    { kind: "separator" },
    { kind: "copy", label: "Copy J-7K3QX", icon: "copy", text: "J-7K3QX" },
    { kind: "separator" },
    { label: "Reject…", icon: "x", danger: true, onSelect: () => say("The reject box would open here.") },
  ];
}

function MenuSample() {
  const toast = useToast();
  const items = menuSample(toast.note);
  const menu = useContextMenu(items, { label: "J-7K3QX" });
  return (
    <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_auto]">
      <Card {...menu} tabIndex={0} className="grid min-h-[12rem] place-items-center p-6 text-center outline-none focus-visible:[--px-c:var(--color-link)]">
        <span className="flex flex-col items-center gap-2 text-quiet">
          <PixelIcon name="dots" size={24} />
          <span className="font-semibold text-text">Right-click this card</span>
          <span className="text-[0.86rem]">Arrow keys move, Enter picks, letters jump, Escape closes.</span>
        </span>
      </Card>
      <div className="flex flex-col gap-2">
        <span className="text-[0.84rem] text-quiet">As it looks, with the pointer on Approve</span>
        <MenuPreview items={items} active={2} />
      </div>
    </div>
  );
}

/* ---------- printer drawings ---------- */

/** Sensible parts for each base, to show them all. */
const BASE_LOOKS: Record<ArtBase, PrinterLook> = {
  voron2: { base: "voron2", extruders: 1, ams: false, spools: 1 },
  voron0: { base: "voron0", extruders: 1, ams: false, spools: 1 },
  ender: { base: "ender", extruders: 1, ams: false, spools: 1 },
  prusa: { base: "prusa", extruders: 1, ams: false, spools: 1 },
  snapmaker: { base: "snapmaker", extruders: 1, ams: false, spools: 4 },
  "bambu-h2": { base: "bambu-h2", extruders: 2, ams: true, spools: 0 },
  "bambu-p2": { base: "bambu-p2", extruders: 1, ams: true, spools: 0 },
};

const RECIPES: Array<[brand: string, model: string]> = [
  ["Bambu Lab", "Bambu Lab H2C"],
  ["Bambu Lab", "Bambu Lab P2S"],
  ["Voron", "Voron 2.4 350"],
  ["Voron", "Voron 0.1"],
  ["Creality", "Creality Ender-3 V3"],
  ["Prusa", "Prusa CORE One"],
  ["Prusa", "Prusa MK4S"],
  ["Snapmaker", "Snapmaker U1"],
  ["Snapmaker", "Snapmaker J1"],
];

const DEMO_SPOOLS: Spool[] = [
  { colour: "#e8553d", remain: 70 },
  { colour: "#3d8be8", remain: 35 },
  { colour: "#f2f2ee", remain: 90 },
  { colour: "#2fb57a", remain: 15 },
];

const STATES = {
  idle: { doing: "idle", on: true, percent: 0 },
  printing: { doing: "printing", on: true, percent: 45 },
  paused: { doing: "paused", on: true, percent: 45 },
  finished: { doing: "finished", on: true, percent: 100 },
  asleep: { doing: "asleep", on: false, percent: 0 },
  unplugged: { doing: "unknown", on: false, percent: 0 },
} as const satisfies Record<string, { doing: Doing; on: boolean; percent: number }>;
type DemoState = keyof typeof STATES;

function Drawing({ label, look, accent, state }: { label: string; look: PrinterLook; accent: Accent; state: DemoState }) {
  const s = STATES[state];
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[0.84rem] font-semibold text-quiet">
        {label} <span className="font-normal text-faint">· {accent}</span>
      </span>
      <div className="ground relative flex h-[235px] items-end justify-center overflow-hidden lg:h-[304px]">
        <ArtFloor className="absolute inset-x-0 bottom-0 h-[24px] w-full" />
        <PrinterArt
          look={look}
          accent={accent}
          doing={s.doing}
          on={s.on}
          percent={s.percent}
          thread={DEMO_SPOOLS[0]!.colour}
          slots={DEMO_SPOOLS}
          spools={DEMO_SPOOLS}
          unplugged={state === "unplugged"}
          className="relative mb-[24px]"
        />
      </div>
    </div>
  );
}

function PrinterDrawings() {
  const [shift, setShift] = useState(0);
  const [state, setState] = useState<DemoState>("printing");
  const accentOf = (i: number) => ACCENTS[(i + shift) % ACCENTS.length]!;
  return (
    <div id="printer-drawings" className="scroll-mt-6">
      <Block title="Printer drawings" note="One base per family, plus parts: a head or two, a box on top, spools on the sides, in the printer's accent">
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <Tabs label="State" size="s" value={state} onChange={setState} items={(Object.keys(STATES) as DemoState[]).map((k) => ({ value: k, label: k === "printing" ? "printing 45%" : k }))} />
          <Button icon="refresh" onClick={() => setShift((n) => (n + 1) % ACCENTS.length)}>
            Next accent
          </Button>
        </div>
        <h3 className="mb-3 font-hand text-[1.2rem]">Every base</h3>
        <div className="mb-8 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {ART_BASES.map((b, i) => (
            <Drawing key={b} label={ART_BASE_NAMES[b]} look={BASE_LOOKS[b]} accent={accentOf(i)} state={state} />
          ))}
        </div>
        <h3 className="mb-3 font-hand text-[1.2rem]">Real models, from their recipes</h3>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {RECIPES.map(([brand, model], i) => (
            <Drawing key={model} label={model} look={lookOf(brand, model)} accent={accentOf(i + 3)} state={state} />
          ))}
        </div>
      </Block>
    </div>
  );
}

function Block({ title, children, note }: { title: string; note?: string; children: ReactNode }) {
  return (
    <Section title={title} aside={note && <span className="text-[0.84rem] text-quiet">{note}</span>} className="mb-12">
      {children}
    </Section>
  );
}

export default function Kit() {
  const toast = useToast();
  const me = ME;
  const [tab, setTab] = useState<"review" | "plate" | "all">("review");
  const [search, setSearch] = useState("");
  const [material, setMaterial] = useState<string | null>(null);
  const [colour, setColour] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [ticks, setTicks] = useState<Record<string, boolean>>({ a: true, b: false });
  const [on, setOn] = useState(true);
  const [drawer, setDrawer] = useState<Row | null>(null);
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pose, setPose] = useState<(typeof POSES)[number]>("idle");
  const [statusAt, setStatusAt] = useState(0);
  const [titleRun, setTitleRun] = useState(0);
  const [tickDemo, setTickDemo] = useState(true);
  const STATUS_RUN: JobStatus[] = ["in_review", "queued", "printing", "partly_printed", "done", "rejected"];

  // Table state: picked parts by id, open rows, sort.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [kitPage, setKitPage] = useState(5);
  const [open, setOpen] = useState<Set<string>>(new Set(["J-7K3QX"]));
  const [sort, setSort] = useState<Sort>({ key: "submitted", dir: "desc" });
  const jobChecked = (r: Row): Checked => {
    const n = r.parts.filter((p) => picked.has(p.id)).length;
    return n === 0 ? false : n === r.parts.length ? true : "some";
  };
  const setParts = (ids: string[], next: boolean) =>
    setPicked((s) => {
      const out = new Set(s);
      ids.forEach((id) => (next ? out.add(id) : out.delete(id)));
      return out;
    });
  const all: Checked = picked.size === 0 ? false : picked.size === ROWS.flatMap((r) => r.parts).length ? true : "some";
  const pickedJobs = useMemo(() => ROWS.filter((r) => r.parts.some((p) => picked.has(p.id))).length, [picked]);

  const columns: Column<Row>[] = [
    { key: "thumb", header: "", width: "4.5rem", cell: (r) => <ThumbStack parts={r.parts.map((p) => ({ id: p.id, title: p.title, pictureUrl: null, colourHex: p.colourHex }))} size={36} /> },
    { key: "code", header: "ID", width: "7rem", sort: "code", cell: (r) => <IdChip code={r.code} /> },
    { key: "title", header: "Print", sort: "title", cell: (r) => <span className="block min-w-[9rem] font-semibold leading-snug">{r.title}</span> },
    {
      key: "owner",
      header: "Owner",
      sort: "owner",
      cell: (r) => (
        <span className="flex items-center gap-2 whitespace-nowrap">
          <Creature seed={r.owner.avatar} size={24} still />
          {r.owner.name}
        </span>
      ),
    },
    { key: "parts", header: "Parts", align: "right", width: "4.5rem", cell: (r) => <span className="tnum">{r.parts.length}</span> },
    { key: "copies", header: "Copies", align: "right", width: "5rem", cell: (r) => <span className="tnum">{r.parts.reduce((n, p) => n + p.quantity, 0)}</span> },
    {
      key: "filament",
      header: "Filament",
      wide: true,
      cell: (r) => (
        <span className="flex gap-1">
          {[...new Map(r.parts.map((p) => [p.colourHex + p.material, p])).values()].map((p) => (
            <Tip key={p.id} text={`${p.material} · ${p.colourName}`}>
              <span>
                <Swatch hex={p.colourHex} />
              </span>
            </Tip>
          ))}
        </span>
      ),
    },
    { key: "grams", header: "Weight", align: "right", wide: true, cell: (r) => <span className="tnum font-mono text-[0.84rem]">{r.grams} g</span> },
    { key: "submitted", header: "Sent", sort: "submitted", wide: true, cell: (r) => <span className="text-quiet">{r.submitted}</span> },
    {
      key: "status",
      header: "Status",
      width: "10rem",
      cell: (r) => {
        const c = r.parts.reduce((s, p) => ({ printed: s.printed + p.counts.printed, printing: s.printing + p.counts.printing, planned: s.planned + p.counts.planned, waiting: s.waiting + p.counts.waiting }), { printed: 0, printing: 0, planned: 0, waiting: 0 });
        return (
          <span className="flex flex-col gap-1.5">
            <JobBadge status={r.status} size="s" />
            <CopyBlocks counts={c} size="s" className="max-w-[8rem]" />
          </span>
        );
      },
    },
    { key: "plates", header: "Plates", wide: true, cell: (r) => <span className="flex flex-wrap gap-1">{r.plates.length ? r.plates.map((p) => <Tag key={p} tone="link">{p}</Tag>) : <span className="text-faint">—</span>}</span> },
  ];

  return (
    <AppShell me={me} counts={{ queue: 23, review: 11 }} onLogout={() => toast.note("Logging out goes to the sign-in screen.")}>
      <Page title="Design kit" kicker="Pretty Print v2.1" lead="Marker world, pixel critters: every part of the look on one page. Nothing here talks to the server." scene="print" wide actions={<Button kind="main" icon="upload" onClick={() => cheerBuddy()}>Main action</Button>}>
        <Block title="Logo">
          <div className="flex flex-wrap items-center gap-6">
            <Card className="p-5">
              <Logo withName size={32} />
            </Card>
            <div className="bg-night p-5">
              <Logo withName tone="dark" size={32} />
            </div>
            <Card className="p-5">
              <Logo size={64} />
            </Card>
          </div>
        </Block>

        <Block title="Themes" note="Click one to keep it, like the picker at the top right. Each card is drawn in its theme's own colours.">
          <ThemeCards />
        </Block>

        <Block title="Type and colour" note="Shantell Sans for titles and big numbers, Figtree to read, mono for codes">
          <Card className="grid gap-8 p-6 lg:grid-cols-[1fr_1.2fr]">
            <div className="flex flex-col gap-3">
              <h1 className="font-hand text-[2.5rem] leading-none">Page titles, hand-lettered</h1>
              <p className="font-hand text-[2rem] leading-none tnum">23 · 64 · 41%</p>
              <p className="text-[1.05rem]">Everything you read is Figtree: forms, tables, notes. It stays calm and legible at every size.</p>
              <p className="text-quiet">Quiet text for hints and secondary facts.</p>
              <p>
                IDs and measurements are mono, never hand-lettered: <span className="font-mono">J-7K3QX</span> · <span className="font-mono">84 g</span> · <span className="font-mono">P-3H7KD-07</span>
              </p>
              <p className="text-quiet">
                Pixels are only for the critters: <span className="font-critter text-text">Wozak</span>
              </p>
            </div>
            <div className="flex flex-col gap-4">
              <div>
                <div className="mb-2 text-[0.8rem] font-semibold uppercase tracking-[0.06em] text-faint">Paper and ink</div>
                <div className="grid grid-cols-5 gap-2.5 text-[0.75rem] font-semibold">
                  {[
                    ["Ink", "bg-ink text-card"],
                    ["Pencil", "bg-pencil text-card"],
                    ["Night", "bg-night text-on-night"],
                    ["Paper", "bg-paper ground"],
                    ["Drop", "bg-drop"],
                  ].map(([n, c]) => (
                    <div key={n} className={`px flex h-14 items-end p-2 [--px-c:var(--color-ink)] ${c}`}>
                      {n}
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-2 text-[0.8rem] font-semibold uppercase tracking-[0.06em] text-faint">Markers</div>
                <div className="grid grid-cols-4 gap-2.5 text-[0.75rem] font-semibold sm:grid-cols-8">
                  {[
                    ["Blue", "bg-marker-blue text-card"],
                    ["Sky", "bg-marker-sky text-on-marker"],
                    ["Yellow", "bg-marker-yellow text-on-marker"],
                    ["Pink", "bg-marker-pink text-on-marker"],
                    ["Mint", "bg-marker-mint text-on-marker"],
                    ["Orange", "bg-marker-orange text-on-marker"],
                    ["Violet", "bg-marker-violet text-on-marker"],
                    ["Oops", "bg-oops text-card"],
                  ].map(([n, c], i) => (
                    <div key={n} className={`px sticker flex h-14 items-end p-2 [--px-b:2px] [--px-d:2px] ${c}`} style={{ ["--tilt" as string]: `${(i % 3) - 1}deg` }}>
                      {n}
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-2 text-[0.8rem] font-semibold uppercase tracking-[0.06em] text-faint">Statuses: always a word and a doodle</div>
                <div className="flex flex-wrap gap-2">
                  {(["in_review", "queued", "printing", "partly_printed", "done", "rejected", "withdrawn"] as JobStatus[]).map((s) => (
                    <JobBadge key={s} status={s} />
                  ))}
                  <PlateBadge status="failed" />
                </div>
              </div>
            </div>
          </Card>
        </Block>

        <Block title="Icons" note="Marker doodles on a 24 px square, in the text colour">
          <Card className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-1 p-4">
            {ICON_NAMES.map((n) => (
              <div key={n} className="wiggle-on-hover flex flex-col items-center gap-1.5 rounded-[10px_5px_9px_4px/4px_9px_5px_10px] py-2 text-[0.74rem] text-quiet hover:bg-flame-wash hover:text-text">
                <Icon name={n} size={24} className="wiggle text-text" />
                {n}
              </div>
            ))}
          </Card>
          <div className="mt-3 flex flex-wrap items-end gap-5 text-[0.78rem] text-quiet">
            {[12, 18, 24, 36, 48].map((size) => (
              <span key={size} className="flex flex-col items-center gap-1">
                <span className="flex gap-1.5 text-text">
                  <Icon name="nozzle" size={size} />
                  <Icon name="spool" size={size} />
                  <Icon name="check" size={size} />
                </span>
                {size}px
              </span>
            ))}
          </div>
        </Block>

        <Block title="Buttons" note="Main buttons squash when pressed and throw a burst of scribbles">
          <Card className="flex flex-col gap-5 p-6">
            <div className="flex flex-wrap items-center gap-3">
              <Button kind="main" icon="send" size="l">
                Send to queue
              </Button>
              <Button kind="main" icon="plate">
                Add to plate
              </Button>
              <Button icon="download">Download</Button>
              <Button kind="ghost" icon="pencil">
                Edit
              </Button>
              <Button kind="danger" icon="trash">
                Remove
              </Button>
              <Button disabled>Disabled</Button>
              <Button
                kind="main"
                busy={busy ? "Sending" : false}
                onClick={() => {
                  setBusy(true);
                  setTimeout(() => setBusy(false), 1800);
                }}
              >
                Try busy
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button size="s">Small</Button>
              <Button size="m">Medium</Button>
              <Button size="l">Large</Button>
              <IconButton icon="dots" label="More" />
              <IconButton icon="pencil" label="Edit" kind="plain" />
              <IconButton icon="trash" label="Remove" kind="danger" />
              <div className="flex items-center gap-2 bg-night p-2">
                <Button kind="dark" icon="logout" size="s">
                  Log out
                </Button>
              </div>
            </div>
          </Card>
        </Block>

        <Block title="Form fields" note="Colour stays locked until a material is picked">
          <Card className="grid gap-5 p-6 md:grid-cols-2 xl:grid-cols-3">
            <TextField label="Print name" placeholder="Robot arm gripper" hint="What should we call it?" />
            <TextField label="With a problem" defaultValue="x" error="Give it a longer name." />
            <TextField label="Disabled" disabled value="Can't change this" readOnly />
            <Select
              label="Material"
              value={material}
              onChange={(m) => {
                setMaterial(m);
                setColour(null);
              }}
              placeholder="Pick a material"
              options={FILAMENTS.map((f) => ({ value: f.id, label: f.label, hint: f.hint }))}
            />
            <ColourSelect colours={filamentById(material)?.colours ?? null} value={colour} onChange={setColour} />
            <NumberField label="Quantity" value={qty} onChange={setQty} max={50} hint="How many copies" />
            <TextArea label="Note for the admins" optional placeholder="Anything we should know?" />
            <div className="flex flex-col gap-3">
              <span className="text-[0.86rem] font-semibold">Search</span>
              <SearchField value={search} onChange={setSearch} placeholder="Search by print, person or ID" />
            </div>
            <div className="flex flex-col gap-3">
              <span className="text-[0.86rem] font-semibold">Tick boxes and switches</span>
              <Checkbox checked={ticks.a!} onChange={(v) => setTicks((t) => ({ ...t, a: v }))} label="Ticked" showLabel />
              <Checkbox checked={ticks.b!} onChange={(v) => setTicks((t) => ({ ...t, b: v }))} label="Not ticked" showLabel />
              <Checkbox checked="some" onChange={() => {}} label="Some of its parts" showLabel />
              <Switch on={on} onChange={setOn} label="Show my buddy" />
            </div>
          </Card>
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <Tabs
              label="Filter"
              value={tab}
              onChange={setTab}
              items={[
                { value: "review", label: "In review", count: 11 },
                { value: "plate", label: "On a plate", count: 6 },
                { value: "all", label: "All", count: 70 },
              ]}
            />
            <Tabs
              label="Plates"
              size="s"
              value={tab}
              onChange={setTab}
              items={[
                { value: "review", label: "PLA · Black", lead: <Swatch hex="#2b2b2b" size={10} /> },
                { value: "plate", label: "PETG · White", lead: <Swatch hex="#f7f5ee" size={10} /> },
                { value: "all", label: "PLA · Orange", lead: <Swatch hex="#ff8c2b" size={10} /> },
              ]}
            />
          </div>
        </Block>

        <Block title="Statuses, tags and IDs" note="Never colour alone: every badge says its word">
          <Card className="flex flex-col gap-4 p-6">
            <div className="flex flex-wrap gap-2">
              {/* Plated prints read "In queue" too: one badge per word. */}
              {(Object.keys(JOB_LABEL) as JobStatus[])
                .filter((s) => s !== "partly_planned" && s !== "planned")
                .map((s) => (
                  <JobBadge key={s} status={s} />
                ))}
              <WarnTag>1 file rejected</WarnTag>
            </div>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(PLATE_LABEL) as PlateStatus[]).map((s) => (
                <PlateBadge key={s} status={s} />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Tag>3 parts</Tag>
              <Tag tone="flame">You</Tag>
              <Tag tone="link">P-3H7KD</Tag>
              <Tag tone="dark">Admin</Tag>
              <Badge tone="done">Custom</Badge>
              <IdChip code="J-7K3QX" />
              <IdChip code="P-3H7KD-07" />
              <FilamentChip material="PETG" colourName="White" colourHex="#f7f5ee" />
              <FilamentChip material="PLA" colourName="Orange" colourHex="#ff8c2b" />
            </div>
            <div className="flex flex-wrap items-end gap-3">
              {ROWS.slice(0, 4).flatMap((r) => r.parts).map((p) => (
                <PartThumb key={p.id} part={{ id: p.id, title: p.title, pictureUrl: null, colourHex: p.colourHex }} size={64} />
              ))}
              <ThumbStack parts={ROWS[0]!.parts.map((p) => ({ id: p.id, title: p.title, pictureUrl: null, colourHex: p.colourHex }))} size={48} />
            </div>
          </Card>
        </Block>

        <Block title="Progress" note="One marker square per copy, up to 24; printing hatches crawl">
          <Card className="grid gap-5 p-6 md:grid-cols-2">
            <div className="flex flex-col gap-4">
              {COUNT_EXAMPLES.map(([label, c]) => (
                <div key={label} className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
                  <span className="text-[0.86rem] text-quiet">{label}</span>
                  <CopyBlocks counts={c} />
                </div>
              ))}
              <BlocksKey />
            </div>
            <div className="flex flex-col gap-5">
              <PrintProgress counts={{ printed: 3, printing: 1, planned: 0, waiting: 1 }} />
              <div>
                <div className="mb-1.5 flex justify-between text-[0.86rem]">
                  <span className="font-semibold">P-2MK8C on the P2S</span>
                  <span className="tnum font-mono text-quiet">62%</span>
                </div>
                <PercentBar percent={62} />
              </div>
              <div className="flex flex-col gap-2">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-5 w-1/2" />
              </div>
            </div>
          </Card>
        </Block>

        <Block title="Stats">
          <Stats>
            <StatTile label="Prints in the queue" value={23} hint="11 waiting for a plate" tone="flame" icon={<PixelIcon name="queue" size={18} />} />
            <StatTile label="Parts waiting" value={64} hint="copies not on a plate yet" tone="plan" icon={<PixelIcon name="cube" size={18} />} />
            <StatTile label="Printing now" value={2} hint="on 2 printers" tone="run" icon={<PixelIcon name="printer" size={18} />} />
            <StatTile label="Done this week" value={41} hint="parts printed" tone="done" icon={<PixelIcon name="check" size={18} />} />
          </Stats>
        </Block>

        <Block title="Queue rows" note="Only place, ID and name. Your own rows are marked.">
          <Card className="divide-y divide-rule/70">
            {[
              [1, "J-9WQ1Z", "Phone stand v3", false],
              [2, "J-7K3QX", "Robot arm gripper", true],
              [3, "J-4RT2M", "Desk cable clips", false],
            ].map(([place, code, title, mine]) => (
              <div key={code as string} className={`flex items-center gap-4 px-4 py-3 ${mine ? "bg-flame-wash/50" : ""}`}>
                <span className="w-10 font-hand text-[1.4rem] text-quiet tnum">{String(place).padStart(2, "0")}</span>
                <IdChip code={code as string} />
                <span className="flex-1 font-semibold">{title as string}</span>
                {mine && (
                  <span className="flex items-center gap-2">
                    <Tag tone="flame">You</Tag>
                    <Creature seed={me.avatar} size={24} still />
                  </span>
                )}
              </div>
            ))}
          </Card>
        </Block>

        <Block title="Table" note="Tick a row to pick all its parts; open it to pick some">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <SearchField value={search} onChange={setSearch} placeholder="Search by print, person or ID" className="w-[22rem] max-w-full" />
            <Tabs
              label="Status"
              value={tab}
              onChange={setTab}
              items={[
                { value: "review", label: "In review", count: 11 },
                { value: "plate", label: "On a plate", count: 6 },
                { value: "all", label: "All", count: 70 },
              ]}
            />
          </div>
          <DataTable
            caption="All prints"
            rows={ROWS}
            rowKey={(r) => r.code}
            columns={columns}
            sort={sort}
            onSort={setSort}
            active={drawer?.code}
            onRowClick={setDrawer}
            open={open}
            onOpenToggle={(k) =>
              setOpen((s) => {
                const out = new Set(s);
                if (!out.delete(k)) out.add(k);
                return out;
              })
            }
            select={{
              checked: jobChecked,
              label: (r) => `Pick ${r.title}`,
              onToggle: (r, next) => setParts(r.parts.map((p) => p.id), next),
              all,
              onAll: (next) => setParts(ROWS.flatMap((r) => r.parts.map((p) => p.id)), next),
            }}
            subRows={(r) =>
              r.parts.map((p) => ({
                key: p.id,
                checked: picked.has(p.id),
                label: `Pick ${p.title}`,
                onToggle: (next) => setParts([p.id], next),
                cells: {
                  thumb: <PartThumb part={{ id: p.id, title: p.title, pictureUrl: null, colourHex: p.colourHex }} size={32} />,
                  code: <IdChip code={`${r.code}-${p.n}`} />,
                  title: <span className="whitespace-nowrap text-quiet">{p.title}</span>,
                  copies: <span className="tnum">{p.quantity}</span>,
                  filament: <FilamentChip material={p.material} colourName={p.colourName} colourHex={p.colourHex} />,
                  status: <CopyBlocks counts={p.counts} size="s" className="max-w-[8rem]" />,
                },
              }))
            }
          />
          <Pager page={kitPage} pages={20} total={986} onPage={setKitPage} />
          <Pager page={2} pages={3} total={120} onPage={() => {}} summary="51–100 of 120 prints" />
          <SelectionBar
            count={picked.size}
            summary={
              <span>
                parts from <b>{pickedJobs}</b> prints
              </span>
            }
            onClear={() => setPicked(new Set())}
          >
            <Button kind="main" size="s" icon="plate">
              Add to plate
            </Button>
          </SelectionBar>
        </Block>

        <Block title="Motion" note="Everything here stops under reduced motion">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Card className="flex flex-col gap-3 p-5">
              <h3 className="text-[0.95rem] font-bold">Boiling lines</h3>
              <p className="text-[0.86rem] text-quiet">
                Drawings jitter like an animated sketch: <span className="font-mono text-[0.8rem]">filter: WOBBLE_URL</span>. Never on text or controls.
              </p>
              <div className="squared px flex items-center justify-around gap-4 bg-well py-4 [--px-c:var(--color-rule)]">
                {[false, true].map((boil) => (
                  <figure key={String(boil)} className="m-0 flex flex-col items-center gap-1.5 text-[0.76rem] text-quiet">
                    <svg viewBox="0 0 64 64" width={84} height={84} fill="none" stroke="var(--color-ink)" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" style={boil ? { filter: WOBBLE_URL } : undefined}>
                      <path d="M32 6Q55 6.5 56 30Q55.5 55 32 56Q8.5 55.5 8 31Q8.5 6.5 32 6Z" fill="var(--color-marker-yellow)" />
                      <path d="M32 22Q40.5 22.2 40.6 31Q40.4 39.6 32 39.8Q23.6 39.6 23.4 31Q23.6 22.2 32 22Z" fill="var(--color-card)" />
                      <path d="M32 13Q47 13.5 48.5 29M15.5 33Q17 48.5 32 49" />
                    </svg>
                    {boil ? "Boiling" : "Still"}
                  </figure>
                ))}
              </div>
            </Card>
            <Card className="flex flex-col gap-3 p-5">
              <h3 className="text-[0.95rem] font-bold">Scribble burst</h3>
              <p className="text-[0.86rem] text-quiet">Main buttons and sent prints throw stars, squiggles and dots in the marker colours.</p>
              <div className="flex flex-1 items-center justify-center gap-3 py-2">
                <Button kind="main" icon="sparkle" size="l">
                  Press me
                </Button>
                <Button
                  icon="star"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    burst(r.left + r.width / 2, r.top + r.height / 2, { count: 16, spread: 80 });
                  }}
                >
                  Big burst
                </Button>
              </div>
            </Card>
            <Card className="flex flex-col gap-3 p-5">
              <h3 className="text-[0.95rem] font-bold">Stickers slap on</h3>
              <p className="text-[0.86rem] text-quiet">When a status changes, its sticker is slapped onto the page again.</p>
              <div className="flex flex-1 items-center justify-center gap-4 py-2">
                <span className="grid min-w-[9rem] place-items-center">
                  <JobBadge status={STATUS_RUN[statusAt % STATUS_RUN.length]!} />
                </span>
                <Button size="s" icon="refresh" onClick={() => setStatusAt((n) => n + 1)}>
                  Next status
                </Button>
              </div>
            </Card>
            <Card className="flex flex-col gap-3 p-5 xl:col-span-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[0.95rem] font-bold">Page titles get a marker line</h3>
                <Button size="s" icon="refresh" onClick={() => setTitleRun((n) => n + 1)}>
                  Draw it again
                </Button>
              </div>
              <div key={titleRun} className="ground px -mb-2 px-5 pt-5 [--px-c:var(--color-rule)]">
                <PageHeader title="Plates" lead="The marker line draws itself in under the title when the page opens." />
              </div>
            </Card>
            <Card className="flex flex-col gap-3 p-5">
              <h3 className="text-[0.95rem] font-bold">Ticks are drawn on</h3>
              <p className="text-[0.86rem] text-quiet">The pen stroke draws the tick in, a little too big for its box. The nav draws a line under the page you are on.</p>
              <div className="flex flex-1 items-center gap-5 py-2">
                <Checkbox checked={tickDemo} onChange={setTickDemo} label="Tick me" showLabel />
                <PercentBar percent={tickDemo ? 72 : 28} className="flex-1" />
              </div>
            </Card>
          </div>
        </Block>

        <Block title="Right-click menus" note="Right-click, long-press on a phone, or focus and press Shift F10. Hold Shift for the browser's own menu.">
          <MenuSample />
        </Block>

        <Block title="Drawer, dialog and toasts">
          <Card className="flex flex-wrap gap-3 p-6">
            <Button onClick={() => setDrawer(ROWS[1]!)}>Open a drawer</Button>
            <Button onClick={() => setDialog(true)}>Open a dialog</Button>
            <Button onClick={() => toast.say("J-7K3QX is in the queue. You're 4th.")}>Good toast</Button>
            <Button onClick={() => toast.oops(new Error("That file is over the 200 MB limit."))}>Bad toast</Button>
            <Button onClick={() => toast.note("P-3H7KD is being sliced.")}>Plain toast</Button>
            <Button onClick={() => cheerBuddy()}>Buddy: cheer</Button>
            <Button onClick={() => sadBuddy()}>Buddy: sad</Button>
          </Card>
        </Block>

        <Block title="Send dialog" note="Made-up printers: spools by nozzle, and why some cannot be used">
          <SendSamples />
        </Block>

        <Block title="Creatures" note="Made from each person's ID. Click a pose.">
          <div className="mb-3 flex flex-wrap gap-2">
            {POSES.map((p) => (
              <Button key={p} size="s" kind={p === pose ? "main" : "plain"} onClick={() => setPose(p)}>
                {p}
              </Button>
            ))}
          </div>
          <Card className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2 p-4">
            {SEEDS.map((s) => {
              const g = genomeOf(s);
              return (
                <div key={s} className="flex flex-col items-center gap-1 py-3 text-center">
                  <Creature seed={s} size={72} pose={pose} />
                  <span className="text-[0.86rem] font-semibold">{g.name}</span>
                  <span className="font-mono text-[0.72rem] text-faint">{s}</span>
                </div>
              );
            })}
          </Card>
          <div className="mt-4 flex flex-wrap items-end gap-5 bg-night p-5">
            {BODY_NAMES.map((b) => {
              const g = withBody(genomeOf(me.id), b);
              return (
                <div key={b} className="flex flex-col items-center gap-1 text-[0.74rem] text-on-night-quiet">
                  <Sprite grid={framesOf(g).idle0} palette={paletteOf(g)} size={48} />
                  {b}
                </div>
              );
            })}
          </div>
          <div className="mt-4 flex items-end gap-4">
            {[24, 32, 48, 72, 96].map((s) => (
              <div key={s} className="flex flex-col items-center gap-1 text-[0.74rem] text-quiet">
                <Creature seed={me.avatar} size={s} />
                {s}px
              </div>
            ))}
          </div>
        </Block>

        <PrinterDrawings />

        <Block title="Background drawings" note="Soft on the page, light on the sidebar">
          <div className="grid gap-4 lg:grid-cols-2">
            {SCENES.map((s) => (
              <div key={s} className="flex flex-col gap-1.5">
                <span className="text-[0.84rem] font-semibold text-quiet">{s}</span>
                <div className="px ground relative isolate h-[170px] overflow-hidden">
                  <Backdrop scene={s} scale={1.5} />
                </div>
              </div>
            ))}
            <div className="flex flex-col gap-1.5">
              <span className="text-[0.84rem] font-semibold text-quiet">signin · night</span>
              <div className="relative isolate h-[170px] overflow-hidden bg-night">
                <Backdrop scene="signin" tone="night" scale={1.5} />
              </div>
            </div>
          </div>
        </Block>

        <Block title="Empty and waiting states">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Card className="p-6">
              <EmptyState art="queue-empty" title="The queue is empty">
                Nothing waiting. Send a print and it starts right away.
              </EmptyState>
            </Card>
            <Card className="p-6">
              <EmptyState art="no-results" title="No prints match">
                Try another name, or clear the filters.
              </EmptyState>
            </Card>
            <Card className="p-6">
              <EmptyState art="no-prints" title="No prints yet" action={<Button kind="main" icon="upload">Add a file</Button>}>
                Your prints show up here once you send one.
              </EmptyState>
            </Card>
            <Card className="p-6">
              <EmptyState art="error" title="Pretty Print is not answering">
                Give it a moment, then reload.
              </EmptyState>
            </Card>
            <Card className="p-6">
              <EmptyState art="loading" title="Loading the queue" />
            </Card>
          </div>
        </Block>
      </Page>

      <Drawer
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        title={drawer?.title ?? ""}
        kicker={
          drawer && (
            <>
              <IdChip code={drawer.code} />
              <JobBadge status={drawer.status} size="s" />
            </>
          )
        }
        footer={
          <>
            <Button kind="danger" icon="x">
              Reject print
            </Button>
            <Button kind="main" icon="plate">
              Add to plate
            </Button>
          </>
        }
      >
        {drawer && (
          <div className="flex flex-col gap-6">
            <div className="flex items-center gap-3">
              <Creature seed={drawer.owner.avatar} size={48} />
              <div>
                <div className="font-semibold">{drawer.owner.name}</div>
                <div className="text-[0.86rem] text-quiet">sent {drawer.submitted}</div>
              </div>
            </div>
            {drawer.parts.map((p) => (
              <Card key={p.id} className="flex gap-4 p-4">
                <PartThumb part={{ id: p.id, title: p.title, pictureUrl: null, colourHex: p.colourHex }} size={96} />
                <dl className="grid flex-1 grid-cols-2 gap-3">
                  <Fact label="File">{p.title}</Fact>
                  <Fact label="Copies">{p.quantity}</Fact>
                  <Fact label="Filament">
                    <FilamentChip material={p.material} colourName={p.colourName} colourHex={p.colourHex} />
                  </Fact>
                  <Fact label="Progress">
                    <PrintProgress counts={p.counts} />
                  </Fact>
                </dl>
              </Card>
            ))}
          </div>
        )}
      </Drawer>

      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title="Reject this print?"
        footer={
          <>
            <Button onClick={() => setDialog(false)}>Keep it</Button>
            <Button kind="danger" icon="x" onClick={() => setDialog(false)}>
              Reject print
            </Button>
          </>
        }
      >
        <p className="mb-4 text-quiet">It will not be printed. Its owner sees your reason if you give one.</p>
        <TextArea label="Why it can't be printed" optional placeholder="The walls are too thin to print. Make them at least 1.2 mm." />
      </Dialog>
    </AppShell>
  );
}
