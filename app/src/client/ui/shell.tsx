import type { ReactNode } from "react";
import { Link, NavLink, useLocation, useMatch, useNavigate } from "react-router";

import type { Role } from "@shared/api";
import { canSlice } from "@shared/roles";

import { Tag } from "./badge";
import { Button } from "./button";
import { useMenu, type MenuEntry } from "./context-menu";
import { Buddy } from "./creature";
import { Creature } from "./creature";
import { Tip } from "./tabs";
import { PixelIcon, type IconName } from "./pixel/icons";
import { Logo } from "./pixel/logo";
import { Backdrop } from "./scene/backdrop";
import { PageHeader } from "./surface";
import { WobbleFilter } from "./wobble";

/*
 * The frame around every signed-in page: the sidebar on the left (pages at
 * the top, you at the bottom), the dotted page on the right with its
 * background drawing, and your buddy, who wanders and climbs about the page.
 *
 * The sidebar and phone bars are the theme's "chrome": bg-night with
 * on-night text. In most themes that is a sheet of paper in the same world
 * as the page (sketchbook: a cream sheet with an ink edge); in ink night it
 * is the deep navy block. `chrome-dark:` (styles.css) tunes the few things
 * that differ between a light and a dark sidebar.
 */

/** `avatar` is the seed their creature grows from (their UID unless they picked a new one). */
export type ShellUser = { id: string; code: string; name: string; role: Role; avatar: string };
export type Scene = "print" | "queue" | "prints" | "plates" | "printers" | "signin";

type NavItem = { to: string; label: string; icon: IconName; count?: number | null; end?: boolean };

export function navFor(role: ShellUser["role"], counts: { queue?: number | null; review?: number | null } = {}): { everyone: NavItem[]; admin: NavItem[] } {
  return {
    everyone: [
      { to: "/", label: "Print", icon: "nozzle", end: true },
      { to: "/queue", label: "Queue", icon: "queue", count: counts.queue },
      // Makers and admins put their own files on plates, slice and print them.
      ...(canSlice(role) ? [{ to: "/slicer", label: "Slicer", icon: "layers" as const }] : []),
    ],
    admin:
      role === "admin"
        ? [
            { to: "/prints", label: "All prints", icon: "table", count: counts.review },
            { to: "/plates", label: "Plates", icon: "plate" },
            { to: "/printers", label: "Printers", icon: "printer" },
            { to: "/history", label: "History", icon: "clock" },
          ]
        : [],
  };
}

/** A page in the nav, right-clicked: go there here, or in a new tab. */
const navMenu = (item: NavItem): MenuEntry[] => [
  { kind: "link", label: `Open ${item.label}`, icon: item.icon, to: item.to },
  { kind: "link", label: "Open in a new tab", icon: "external", to: item.to, newTab: true },
];

/** The hand-drawn line under the page you are on. It draws itself in. */
function HereLine({ slim }: { slim: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 100 10" preserveAspectRatio="none" className={`pointer-events-none absolute overflow-visible ${slim ? "bottom-[3px] left-1/2 h-[6px] w-7 -translate-x-1/2" : "-bottom-[5px] left-[-2px] h-[7px] w-[calc(100%+4px)]"}`}>
      <path d="M2 6.5C22 3 40 8 60 5.2S88 3.6 98 6" pathLength={1} fill="none" stroke="var(--color-flame)" strokeWidth={slim ? 3.2 : 3.4} strokeLinecap="round" className="draw-in" style={{ ["--draw-time" as string]: "520ms", ["--draw-delay" as string]: "80ms" }} />
    </svg>
  );
}

function Item({ item, slim }: { item: NavItem; slim: boolean }) {
  // Worked out here, not by NavLink: in slim mode a tooltip wraps the link and
  // merges props onto it, which would turn a className function into text.
  const isActive = useMatch({ path: item.to, end: Boolean(item.end) }) != null;
  const menu = useMenu();
  const link = (
    <NavLink
      {...menu.bind(() => navMenu(item), { label: item.label })}
      to={item.to}
      end={item.end}
      className={`swipe wiggle-on-hover relative flex h-10 items-center gap-3 font-semibold transition-colors ${slim ? "justify-center px-0" : "px-3"} ${
        isActive
          ? // The page you are on: a little sheet (outlined on a light sidebar) with a marker line under it.
            "text-on-night [--swipe:var(--color-night-2)] before:shadow-[0_0_0_1.5px_var(--color-ink),2px_2px_0_1.5px_var(--color-drop)] chrome-dark:before:shadow-none"
          : "text-on-night-quiet [--swipe:color-mix(in_oklab,var(--color-flame)_24%,transparent)] hover:text-on-night"
      }`}
    >
      <PixelIcon name={item.icon} size={18} className={`wiggle ${isActive ? "chrome-dark:text-flame" : ""}`} />
      {!slim && (
        <span className="relative flex-1 text-[0.93rem]">
          <span className="relative inline-block">
            {item.label}
            {isActive && <HereLine slim={false} key={item.to} />}
          </span>
        </span>
      )}
      {!slim && item.count != null && item.count > 0 && (
        <span className={`tnum rounded-[6px_3px_6px_4px/4px_6px_3px_6px] px-1.5 py-0.5 font-mono text-[0.72rem] ${isActive ? "bg-flame text-on-marker" : "bg-on-night/10 text-on-night"}`}>{item.count}</span>
      )}
      {slim && isActive && <HereLine slim key={item.to} />}
      {slim && <span className="sr-only">{item.label}</span>}
    </NavLink>
  );
  return slim ? (
    <Tip text={item.label} side="right">
      {link}
    </Tip>
  ) : (
    link
  );
}

/** Where Settings opens, remembering this page so Back and Esc return here. */
function useSettingsLink() {
  const where = useLocation();
  return { to: "/settings/profile", state: { from: where.pathname + where.search } };
}

const GEAR_LOOK = "grid place-items-center rounded-[9px_4px_8px_5px/5px_8px_4px_9px] text-on-night-quiet transition-colors hover:bg-on-night/[0.08] hover:text-on-night wiggle-on-hover";

/** The small gear that opens Settings. */
function GearLink({ className = "", ...rest }: { className?: string } & Record<string, unknown>) {
  const settings = useSettingsLink();
  return (
    // `rest` carries a Tip's hover label onto the link.
    <Link {...rest} to={settings.to} state={settings.state} aria-label="Settings" className={`${GEAR_LOOK} ${className}`}>
      <PixelIcon name="gear" size={18} className="wiggle" />
    </Link>
  );
}

function AccountCard({ me, slim, onLogout }: { me: ShellUser; slim: boolean; onLogout: () => void }) {
  const navigate = useNavigate();
  const settings = useSettingsLink();
  const menu = useMenu().bind(
    () => [
      { label: "Settings", icon: "gear", onSelect: () => void navigate(settings.to, { state: settings.state }) },
      { kind: "copy", label: `Copy ${me.code}`, icon: "copy", text: me.code },
      { kind: "separator" },
      { label: "Log out", icon: "logout", onSelect: onLogout },
    ],
    { label: me.name },
  );
  if (slim) {
    return (
      <div {...menu} className="flex flex-col items-center gap-2 pb-3">
        <Creature seed={me.avatar} size={48} still />
        <Tip text="Settings" side="right">
          <GearLink className="size-10" />
        </Tip>
        <Tip text="Log out" side="right">
          <button type="button" onClick={onLogout} aria-label="Log out" className="grid size-10 place-items-center rounded-[9px_4px_8px_5px/5px_8px_4px_9px] text-on-night-quiet hover:bg-on-night/[0.08] hover:text-on-night">
            <PixelIcon name="logout" size={18} />
          </button>
        </Tip>
      </div>
    );
  }
  return (
    // A card on the sidebar: inked like a sheet on a light sidebar, a soft edge on a dark one.
    <div {...menu} className="px m-3 bg-night-2 p-3 [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-drop)] [--px-r:12px] chrome-dark:[--px-c:color-mix(in_oklab,var(--color-on-night)_28%,var(--color-night-2))] chrome-dark:[--px-dc:rgb(0_0_0/0.25)]">
      <div className="flex items-center gap-3">
        {/* Your creature, as a still profile picture: the buddy itself walks the page. */}
        <span className="px grid size-14 flex-none -rotate-2 place-items-center bg-flame-wash [--px-c:var(--color-ink)] [--px-r:10px] chrome-dark:bg-night-3 chrome-dark:[--px-c:var(--color-flame)]">
          <Creature seed={me.avatar} size={48} still />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <span className="min-w-0 flex-1 truncate font-semibold text-on-night">{me.name}</span>
            <Tip text="Settings">
              <GearLink className="-my-1 -mr-1 size-8 flex-none" />
            </Tip>
          </div>
          <div className="mt-1 flex items-center gap-2 text-[0.78rem] text-on-night-quiet">
            {me.role === "admin" ? <Tag tone="flame">Admin</Tag> : me.role === "maker" ? <Tag tone="dark">Maker</Tag> : <span>Member</span>}
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 border-t-2 border-dashed border-on-night/15 pt-2.5">
        <span className="pl-1 font-mono text-[0.78rem] text-on-night-quiet">{me.code}</span>
        <Button kind="dark" size="s" icon="logout" onClick={onLogout}>
          Log out
        </Button>
      </div>
    </div>
  );
}

/**
 * Where the sidebar meets the page. A light sidebar is a sheet: an ink edge
 * with its hard shadow (EDGE, on the aside) and a wobbly marker line just
 * inside. A dark one keeps only the marker line, astride the edge.
 */
function SideEdge() {
  return (
    <svg aria-hidden viewBox="0 0 6 400" preserveAspectRatio="none" className="pointer-events-none absolute inset-y-0 right-[3px] h-full w-[6px] overflow-visible chrome-dark:-right-[3px]">
      <path d="M3 0C1.4 40 4.6 80 3 120S1.2 200 3.2 250S4.6 340 2.6 400" fill="none" stroke="var(--color-flame)" strokeWidth={3} strokeLinecap="round" />
    </svg>
  );
}

/** The sidebar sheet's edge: an ink line, then its hard shadow on the page. */
const EDGE = "shadow-[2px_0_0_0_var(--color-ink),6px_0_0_0_var(--color-drop)] chrome-dark:shadow-none";

export function AppShell({
  me,
  counts,
  onLogout,
  children,
}: {
  me: ShellUser;
  counts?: { queue?: number | null; review?: number | null };
  onLogout: () => void;
  children: ReactNode;
}) {
  const nav = navFor(me.role, counts);
  const menu = useMenu();
  const sidebar = (slim: boolean) => (
    <div className="flex h-full flex-col">
      <div className={`flex h-16 flex-none items-center ${slim ? "justify-center" : "px-4"}`}>
        <Logo tone="dark" withName={!slim} size={slim ? 32 : 28} />
      </div>
      <nav aria-label="Pages" className={`flex flex-1 flex-col gap-1 overflow-y-auto ${slim ? "px-2" : "px-3"} pt-2`}>
        {nav.everyone.map((item) => (
          <Item key={item.to} item={item} slim={slim} />
        ))}
        {nav.admin.length > 0 && (
          <>
            <div className={`mb-1 mt-5 flex items-center gap-2 font-hand text-[0.9rem] text-on-night-quiet ${slim ? "justify-center" : "px-3"}`}>
              {slim ? (
                <svg aria-hidden viewBox="0 0 24 8" className="h-2 w-6 text-on-night/30" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
                  <path d="M2 5Q6 1.5 10 4.5T18 4Q20.5 2.6 22 3.8" />
                </svg>
              ) : (
                <>
                  Admin
                  <svg aria-hidden viewBox="0 0 60 8" preserveAspectRatio="none" className="h-2 flex-1 text-on-night/25" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
                    <path d="M2 4.5Q12 2 22 4.2T42 4Q52 2.6 58 4.4" />
                  </svg>
                </>
              )}
            </div>
            {nav.admin.map((item) => (
              <Item key={item.to} item={item} slim={slim} />
            ))}
          </>
        )}
      </nav>
      <AccountCard me={me} slim={slim} onLogout={onLogout} />
    </div>
  );

  return (
    <div className="min-h-dvh bg-ground">
      <WobbleFilter />
      {/* Wide screens: full sidebar. Middling: icons only. */}
      <aside className={`fixed inset-y-0 left-0 z-20 hidden w-[248px] bg-night nav:block ${EDGE}`}>
        <SideEdge />
        {sidebar(false)}
      </aside>
      <aside className={`fixed inset-y-0 left-0 z-20 hidden w-[72px] bg-night sm:block nav:hidden ${EDGE}`}>
        <SideEdge />
        {sidebar(true)}
      </aside>

      {/* Phones: a top bar and tabs along the bottom. The theme button (ui/theme) is pinned in the bar's right end, so Log out keeps clear of it. */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 bg-night pl-4 pr-[3.6rem] shadow-[0_2px_0_0_var(--color-ink),0_5px_0_0_var(--color-flame)] chrome-dark:shadow-[0_3px_0_0_var(--color-flame)] sm:hidden">
        <Logo tone="dark" withName size={24} />
        <div className="flex items-center gap-1">
          <GearLink className="size-10" />
          <button type="button" onClick={onLogout} className="flex min-h-10 items-center gap-2 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-1.5 text-[0.84rem] font-semibold text-on-night-quiet hover:text-on-night">
            <Creature seed={me.avatar} size={32} still />
            Log out
          </button>
        </div>
      </header>
      <nav aria-label="Pages" className="fixed inset-x-0 bottom-0 z-20 flex h-16 bg-night shadow-[0_-2px_0_0_var(--color-ink),0_-5px_0_0_var(--color-flame)] chrome-dark:shadow-[0_-3px_0_0_var(--color-flame)] sm:hidden">
        {[...nav.everyone, ...nav.admin].map((item) => (
          <NavLink key={item.to} {...menu.bind(() => navMenu(item), { label: item.label })} to={item.to} end={item.end} className={({ isActive }) => `relative flex flex-1 flex-col items-center justify-center gap-1 text-[0.68rem] font-semibold ${isActive ? "text-on-night" : "text-on-night-quiet"}`}>
            {({ isActive }) => (
              <>
                <PixelIcon name={item.icon} size={18} className={isActive ? "chrome-dark:text-flame" : ""} />
                <span className="relative">
                  {item.label}
                  {isActive && <HereLine slim={false} key={item.to} />}
                </span>
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <main className="ground relative min-h-dvh overflow-x-clip pb-16 sm:ml-[72px] sm:pb-0 nav:ml-[248px]">{children}</main>

      {/* Always about (still under reduced motion). It draws its own playground over the page. */}
      <Buddy seed={me.avatar} />
    </div>
  );
}

/** One page inside the shell: header, content, and its drawing at the foot. */
export function Page({ title, lead, actions, kicker, scene, wide, mono, children }: { title: string; lead?: ReactNode; actions?: ReactNode; kicker?: ReactNode; scene?: Scene; wide?: boolean; /** The title is a code: set it in mono. */ mono?: boolean; children: ReactNode }) {
  return (
    <div className="relative isolate min-h-dvh">
      {scene && <Backdrop scene={scene} />}
      <div className={`mx-auto px-5 pb-[clamp(12rem,26vw,20rem)] pt-8 sm:px-8 lg:px-10 ${wide ? "max-w-[96rem]" : "max-w-[80rem]"}`}>
        <PageHeader title={title} lead={lead} actions={actions} kicker={kicker} mono={mono} />
        {children}
      </div>
    </div>
  );
}
