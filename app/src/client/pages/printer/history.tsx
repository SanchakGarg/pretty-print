import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";

import { useMe } from "@client/lib/api";
import { useCloudSignIn, useCloudSignOut, useHistory, useImportHistory, useImportInfo } from "@client/lib/history";
import { Button } from "@client/ui/button";
import { DataTable } from "@client/ui/data-table";
import { TextField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { EmptyState } from "@client/ui/scene";
import { Select } from "@client/ui/select";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import type { CloudAccount, ImportResult, RunView } from "@shared/history";

import { RunDrawer } from "../history/run-drawer";
import { historyColumns } from "../history/table";
import { rangeLine } from "../history/words";

const NO_ROWS: RunView[] = [];

/** Words for what an import did. */
function importWords(name: string, r: ImportResult) {
  const back = r.oldest ? `, going back to ${new Date(r.oldest).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}` : "";
  if (!r.added) return r.skipped ? `Nothing new: all ${r.skipped} earlier prints on ${name} were already here.` : `${name} had no earlier prints to bring in.`;
  return `Added ${r.added} earlier print${r.added === 1 ? "" : "s"} on ${name}${back}.${r.skipped ? ` ${r.skipped} were already here.` : ""}`;
}

/**
 * The end of a printer's page (admins): its prints, newest first, and a button
 * to bring in the ones it made before Pretty Print was watching.
 */
export function PrinterHistory({ printer }: { printer: PrinterView }) {
  const { data: me } = useMe();
  if (me?.role !== "admin") return null;
  return <History printer={printer} />;
}

function History({ printer }: { printer: PrinterView }) {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const history = useHistory({ printer: printer.code, page });
  const rows = history.data?.runs ?? NO_ROWS;
  const pageSize = history.data?.pageSize ?? 50;
  const pages = history.data ? Math.max(1, Math.ceil(history.data.total / pageSize)) : 1;
  // The printer column says the same thing on every row here.
  const columns = useMemo(() => historyColumns(Date.now()).filter((c) => c.key !== "printer"), [history.dataUpdatedAt]);

  const openRun = (run: RunView) => {
    if (run.source === "portal" && run.plateCode) navigate(`/plates/${encodeURIComponent(run.plateCode)}`);
    else setOpen(run.id);
  };

  return (
    <section aria-label="History" className="mt-10 flex flex-col gap-4 border-t-2 border-ink/80 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h2 className="m-0 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">History</h2>
          <span className="tnum text-[0.84rem] text-quiet">{history.data ? history.data.total : ""}</span>
          <Link to={`/history?printer=${encodeURIComponent(printer.code)}`} className="text-[0.86rem]">
            See it with filters and charts
          </Link>
        </div>
        <EarlierHistory printer={printer} />
      </div>

      <div className={`transition-opacity ${history.isPlaceholderData ? "opacity-60" : ""}`}>
        <DataTable
          caption={`Print history of ${printer.name}`}
          minWidth="50rem"
          rows={rows}
          rowKey={(r) => r.id}
          columns={columns}
          loading={history.isPending}
          active={open}
          onRowClick={openRun}
          empty={
            <EmptyState art="queue-empty" title="No prints yet" size="s">
              Prints on {printer.name} show up here, sent from the portal or started on the printer.
            </EmptyState>
          }
        />
        {history.data && rows.length > 0 && (
          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="tnum text-[0.86rem] text-quiet">{rangeLine(history.data.page, pageSize, history.data.total)}</p>
            {pages > 1 && (
              <div className="flex gap-2">
                <Button size="s" icon="left" onClick={() => setPage((p) => p - 1)} disabled={page <= 1}>
                  Back
                </Button>
                <Button size="s" trail="right" onClick={() => setPage((p) => p + 1)} disabled={page >= pages}>
                  Next
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <RunDrawer id={open} seed={rows.find((r) => r.id === open)} onClose={() => setOpen(null)} />
    </section>
  );
}

/** "Get earlier history": from the printer (Klipper), from Bambu's cloud (Bambu), or a word on why not (Prusa). */
function EarlierHistory({ printer }: { printer: PrinterView }) {
  const toast = useToast();
  const info = useImportInfo(printer.code);
  const run = useImportHistory();
  const [signingIn, setSigningIn] = useState(false);
  const [managing, setManaging] = useState(false);

  const go = () =>
    run.mutate(printer.code, {
      onSuccess: (r) => toast.say(importWords(printer.name, r)),
      onError: (e) => toast.oops(e),
    });

  if (!info.data) return null;
  const { kind, cloud, imported } = info.data;
  const already = imported ? <span className="tnum text-[0.84rem] text-quiet">{imported} brought in so far</span> : null;

  if (kind === null)
    return <p className="m-0 max-w-[26rem] text-[0.86rem] leading-snug text-quiet">{printer.name} keeps no print history of its own, so there is nothing earlier to bring in. Every print from now on is recorded.</p>;

  if (kind === "moonraker")
    return (
      <div className="flex flex-wrap items-center gap-3">
        {already}
        <Button size="s" icon="refresh" busy={run.isPending && "Reading the printer"} onClick={go} disabled={printer.live?.connection !== "online"}>
          Get earlier history
        </Button>
      </div>
    );

  const working = cloud.filter((a) => !a.stale);
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      {already}
      {cloud.length ? (
        <>
          <span className="text-[0.84rem] text-quiet">
            Bambu Cloud: {cloud[0].email}
            {cloud[0].stale && " (sign-in ran out)"}
            {cloud.length > 1 && ` and ${cloud.length - 1} more`}{" "}
            <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-link underline" onClick={() => setManaging(true)}>
              switch or disconnect
            </button>
          </span>
          {working.length ? (
            <Button size="s" icon="refresh" busy={run.isPending && "Asking Bambu Cloud"} onClick={go}>
              Get earlier history
            </Button>
          ) : (
            <Button size="s" icon="refresh" onClick={() => setSigningIn(true)}>
              Sign in again
            </Button>
          )}
        </>
      ) : (
        <Button size="s" icon="refresh" onClick={() => setSigningIn(true)}>
          Get earlier history from Bambu Cloud
        </Button>
      )}
      <CloudAccounts
        open={managing}
        accounts={cloud}
        onClose={() => setManaging(false)}
        onAdd={() => {
          setManaging(false);
          setSigningIn(true);
        }}
      />
      <CloudSignIn
        printer={printer}
        open={signingIn}
        onClose={() => setSigningIn(false)}
        onSignedIn={() => {
          setSigningIn(false);
          go();
        }}
      />
    </div>
  );
}

/** The saved Bambu accounts: sign in again, add another, or disconnect one. */
function CloudAccounts({ open, accounts, onClose, onAdd }: { open: boolean; accounts: CloudAccount[]; onClose: () => void; onAdd: () => void }) {
  const toast = useToast();
  const signOut = useCloudSignOut();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Bambu Cloud accounts"
      footer={
        <>
          <Button onClick={onClose}>Done</Button>
          <Button kind="main" onClick={onAdd}>
            Sign in with another account
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 text-[0.92rem] leading-snug text-quiet">
          Every Bambu printer here uses these. Getting a printer's earlier history picks the account it is on, so add one for each account your printers were set up with.
        </p>
        {accounts.length === 0 && <p className="m-0">No account is signed in.</p>}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-3">
              <span className="min-w-0 break-all">
                {a.email}
                <span className="ml-2 text-[0.84rem] text-quiet">{a.stale ? "sign-in ran out" : "signed in"}</span>
              </span>
              <span className="flex gap-2">
                {a.stale && (
                  <Button size="s" onClick={onAdd}>
                    Sign in again
                  </Button>
                )}
                <Button
                  size="s"
                  busy={signOut.isPending && signOut.variables === a.id && "Disconnecting"}
                  onClick={() => signOut.mutate(a.id, { onSuccess: () => toast.say(`Disconnected ${a.email}.`), onError: (e) => toast.oops(e) })}
                >
                  Disconnect
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

/** Email and password, then the code Bambu emails. The password is not kept; the sign-in is, for every Bambu printer, until disconnected. */
function CloudSignIn({ printer, open, onClose, onSignedIn }: { printer: PrinterView; open: boolean; onClose: () => void; onSignedIn: () => void }) {
  const signIn = useCloudSignIn();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [region, setRegion] = useState<"global" | "china">("global");
  const [step, setStep] = useState<"password" | "code" | "two-factor">("password");

  useEffect(() => {
    if (!open) {
      setPassword("");
      setCode("");
      setStep("password");
      signIn.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    signIn.mutate(step === "code" ? { email, code, region } : { email, password, region }, {
      onSuccess: (s) => {
        if (s.state === "signed-in") onSignedIn();
        else setStep(s.state === "code-sent" ? "code" : "two-factor");
      },
    });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Sign in to Bambu Cloud"
      footer={
        step === "two-factor" ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button kind="main" type="submit" form="bambu-cloud" busy={signIn.isPending && "Signing in"}>
              {step === "code" ? "Sign in" : "Next"}
            </Button>
          </>
        )
      }
    >
      {step === "two-factor" ? (
        <p className="m-0 leading-snug">This account signs in with an authenticator app, which Pretty Print can not do yet. Turn it off in Bambu's account settings to bring the history in, then turn it back on.</p>
      ) : (
        <form id="bambu-cloud" onSubmit={submit} className="flex flex-col gap-4">
          <p className="m-0 text-[0.92rem] leading-snug text-quiet">
            Use the Bambu account {printer.name} was used with. The password is not kept, but the sign-in is, and every Bambu printer here can use it. Disconnect it any time.
          </p>
          {step === "password" ? (
            <>
              <TextField label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
              <TextField label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              <Select
                label="Region"
                value={region}
                onChange={setRegion}
                options={[
                  { value: "global", label: "Global (bambulab.com)" },
                  { value: "china", label: "China (bambulab.cn)" },
                ]}
              />
            </>
          ) : (
            <TextField
              label="Code from Bambu's email"
              hint={`Bambu emailed a code to ${email}.`}
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
          {signIn.error && <p className="m-0 text-[0.9rem] text-fail-deep">{signIn.error.message}</p>}
        </form>
      )}
    </Dialog>
  );
}
