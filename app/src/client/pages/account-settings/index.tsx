import { useCallback, useEffect, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";

import type { Me } from "@shared/api";
import { Tag } from "@client/ui/badge";
import { isContextMenuOpen } from "@client/ui/context-menu";
import { Creature } from "@client/ui/creature";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Logo } from "@client/ui/pixel/logo";
import { WobbleFilter } from "@client/ui/wobble";

/*
 * Settings: a page of its own over the whole screen, like GitHub's or
 * Discord's. A bar along the top with the way back, the tabs down the left
 * (a row along the top on phones) and the tab on the right. The page you
 * came from rides along in the location's state, so Back (and Esc) return
 * you there, whichever tabs you visit on the way.
 */

type Tab = { to: string; label: string; icon: IconName };

const YOU: Tab[] = [{ to: "/settings/profile", label: "Profile", icon: "user" }];
const ADMIN: Tab[] = [{ to: "/settings/roles", label: "Roles", icon: "lock" }];

type Came = { from?: string } | null;

/** The page to go back to: where Settings was opened from, or Print. */
function useBack() {
  const where = useLocation();
  const navigate = useNavigate();
  const from = (where.state as Came)?.from;
  const to = from && from.startsWith("/") && !from.startsWith("/settings") ? from : "/";
  return useCallback(() => void navigate(to), [navigate, to]);
}

/** Esc goes back, unless something else on the page wants it first. */
function useEscBack(back: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isContextMenuOpen()) return;
      // A box or a sheet is open (the theme picker, a dialog on its way out): Esc is theirs.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      // Esc in a search box clears it.
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable='true']") || t.isContentEditable)) return;
      back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [back]);
}

/** The "Admin" heading in the tabs, drawn like the sidebar's. */
function AdminHeading() {
  return (
    <div className="flex items-center gap-2 font-hand text-[0.9rem] text-quiet max-md:hidden md:mb-1 md:mt-5 md:px-3">
      Admin
      <svg aria-hidden viewBox="0 0 60 8" preserveAspectRatio="none" className="h-2 flex-1 text-text/25" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
        <path d="M2 4.5Q12 2 22 4.2T42 4Q52 2.6 58 4.4" />
      </svg>
    </div>
  );
}

/** A short squiggle between the tab groups when they sit in a row (phones). */
function RowBreak() {
  return (
    <svg aria-hidden viewBox="0 0 8 24" className="mx-1 h-6 w-2 flex-none self-center text-text/25 md:hidden" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
      <path d="M4 2Q6.5 7 4 12T4.4 22" />
    </svg>
  );
}

function TabLink({ tab }: { tab: Tab }) {
  const where = useLocation();
  return (
    <NavLink
      to={tab.to}
      // Keep the page we came from, so Back still finds it.
      state={where.state}
      replace
      className={({ isActive }) =>
        `wiggle-on-hover relative flex h-10 flex-none items-center gap-2.5 whitespace-nowrap px-3 text-[0.93rem] font-semibold transition-colors md:gap-3 ${
          isActive
            ? "px bg-card text-text [--px-c:var(--color-ink)] [--px-d:3px] [--px-dc:var(--color-drop)] [--px-r:9px]"
            : "swipe rounded-[9px_4px_8px_5px/5px_8px_4px_9px] text-quiet [--swipe:var(--ui-swipe-soft)] hover:text-text"
        }`
      }
    >
      {({ isActive }) => (
        <>
          <PixelIcon name={tab.icon} size={18} className={`wiggle ${isActive ? "text-text" : ""}`} />
          <span className="relative inline-block">
            {tab.label}
            {isActive && (
              <svg aria-hidden viewBox="0 0 100 10" preserveAspectRatio="none" className="pointer-events-none absolute -bottom-[5px] left-[-2px] h-[7px] w-[calc(100%+4px)] overflow-visible">
                <path d="M2 6.5C22 3 40 8 60 5.2S88 3.6 98 6" pathLength={1} fill="none" stroke="var(--color-flame)" strokeWidth={3.4} strokeLinecap="round" className="draw-in" style={{ ["--draw-time" as string]: "520ms", ["--draw-delay" as string]: "80ms" }} />
              </svg>
            )}
          </span>
        </>
      )}
    </NavLink>
  );
}

/** Who these settings belong to, at the head of the tabs on wide screens. */
function WhoseSettings({ me }: { me: Me }) {
  return (
    <div className="mb-4 flex items-center gap-3 px-1 max-md:hidden">
      <span className="grid size-11 flex-none place-items-center rounded-full bg-flame-wash shadow-[0_0_0_2px_var(--color-ink),2px_2px_0_2px_var(--color-drop)]">
        <Creature seed={me.avatar} size={36} still />
      </span>
      <div className="min-w-0">
        <div className="truncate text-[0.92rem] font-semibold text-text">{me.name}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[0.78rem] text-quiet">
          {me.role === "admin" ? <Tag tone="flame">Admin</Tag> : me.role === "maker" ? <Tag tone="dark">Maker</Tag> : <span>Member</span>}
        </div>
      </div>
    </div>
  );
}

export default function SettingsShell({ me, children }: { me: Me; children: ReactNode }) {
  const back = useBack();
  useEscBack(back);

  return (
    <div className="ground min-h-dvh bg-ground">
      <WobbleFilter />
      {/* The bar: the theme button (ui/theme) is pinned at its right end, so the way back keeps clear of it. */}
      <header className="z-20 flex h-14 items-center gap-3 bg-night pl-4 pr-[3.6rem] shadow-[0_2px_0_0_var(--color-ink),0_5px_0_0_var(--color-flame)] chrome-dark:shadow-[0_3px_0_0_var(--color-flame)] max-sm:sticky max-sm:top-0 sm:h-[60px] sm:pl-5 sm:pr-[10.5rem]">
        <span className="flex min-w-0 items-center gap-2.5">
          <Logo tone="dark" size={26} className="sm:hidden" />
          <Logo tone="dark" withName size={26} className="max-sm:hidden" />
          <svg aria-hidden viewBox="0 0 8 24" className="h-6 w-2 flex-none text-on-night/30" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
            <path d="M5 2Q2.5 7 4.6 12T3.6 22" />
          </svg>
          <span className="font-hand text-[1.25rem] leading-none text-on-night">Settings</span>
        </span>
        <button
          type="button"
          onClick={back}
          title="Esc"
          className="wiggle-on-hover ml-auto flex min-h-10 flex-none items-center gap-2 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-2.5 text-[0.88rem] font-semibold text-on-night-quiet transition-colors hover:bg-on-night/[0.08] hover:text-on-night"
        >
          <PixelIcon name="left" size={18} className="wiggle" />
          <span className="sm:hidden">Back</span>
          <span className="max-sm:hidden">Back to Pretty Print</span>
        </button>
      </header>

      <div className="mx-auto grid max-w-[68rem] gap-6 px-4 pb-24 pt-5 sm:px-8 sm:pt-8 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-10 lg:px-10">
        <aside className="min-w-0 md:sticky md:top-8 md:self-start">
          <WhoseSettings me={me} />
          <nav aria-label="Settings" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-2 pt-1 [scrollbar-width:none] md:mx-0 md:flex-col md:overflow-visible md:p-0 [&::-webkit-scrollbar]:hidden">
            {YOU.map((tab) => (
              <TabLink key={tab.to} tab={tab} />
            ))}
            {me.role === "admin" && (
              <>
                <RowBreak />
                <AdminHeading />
                {ADMIN.map((tab) => (
                  <TabLink key={tab.to} tab={tab} />
                ))}
              </>
            )}
          </nav>
        </aside>
        <main className="min-w-0">{children}</main>
      </div>
    </div>
  );
}
