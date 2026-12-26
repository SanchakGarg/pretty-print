import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import type { Role, RolePerson, RoleRow, RolesView } from "@shared/api";
import { useMe, useRolePeople, useRoles, useSetRole } from "@client/lib/api";
import { IdChip, Tag } from "@client/ui/badge";
import { Button, ButtonLink } from "@client/ui/button";
import { Creature } from "@client/ui/creature";
import { SearchField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { PixelIcon } from "@client/ui/pixel/icons";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Card, PageHeader, Section } from "@client/ui/surface";
import { useToast } from "@client/ui/toast";

import { ROLE_CAN, RoleTag } from "./role-words";

/*
 * Who can do what. Admins and makers, as Zitadel has them (or this
 * database, on the test sign-in), with a way to add someone who has signed
 * in and to take a role away. Everyone else is a member.
 */

type Granted = "admin" | "maker";

const PLURAL: Record<Granted, string> = { admin: "Admins", maker: "Makers" };
const A_ROLE: Record<Role, string> = { admin: "an admin", maker: "a maker", member: "a member" };

/** What is typed, a moment after typing stops. */
function useSettled(value: string, wait = 220) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(t);
  }, [value, wait]);
  return settled;
}

/** Someone's creature in a little round frame. */
function Face({ seed, size = 36 }: { seed: string; size?: number }) {
  const box = size + 8;
  return (
    <span className="grid flex-none place-items-center rounded-full bg-flame-wash shadow-[0_0_0_1.5px_var(--color-ink)]" style={{ width: box, height: box }}>
      <Creature seed={seed} size={size} still />
    </span>
  );
}

/** The key: what each role can do, three stickers in a row. */
function RoleKey() {
  return (
    <ul className="grid gap-3 sm:grid-cols-3">
      {(["member", "maker", "admin"] as const).map((role) => (
        <li key={role} className="px px-card flex flex-col gap-2 p-4">
          <RoleTag role={role} />
          <span className="text-[0.88rem] leading-snug text-quiet">{ROLE_CAN[role]}</span>
        </li>
      ))}
    </ul>
  );
}

/** Where roles are kept, and what that means here. */
function Source({ view }: { view: RolesView }) {
  const openZitadel = view.consoleUrl && (
    <ButtonLink href={view.consoleUrl} target="_blank" size="s" trail="external">
      Open Zitadel
    </ButtonLink>
  );
  if (view.source === "readonly")
    return (
      <div className="px flex flex-wrap items-start gap-3 bg-part-wash p-4 [--px-c:var(--color-part-deep)] [--px-d:3px] [--px-dc:var(--color-part)] [--px-r:10px]">
        <PixelIcon name="warning" size={18} className="mt-0.5 flex-none text-part-deep" />
        <div className="min-w-0 flex-1 text-[0.9rem] text-text">
          <p className="font-semibold">Roles can only be looked at here for now.</p>
          <p className="mt-1 text-quiet">
            To change them from Pretty Print, set <code className="font-mono text-[0.84rem] text-text">ZITADEL_SERVICE_TOKEN</code> on the server (SECURITY.md says how), then reload. Until then, change roles in Zitadel.
          </p>
        </div>
        {openZitadel}
      </div>
    );
  if (view.source === "local")
    return (
      <p className="flex items-start gap-2 text-[0.86rem] text-faint">
        <PixelIcon name="info" size={12} className="mt-[3px] flex-none" />
        This is the test sign-in, so roles are kept here on Pretty Print.
      </p>
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="flex items-start gap-2 text-[0.86rem] text-faint">
        <PixelIcon name="info" size={12} className="mt-[3px] flex-none" />
        Roles live in Zitadel. Changes made here are saved there too.
      </p>
      {openZitadel}
    </div>
  );
}

/** Why a row's Remove is off, if it is. */
function lockedBecause(row: RoleRow, view: RolesView, meId: string | undefined) {
  if (row.role !== "admin") return null;
  if (row.userId && row.userId === meId) return "You can't remove your own admin role";
  if (view.admins.length <= 1) return "There has to be at least one admin";
  return null;
}

function PersonRow({ row, view, meId, onRemove }: { row: RoleRow; view: RolesView; meId: string | undefined; onRemove: () => void }) {
  const locked = lockedBecause(row, view, meId);
  const you = row.userId != null && row.userId === meId;
  return (
    <motion.li layout initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.18 }} className="flex items-center gap-3 px-4 py-3 sm:px-5">
      <Face seed={row.avatar} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-semibold text-text">{row.name}</span>
          {you && <Tag tone="flame">You</Tag>}
        </div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.84rem] text-quiet">
          <span className="min-w-0 truncate">{row.email}</span>
          {row.signedIn && row.code ? <IdChip code={row.code} /> : <span className="italic text-faint">hasn&rsquo;t signed in yet</span>}
        </div>
      </div>
      {view.source !== "readonly" &&
        (locked ? (
          <span title={locked} className="flex-none">
            <Button size="s" kind="danger" disabled>
              Remove
            </Button>
          </span>
        ) : (
          <Button size="s" kind="danger" onClick={onRemove} className="flex-none">
            Remove
          </Button>
        ))}
    </motion.li>
  );
}

/** Find someone who has signed in, and give them this role. */
function AddPerson({ role, onDone }: { role: Granted; onDone: () => void }) {
  const [text, setText] = useState("");
  const q = useSettled(text.trim());
  const people = useRolePeople(q);
  const set = useSetRole();
  const toast = useToast();
  const [adding, setAdding] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Opened to type a name: the box is ready for it.
  useEffect(() => panel.current?.querySelector("input")?.focus(), []);

  const add = (person: RolePerson) => {
    setAdding(person.id);
    set.mutate(
      { key: person.id, role },
      {
        onSuccess: () => {
          toast.say(`${person.name} is ${A_ROLE[role]} now`);
          onDone();
        },
        onError: (error) => toast.oops(error),
        onSettled: () => setAdding(null),
      },
    );
  };

  const list = (people.data ?? []).filter((p) => p.role !== role);

  return (
    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.18 }} className="overflow-hidden">
      <div ref={panel} className="border-t-2 border-dashed border-rule bg-well/60 px-4 py-4 sm:px-5">
        <div className="flex items-center gap-2">
          <SearchField value={text} onChange={setText} placeholder="Name, email or code" label={`Find someone to make ${A_ROLE[role]}`} className="flex-1" />
          <Button kind="ghost" size="s" onClick={onDone}>
            Done
          </Button>
        </div>
        <p className="mt-2 text-[0.8rem] text-faint">Only people who have signed in to Pretty Print show up.</p>
        <div className="mt-3" aria-busy={people.isFetching || undefined}>
          {people.isPending ? (
            <p className="py-3 text-center text-[0.88rem] text-quiet">Looking…</p>
          ) : people.error ? (
            <p className="py-3 text-center text-[0.88rem] text-back-deep">{people.error.message}</p>
          ) : list.length === 0 ? (
            <p className="py-3 text-center text-[0.88rem] text-quiet">{q ? "Nobody by that name has signed in." : "Everyone who has signed in already has this role."}</p>
          ) : (
            <ul className="flex max-h-[18rem] flex-col gap-1 overflow-y-auto">
              {list.map((person) => (
                <li key={person.id}>
                  <button
                    type="button"
                    onClick={() => add(person)}
                    disabled={adding != null}
                    className="swipe flex w-full items-center gap-3 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-2 py-1.5 text-left [--swipe:var(--ui-swipe-soft)] disabled:opacity-60"
                  >
                    <Creature seed={person.avatar} size={32} still className="flex-none" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.92rem] font-semibold text-text">{person.name}</span>
                      <span className="block truncate text-[0.8rem] text-quiet">
                        {person.email} · <span className="font-mono">{person.code}</span>
                      </span>
                    </span>
                    {person.role !== "member" && <RoleTag role={person.role} />}
                    <span className="flex flex-none items-center gap-1 text-[0.84rem] font-semibold text-text">
                      {adding === person.id ? "Adding…" : (
                        <>
                          <PixelIcon name="plus" size={14} />
                          Add
                        </>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </motion.div>
  );
}

function RoleSection({ role, view, meId, onRemove }: { role: Granted; view: RolesView; meId: string | undefined; onRemove: (row: RoleRow) => void }) {
  const rows = role === "admin" ? view.admins : view.makers;
  const [adding, setAdding] = useState(false);
  const canChange = view.source !== "readonly";
  return (
    <Section
      className="mt-8"
      title={
        <span className="flex items-center gap-2">
          {PLURAL[role]}
          <span className="tnum text-[0.86rem] font-semibold text-faint">{rows.length}</span>
        </span>
      }
      aside={
        canChange &&
        !adding && (
          <Button size="s" icon="plus" onClick={() => setAdding(true)}>
            Add a person
          </Button>
        )
      }
    >
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState art="queue-empty" size="s" title={role === "admin" ? "No admins" : "No makers yet"}>
            {role === "maker" ? "Makers slice and print their own plates. Add someone who has signed in." : null}
          </EmptyState>
        ) : (
          <ul className="divide-y-2 divide-dashed divide-rule/70">
            <AnimatePresence initial={false}>
              {rows.map((row) => (
                <PersonRow key={row.key} row={row} view={view} meId={meId} onRemove={() => onRemove(row)} />
              ))}
            </AnimatePresence>
          </ul>
        )}
        <AnimatePresence initial={false}>{adding && <AddPerson key="add" role={role} onDone={() => setAdding(false)} />}</AnimatePresence>
      </Card>
    </Section>
  );
}

export default function Roles() {
  const roles = useRoles();
  const { data: me } = useMe();
  const set = useSetRole();
  const toast = useToast();
  const [removing, setRemoving] = useState<RoleRow | null>(null);

  const remove = () => {
    if (!removing) return;
    const row = removing;
    set.mutate(
      { key: row.key, role: "member" },
      {
        onSuccess: () => {
          toast.say(`${row.name} is a member now`);
          setRemoving(null);
        },
        onError: (error) => {
          toast.oops(error);
          setRemoving(null);
        },
      },
    );
  };

  return (
    <div>
      <PageHeader title="Roles" lead="Who can do what on Pretty Print. Everyone who signs in starts as a member." />

      {roles.isPending ? (
        <Card className="p-6">
          <EmptyState art="loading" title="Looking up roles" />
        </Card>
      ) : roles.error ? (
        <Card className="p-6">
          <EmptyState
            art="error"
            title="Roles did not load"
            action={
              <Button icon="refresh" onClick={() => void roles.refetch()} busy={roles.isFetching && "Trying"}>
                Try again
              </Button>
            }
          >
            {roles.error.message}
          </EmptyState>
        </Card>
      ) : (
        <>
          <RoleKey />
          <div className="mt-4">
            <Source view={roles.data} />
          </div>
          <RoleSection role="admin" view={roles.data} meId={me?.id} onRemove={setRemoving} />
          <RoleSection role="maker" view={roles.data} meId={me?.id} onRemove={setRemoving} />
        </>
      )}

      <Dialog
        open={removing != null}
        onClose={() => !set.isPending && setRemoving(null)}
        title={removing ? `Remove ${removing.name}?` : ""}
        footer={
          <>
            <Button kind="ghost" onClick={() => setRemoving(null)} disabled={set.isPending}>
              Keep
            </Button>
            <Button kind="danger" icon="x" onClick={remove} busy={set.isPending && "Removing"}>
              Remove
            </Button>
          </>
        }
      >
        {removing && (
          <div className="flex items-center gap-4">
            <Face seed={removing.avatar} size={48} />
            <p className="text-[0.95rem] text-quiet">
              {removing.name} goes back to being a member: {removing.role === "admin" ? "no more reviewing, printers or roles." : "their prints go to review again."}
            </p>
          </div>
        )}
      </Dialog>
    </div>
  );
}
