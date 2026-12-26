/**
 * Every call the screens make to the server, typed against shared/api.ts.
 *
 * Query keys start with the live-update topic they belong to ("jobs",
 * "plates", "printers", "queue", "history"), so one "changed" event refetches all of
 * them. A 401 anywhere sends the browser to /sign-in.
 */
import { keepPreviousData, QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";

import type {
  Account,
  ApiError,
  ArrangeInput,
  ArrangeResult,
  OrientInput,
  OrientResult,
  AvatarInput,
  RoleInput,
  CatalogueModel,
  ControlInput,
  JobPage,
  JobQuery,
  JobUpdate,
  JobView,
  JoinResult,
  Me,
  MeInput,
  AddPartsInput,
  NewJobInput,
  NewPlatesInput,
  NewPrinterInput,
  PartPieces,
  PartRejection,
  PartUpdate,
  PlateDetail,
  PlateUpdate,
  PlateView,
  PrintAgainResult,
  PrinterInput,
  PrinterPatch,
  PrinterView,
  PrintOptions,
  QueueView,
  SendInput,
  SendResult,
  SignInMode,
  SlicingView,
  SplitResult,
  Role,
  RolePerson,
  RolesView,
  Topic,
  Upload,
  Weighed,
} from "@shared/api";
import type { PrinterAction, PrinterControlInput, ToolheadInput } from "@shared/printer-controls";
import { FILAMENTS, filamentsVersion, setFilaments, watchFilaments, type Filament } from "@shared/filaments";
import type { PlateStatus, SettablePlateStatus } from "@shared/status";
import type { TempSample } from "@shared/printer-temps";

export const SIGN_IN_PATH = "/sign-in";

/** A failed request. The message is fit to show; `fields` says which box is wrong (keys like "parts.1.colourName"). */
export class RequestError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields: Record<string, string> = {},
    public detail?: string,
  ) {
    super(message);
  }
}

/** Off to the sign-in page, remembering where we were. Once: several 401s at once go together. */
let leaving = false;
function goSignIn(ranOut = false) {
  if (leaving || typeof window === "undefined" || window.location.pathname === SIGN_IN_PATH) return;
  leaving = true;
  const next = window.location.pathname + window.location.search;
  const query = [next && next !== "/" ? `next=${encodeURIComponent(next)}` : "", ranOut ? "ran-out=1" : ""].filter(Boolean).join("&");
  window.location.assign(`${SIGN_IN_PATH}${query ? `?${query}` : ""}`);
}

/** Tell the Toaster the server is saying "slow down" (reads only: a write's own caller shows its error). */
function tellBusy(message: string) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(BUSY_EVENT, { detail: message }));
}
export const BUSY_EVENT = "pretty-print:busy";

type Init = { method?: string; json?: unknown; body?: BodyInit; signal?: AbortSignal };

export async function request<T>(path: string, init?: Init): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: init?.method ?? "GET",
      signal: init?.signal,
      credentials: "same-origin",
      ...(init?.json !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.json) } : { body: init?.body }),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new RequestError("Could not reach Pretty Print. Check your connection.", 0);
  }
  const data = (await res.json().catch(() => null)) as (T & Partial<ApiError>) | null;
  if (res.status === 401) {
    goSignIn(Boolean(data?.ranOut));
    throw new RequestError(data?.error ?? "Sign in first.", 401);
  }
  if (res.status === 429 && (init?.method ?? "GET") === "GET") tellBusy(data?.error ?? "Too many requests. Wait a moment and try again.");
  if (!res.ok || data === null) throw new RequestError(data?.error ?? "Something broke on our side. Try again.", res.status, data?.fields, data?.detail);
  return data;
}

/** "?a=1&b=x" from the values that are set, or "". */
function search(params: Record<string, string | number | boolean | undefined | null>) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") out.set(key, String(value));
  const text = out.toString();
  return text ? `?${text}` : "";
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      // "Not here" or "not allowed" will not change by asking again.
      retry: (count, error) => count < 2 && !(error instanceof RequestError && error.status >= 400 && error.status < 500),
    },
  },
});

/* ---------- query keys ---------- */

/** `mine`: only plates you made (always so for a maker). */
export type PlateFilter = { status?: PlateStatus; mine?: boolean };

export const keys = {
  me: ["me"] as const,
  filaments: ["filaments"] as const,
  accounts: ["accounts"] as const,
  signInMode: ["sign-in-mode"] as const,
  queue: ["queue"] as const,
  jobs: (query: JobQuery = {}) => ["jobs", "list", query] as const,
  job: (code: string) => ["jobs", "one", code] as const,
  plates: (filter: PlateFilter = {}) => ["plates", "list", filter] as const,
  plate: (code: string) => ["plates", "one", code] as const,
  printers: ["printers"] as const,
  printOptions: ["print-options"] as const,
  catalogue: ["printer-catalogue"] as const,
  roles: ["roles"] as const,
  rolePeople: (q: string) => ["roles", "people", q] as const,
};

/* ---------- live updates ---------- */

/**
 * Listen for changes from the server and refetch what changed. Used once, at
 * the top, when signed in.
 *
 * Browsers allow only 6 open connections to one site over plain http, and
 * each tab's stream and each live camera holds one for good. With a few tabs
 * open, news would queue behind them until a reload. So one tab at a time
 * (whichever holds the lock) keeps the stream open and passes the news on to
 * the others; when it closes, another takes over.
 */
export function useLiveUpdates() {
  const client = useQueryClient();
  useEffect(() => {
    const refetch = (topics: Topic[] | "all") => {
      if (topics === "all") return void client.invalidateQueries();
      for (const topic of topics) {
        void client.invalidateQueries({ queryKey: [topic] });
        // Each printer's card shows the plate on it, or its last one.
        if (topic === "plates") void client.invalidateQueries({ queryKey: keys.printers });
        // A printer's profiles are what the plate builder offers.
        // Roles and avatars changed: who I am, and the roles list.
        if (topic === "users") {
          void client.invalidateQueries({ queryKey: keys.me });
          void client.invalidateQueries({ queryKey: keys.roles });
        }
        if (topic === "profiles") void client.invalidateQueries({ queryKey: keys.printOptions });
      }
    };
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("pretty-print-events");
    if (channel) channel.onmessage = (event: MessageEvent<Topic[] | "all">) => refetch(event.data);
    const tell = (topics: Topic[] | "all") => {
      refetch(topics);
      channel?.postMessage(topics);
    };

    let source: EventSource | null = null;
    const listen = () =>
      new Promise<void>((_resolve, reject) => {
        source = new EventSource("/api/events");
        let opened = false;
        source.addEventListener("hello", () => {
          // Back after a dropped connection (or newly the one listening): anything may have changed.
          if (opened || leading) tell("all");
          opened = true;
          leading = false;
        });
        source.addEventListener("changed", (event) => tell((event as MessageEvent<string>).data.split(",") as Topic[]));
        stop = () => {
          source?.close();
          reject(new Error("closed"));
        };
      });
    let leading = false;
    let stop = () => {};
    const quit = new AbortController();

    if (channel && typeof navigator !== "undefined" && navigator.locks) {
      navigator.locks
        .request("pretty-print-events", { signal: quit.signal }, () => {
          leading = true;
          return listen();
        })
        .catch(() => {});
    } else void listen().catch(() => {});

    return () => {
      quit.abort();
      stop();
      channel?.close();
    };
  }, [client]);
}

/* ---------- signing in, and who ---------- */

/** Who is signed in. Fails with a 401 (and goes to /sign-in) when nobody is. */
export const useMe = (options: { enabled?: boolean } = {}) =>
  useQuery({ queryKey: keys.me, queryFn: () => request<Me>("/me"), staleTime: Infinity, retry: false, enabled: options.enabled });

/**
 * The materials and colours a new print can be made in, from the printers'
 * filament profiles. Fetched once signed in, again when the server says they
 * changed ("filaments"), and poured into the shared live list, so
 * filamentById and colourOf everywhere follow it. Read it with useFilaments.
 */
export function useFilamentSync() {
  const me = useMe();
  const list = useQuery({ queryKey: keys.filaments, queryFn: () => request<Filament[]>("/filaments"), staleTime: Infinity, enabled: me.isSuccess });
  useEffect(() => {
    if (list.data) setFilaments(list.data);
  }, [list.data]);
}

/** The live list of filaments on offer; re-renders when it changes. */
export function useFilaments(): readonly Filament[] {
  useSyncExternalStore(watchFilaments, filamentsVersion);
  return FILAMENTS;
}

/** The test accounts to pick from on the sign-in page. Needs no sign-in. */
export const useAccounts = () => useQuery({ queryKey: keys.accounts, queryFn: () => request<Account[]>("/accounts"), staleTime: 60_000 });

export function useSignIn() {
  const client = useQueryClient();
  return useMutation({
    /** `user` is an account's id or code. */
    mutationFn: (user: string) => request<Me>("/session", { method: "POST", json: { user } }),
    onSuccess: (me) => signedInAs(client, me),
  });
}

/** Which sign-in this install has: the test account list, or Zitadel's login page. Needs no sign-in. */
export const useSignInMode = () =>
  useQuery({ queryKey: keys.signInMode, queryFn: () => request<SignInMode>("/session/mode"), staleTime: Infinity, retry: 2 });

/** Signed in now: forget whatever someone else may have seen, and remember who this is. */
function signedInAs(client: QueryClient, me: Me) {
  client.clear();
  client.setQueryData(keys.me, me);
  leaving = false;
}

export function useSignOut() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => request<{ ok: true; signOutUrl?: string | null }>("/session", { method: "DELETE" }),
    onSettled: (result) => {
      client.clear();
      // With Zitadel, sign out there too, or "Sign in" would let them straight back in; it comes back to the sign-in page.
      if (typeof window !== "undefined") window.location.assign(result?.signOutUrl ?? SIGN_IN_PATH);
    },
  });
}

/** Change your own settings (the buddy that walks around the page). Shows at once. */
export function useUpdateMe() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: MeInput) => request<Me>("/me", { method: "PATCH", json: input }),
    onMutate: async (input) => {
      await client.cancelQueries({ queryKey: keys.me });
      const before = client.getQueryData<Me>(keys.me);
      if (before) client.setQueryData<Me>(keys.me, { ...before, ...input });
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) client.setQueryData(keys.me, context.before);
    },
    onSuccess: (me) => client.setQueryData(keys.me, me),
  });
}

/* ---------- the queue ---------- */

/** Save your avatar, once. The server answers 409 when it is already set. */
export function useSetAvatar() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (seed: string) => request<Me>("/me/avatar", { method: "PUT", json: { seed } satisfies AvatarInput }),
    onSuccess: (me) => client.setQueryData(keys.me, me),
  });
}

/** Admins and makers, as Zitadel (or this database) has them. Admins only. */
export const useRoles = () => useQuery({ queryKey: keys.roles, queryFn: () => request<RolesView>("/roles") });

/** People who can be given a role, by name, email or code. */
export const useRolePeople = (q: string) =>
  useQuery({
    queryKey: keys.rolePeople(q.trim()),
    queryFn: () => request<RolePerson[]>(`/roles/people?q=${encodeURIComponent(q.trim())}`),
    placeholderData: keepPreviousData,
  });

export function useSetRole() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ key, role }: { key: string; role: Role }) => request<RolesView>(`/roles/${encodeURIComponent(key)}`, { method: "PUT", json: { role } satisfies RoleInput }),
    onSuccess: (view) => {
      client.setQueryData(keys.roles, view);
      void client.invalidateQueries({ queryKey: keys.me });
      void client.invalidateQueries({ queryKey: ["roles", "people"] });
    },
  });
}

export const useQueue = () => useQuery({ queryKey: keys.queue, queryFn: () => request<QueueView>("/queue") });

/* ---------- jobs ---------- */

/** A page of jobs. Members only ever get their own; admins pass scope "all". Keeps the last page on screen while the next loads. */
export const useJobs = (query: JobQuery = {}, options: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: keys.jobs(query),
    queryFn: ({ signal }) => request<JobPage>(`/jobs${search({ ...query })}`, { signal }),
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });

export const useJob = (code: string | null | undefined) =>
  useQuery({ queryKey: keys.job(code ?? ""), queryFn: () => request<JobView>(`/jobs/${encodeURIComponent(code!)}`), enabled: Boolean(code) });

/** After a job changes, everything that shows jobs is out of date. */
function useJobChange<Input>(send: (input: Input) => Promise<JobView>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: (job) => client.setQueryData(keys.job(job.code), job),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["jobs"] }),
        client.invalidateQueries({ queryKey: keys.queue }),
        client.invalidateQueries({ queryKey: ["plates"] }),
      ]),
  });
}

export const useCreateJob = () => useJobChange((job: NewJobInput) => request<JobView>("/jobs", { method: "POST", json: job }));

/** Makers and admins: more files for one of their Slicer prints. */
export const useAddParts = () =>
  useJobChange(({ code, ...input }: { code: string } & AddPartsInput) => request<JobView>(`/jobs/${encodeURIComponent(code)}/parts`, { method: "POST", json: input }));

/**
 * Change a job's state. Owners may only withdraw, and only while none of it
 * is on a plate; admins may set any state ("sent_back" needs remarks).
 */
export const useUpdateJob = () =>
  useJobChange(({ code, ...update }: { code: string } & JobUpdate) => request<JobView>(`/jobs/${encodeURIComponent(code)}`, { method: "PATCH", json: update }));

/** Admins: delete a print for good, with its files and its copies on any plate that isn't printing. 409 while it prints. */
export const useDeleteJob = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => request<{ ok: true }>(`/jobs/${encodeURIComponent(code)}`, { method: "DELETE" }),
    // Like a deleted plate: never asked for again while its drawer slides away, then dropped.
    onSuccess: (_done, code) => void setTimeout(() => client.removeQueries({ queryKey: keys.job(code), type: "inactive" }), 1000),
    onSettled: (_done, _error, code) =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["jobs"], predicate: (q) => !sameKey(q.queryKey, keys.job(code)) }),
        client.invalidateQueries({ queryKey: keys.queue }),
        client.invalidateQueries({ queryKey: ["plates"] }),
      ]),
  });
};

/** Admins: change one part's quantity, material or colour. `n` is the part's number in its job (J-XXXXX-n). */
export const useUpdatePart = () =>
  useJobChange(({ code, n, ...update }: { code: string; n: number } & PartUpdate) =>
    request<JobView>(`/jobs/${encodeURIComponent(code)}/parts/${n}`, { method: "PATCH", json: update }),
  );

/** Admins: reject one file of a job, with words for its owner. Rejecting the last one rejects the job. */
export const useRejectPart = () =>
  useJobChange(({ code, n, reason }: { code: string; n: number } & PartRejection) =>
    request<JobView>(`/jobs/${encodeURIComponent(code)}/parts/${n}/rejection`, { method: "PUT", json: { reason } }),
  );

/** Admins: take a file's rejection back. A rejected job goes back to review. */
export const useRestorePart = () =>
  useJobChange(({ code, n }: { code: string; n: number }) => request<JobView>(`/jobs/${encodeURIComponent(code)}/parts/${n}/rejection`, { method: "DELETE" }));

/** Admins: set how many copies of a part were printed outside the portal (sets the number, does not add). */
export const usePrintedByHand = () =>
  useJobChange(({ jobCode, n, count }: { jobCode: string; n: number; count: number }) =>
    request<JobView>(`/jobs/${encodeURIComponent(jobCode)}/parts/${n}/printed-by-hand`, { method: "PUT", json: { count } }),
  );

/* ---------- uploads and part files ---------- */

/** Send a file with progress. fetch cannot report how much has gone up; XHR can. */
export function uploadFile(file: File, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.withCredentials = true;
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: Partial<Upload & ApiError> = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 401) {
        goSignIn(Boolean(data.ranOut));
        reject(new RequestError(data.error ?? "Sign in first.", 401));
      } else if (xhr.status < 300 && data.path) resolve(data as Upload);
      else reject(new RequestError(data.error ?? "The upload did not work. Try again.", xhr.status, data.fields));
    };
    xhr.onerror = () => reject(new RequestError("The upload was cut off. Try again.", 0));
    xhr.onabort = () => reject(new DOMException("Upload stopped", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

/** How heavy an uploaded model is in a material. Fails with 422 while the slicer is away: then leave grams empty. */
export const weigh = (uploadId: string, material: string, signal?: AbortSignal) =>
  request<Weighed>(`/uploads/${uploadId}/weigh`, { method: "POST", json: { material }, signal });

/** One of your parts (anyone's, for an admin) copied as a fresh upload, for a new print. */
export const reusePart = (partId: string, signal?: AbortSignal) => request<Upload>(`/parts/${partId}/reuse`, { method: "POST", signal });

/** The uploaded file itself, before it is part of a job. */
export const uploadUrl = (uploadId: string) => `/api/uploads/${uploadId}`;

/** A part's separate pieces (bodies). They never change for a file, so ask once. */
export const piecesQuery = (partId: string) => ({
  queryKey: ["parts", "pieces", partId] as const,
  queryFn: ({ signal }: { signal?: AbortSignal }) => request<PartPieces>(`/parts/${encodeURIComponent(partId)}/pieces`, { signal }),
  staleTime: Infinity,
  retry: false,
});

export const usePieces = (partId: string | null | undefined) => useQuery({ ...piecesQuery(partId ?? ""), enabled: Boolean(partId) });

/** After a split or a join, everything that shows jobs and plates is out of date. */
const afterPieces = (client: QueryClient) =>
  Promise.all([client.invalidateQueries({ queryKey: ["jobs"] }), client.invalidateQueries({ queryKey: keys.queue }), client.invalidateQueries({ queryKey: ["plates"] })]);

/** Split to objects: each piece becomes a part of the same print, and the whole is retired. Splitting again reuses the same pieces. */
export async function splitPart(client: QueryClient, partId: string): Promise<SplitResult> {
  const result = await request<SplitResult>(`/parts/${encodeURIComponent(partId)}/split`, { method: "POST" });
  client.setQueryData(keys.job(result.job.code), result.job);
  void afterPieces(client);
  return result;
}

/** Undo a split: the pieces are retired and the whole is back. `partId` is the whole. */
export async function joinPart(client: QueryClient, partId: string): Promise<JoinResult> {
  const result = await request<JoinResult>(`/parts/${encodeURIComponent(partId)}/join`, { method: "POST" });
  client.setQueryData(keys.job(result.job.code), result.job);
  void afterPieces(client);
  return result;
}

/** Save the picture the 3D view took of a part, in its colour. */
export const savePartPicture = (partId: string, png: Blob) => request<{ ok: true }>(`/parts/${partId}/picture`, { method: "PUT", body: png });

/* ---------- plates (admins) ---------- */

export const usePlates = (filter: PlateFilter = {}) =>
  useQuery({
    queryKey: keys.plates(filter),
    queryFn: () => request<PlateView[]>(`/plates${search({ status: filter.status, mine: filter.mine ? "1" : undefined })}`),
  });

/** On a printer now, it is asked again every 15 s too, in case a live update went missing. */
export const usePlate = (code: string | null | undefined) =>
  useQuery({
    queryKey: keys.plate(code ?? ""),
    queryFn: () => request<PlateDetail>(`/plates/${encodeURIComponent(code!)}`),
    enabled: Boolean(code),
    refetchInterval: (q) => (q.state.data && ["sending", "printing"].includes(q.state.data.status) ? 15_000 : false),
  });

/** Any change to plates: the answer is the plates as they are now, and jobs and the queue move with them. */
function usePlateChange<Input, Output extends PlateDetail | PlateDetail[]>(send: (input: Input) => Promise<Output>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: (result) => {
      for (const plate of Array.isArray(result) ? result : [result]) client.setQueryData(keys.plate(plate.code), plate);
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["plates"] }),
        client.invalidateQueries({ queryKey: ["jobs"] }),
        client.invalidateQueries({ queryKey: keys.queue }),
      ]),
  });
}

/** One or more plates at once (one per filament). 409 if any copy is already on another plate. */
export const useCreatePlates = () => usePlateChange((input: NewPlatesInput) => request<PlateDetail[]>("/plates", { method: "POST", json: input }));

/** Replace what is on a plate (while it is slicing, ready or failed). It slices again. */
export const useUpdatePlate = () =>
  usePlateChange(({ code, plate }: { code: string; plate: PlateUpdate }) => request<PlateDetail>(`/plates/${encodeURIComponent(code)}`, { method: "PUT", json: plate }));

/** Set a plate's status by hand. No printer starts or stops. */
export const usePlateStatus = () =>
  usePlateChange(({ code, status, reason }: { code: string; status: SettablePlateStatus; reason?: string }) =>
    request<PlateDetail>(`/plates/${encodeURIComponent(code)}/status`, { method: "PATCH", json: { status, ...(reason ? { reason } : {}) } }),
  );

const sameKey = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Delete a plate: its copies go back to waiting, and the plate is gone for good. Not while it prints, nor once printed. */
export const useTakeApart = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => request<{ ok: true; deleted: true }>(`/plates/${encodeURIComponent(code)}`, { method: "DELETE" }),
    // The deleted plate is never asked for again (it would 404): its page is left, then it is dropped.
    onSuccess: (_done, code) => void setTimeout(() => client.removeQueries({ queryKey: keys.plate(code), type: "inactive" }), 1000),
    onSettled: (_done, _error, code) =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["plates"], predicate: (q) => !sameKey(q.queryKey, keys.plate(code)) }),
        client.invalidateQueries({ queryKey: ["jobs"] }),
        client.invalidateQueries({ queryKey: keys.queue }),
      ]),
  });
};

export const useRetryPlate = () => usePlateChange((code: string) => request<PlateDetail>(`/plates/${encodeURIComponent(code)}/retry`, { method: "POST" }));

/** Slice a plate that is not sliced yet (or whose slicing failed). With `send`, it goes to its printer once sliced. */
export const useSlicePlate = () =>
  usePlateChange(({ code, send }: { code: string; send?: SendInput }) => request<PlateDetail>(`/plates/${encodeURIComponent(code)}/slice`, { method: "POST", json: send ? { send } : {} }));

/** Rename a plate. The server keeps names unique: one in use comes back with " (1)", " (2)"… */
export const useRenamePlate = () =>
  usePlateChange(({ code, name }: { code: string; name: string }) => request<PlateDetail>(`/plates/${encodeURIComponent(code)}`, { method: "PATCH", json: { name } }));

export const useSendPlate = () =>
  usePlateChange(({ code, ...options }: { code: string } & SendInput) => request<SendResult>(`/plates/${encodeURIComponent(code)}/send`, { method: "POST", json: options }));

export const useControlPlate = () =>
  usePlateChange(({ code, action }: { code: string } & ControlInput) =>
    request<PlateDetail>(`/plates/${encodeURIComponent(code)}/control`, { method: "POST", json: { action } }),
  );

/**
 * Where a plate's slice is up to. Asks every second while it waits or slices
 * (pass `active` when the plate says it is slicing), and once it finishes
 * fetches the plate again, so the page moves on without waiting for the
 * live-update stream.
 */
export function useSlicing(code: string | null | undefined, active = true) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["plates", "slicing", code ?? ""],
    queryFn: ({ signal }) => request<SlicingView>(`/plates/${encodeURIComponent(code!)}/slicing`, { signal }),
    enabled: Boolean(code) && active,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data && !["waiting", "slicing"].includes(q.state.data.state) ? false : 1000),
    refetchIntervalInBackground: false,
  });
  const state = query.data?.state;
  useEffect(() => {
    if (code && (state === "done" || state === "failed")) void client.invalidateQueries({ queryKey: keys.plate(code) });
  }, [state, code, client]);
  return query;
}

/** Slice a demo plate for real, to preview it. It stays a demo plate. */
export const useSliceDemo = () => usePlateChange((code: string) => request<PlateDetail>(`/plates/${encodeURIComponent(code)}/slice-demo`, { method: "POST" }));

/** A printed plate, again: a new plate, its copies the print's own while some wait, extras past that. `left` lists parts that could not come along. */
export function usePrintAgain() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => request<PrintAgainResult>(`/plates/${encodeURIComponent(code)}/again`, { method: "POST" }),
    onSuccess: (result) => client.setQueryData(keys.plate(result.plate.code), result.plate),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: ["plates"] }), client.invalidateQueries({ queryKey: ["jobs"] }), client.invalidateQueries({ queryKey: keys.queue })]),
  });
}

/** The sliced 3MF, to download. */
export const plateFileUrl = (code: string) => `/api/plates/${encodeURIComponent(code)}/file`;

/** The printer's slicer's arranger (Bambu Studio or OrcaSlicer): where each object should go. Nothing is saved. */
export function arrangePlate(input: ArrangeInput): Promise<ArrangeResult> {
  return request<ArrangeResult>("/plates/arrange", { method: "POST", json: input });
}

/** The printer's slicer's Auto orient: how each object should be turned. Nothing is saved. */
export function orientPlate(input: OrientInput): Promise<OrientResult> {
  return request<OrientResult>("/plates/orient", { method: "POST", json: input });
}

export const savePlatePicture = (code: string, png: Blob) => request<{ ok: true }>(`/plates/${encodeURIComponent(code)}/picture`, { method: "PUT", body: png });

/** The pictures the printer shows on its screen for this plate (from drawPrinterPicture). */
export async function savePrinterPicture(code: string, pictures: { large: Blob; small: Blob }): Promise<void> {
  const form = new FormData();
  form.append("large", pictures.large, "plate_1.png");
  form.append("small", pictures.small, "plate_1_small.png");
  await request<{ ok: true }>(`/plates/${encodeURIComponent(code)}/printer-picture`, { method: "PUT", body: form });
}

/* ---------- printers (admins) ---------- */

/** Asked again every 20 s as well, in case a live update went missing; every 3 s while one is still connecting. */
export const usePrinters = () =>
  useQuery({
    queryKey: keys.printers,
    queryFn: () => request<PrinterView[]>("/printers"),
    refetchInterval: (q) => (q.state.data?.some((p) => p.configured && (!p.live || p.live.connection === "connecting")) ? 3_000 : 10_000),
  });

/**
 * The last half hour of a printer's temperatures, fetched once; the graph adds
 * the live readings to it from then on. Its own key, so the live-update
 * stream's "printers" news does not fetch it again each second.
 */
export const useTempHistory = (code: string) =>
  useQuery({
    queryKey: ["temp-history", code],
    queryFn: ({ signal }) => request<TempSample[]>(`/printers/${encodeURIComponent(code)}/temps`, { signal }),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

/** Put the printers in a new order, for everyone. Shows at once. */
export function useArrangePrinters() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (codes: string[]) => request<{ ok: true }>("/printers/order", { method: "PUT", json: { codes } }),
    onMutate: async (codes) => {
      await client.cancelQueries({ queryKey: keys.printers });
      const before = client.getQueryData<PrinterView[]>(keys.printers);
      if (before) client.setQueryData(keys.printers, codes.map((code) => before.find((p) => p.code === code)).filter((p): p is PrinterView => Boolean(p)));
      return { before };
    },
    onError: (_error, _codes, context) => {
      if (context?.before) client.setQueryData(keys.printers, context.before);
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.printers }),
  });
}

/** Ask printers for everything again now (reconnecting any that dropped), then show what they said. */
export function useSyncPrinters() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (codes: string[]) =>
      Promise.all(codes.map((code) => request<{ ok: true; connection: string }>(`/printers/${encodeURIComponent(code)}/sync`, { method: "POST" }))),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.printers }),
        client.invalidateQueries({ queryKey: ["plates"] }),
        client.invalidateQueries({ queryKey: ["jobs"] }),
        client.invalidateQueries({ queryKey: keys.queue }),
      ]),
  });
}

/** A printer's live camera, for an <img>. `take` makes each start a fresh request. */
export const cameraUrl = (code: string, take: number) => `/api/printers/${encodeURIComponent(code)}/camera?take=${take}`;

/** Home, pause, resume or stop whatever a printer is running. `plate` is the plate a stop marked failed, if it was one of ours. */
export function usePrinterControl() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ code, action }: { code: string; action: PrinterAction }) =>
      request<{ ok: true; plate: string | null }>(`/printers/${encodeURIComponent(code)}/control`, { method: "POST", json: { action } satisfies PrinterControlInput }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: keys.printers }), client.invalidateQueries({ queryKey: ["plates"] })]),
  });
}

/** Jog, extrude or retract, or set the nozzle temperature, on a printer that is not printing. Its news comes back by itself. */
export function useToolhead() {
  return useMutation({
    mutationFn: ({ code, input }: { code: string; input: ToolheadInput }) => request<{ ok: true }>(`/printers/${encodeURIComponent(code)}/toolhead`, { method: "POST", json: input }),
  });
}

/** What a toolchanger's toolhead can be told to do. `index` is 0-based; the screens call it T1 and up. */
export type ToolheadActionInput = { kind: "pick" } | { kind: "park" } | { kind: "temp"; celsius: number } | { kind: "load" } | { kind: "unload" };

/** Pick up, park, heat, load or unload one toolhead of a printer that is idle. Its news comes back by itself. */
export function useToolheadAction() {
  return useMutation({
    mutationFn: ({ code, index, action }: { code: string; index: number; action: ToolheadActionInput }) =>
      request<{ ok: true }>(`/printers/${encodeURIComponent(code)}/toolheads/${index}`, { method: "POST", json: action }),
  });
}

/** Wait until the camera sends its first picture. Throws, with what to do, when it can't be shown. */
export const checkCamera = (code: string, signal?: AbortSignal) => request<{ ok: true }>(`/printers/${encodeURIComponent(code)}/camera?check`, { signal });

/** The same camera through a plate, while that plate is printing: makers may watch their own print this way. */
export const plateCameraUrl = (code: string, take: number) => `/api/plates/${encodeURIComponent(code)}/camera?take=${take}`;
export const checkPlateCamera = (code: string, signal?: AbortSignal) => request<{ ok: true }>(`/plates/${encodeURIComponent(code)}/camera?check`, { signal });

/** Printers with the profiles each can print with. Under its own key: live printer news does not change it. 502 while the slicer is away. */
// Every 10 s: what is loaded in each AMS and toolhead, and which nozzles, can change at the printer.
export const usePrintOptions = () => useQuery({ queryKey: keys.printOptions, queryFn: () => request<PrintOptions>("/printers/options"), staleTime: 5_000, refetchInterval: 10_000 });

export function useSavePrinter() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ code, ...details }: { code: string } & PrinterInput) => request<PrinterView>(`/printers/${encodeURIComponent(code)}`, { method: "PUT", json: details }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: keys.printers }), client.invalidateQueries({ queryKey: keys.printOptions })]),
  });
}

export function useForgetAccessCode() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => request<PrinterView>(`/printers/${encodeURIComponent(code)}/access-code`, { method: "DELETE" }),
    onSettled: () => client.invalidateQueries({ queryKey: keys.printers }),
  });
}

export function useForgetApiKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => request<PrinterView>(`/printers/${encodeURIComponent(code)}/api-key`, { method: "DELETE" }),
    onSettled: () => client.invalidateQueries({ queryKey: keys.printers }),
  });
}

/** The printers an admin can add, from the slicer's list. Slow to change, so kept a while. */
export const useCatalogue = () => useQuery({ queryKey: keys.catalogue, queryFn: () => request<CatalogueModel[]>("/printers/catalogue"), staleTime: 10 * 60_000, retry: false });

/** Add a printer from the catalogue. */
export function useAddPrinter() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: NewPrinterInput) => request<PrinterView>("/printers", { method: "POST", json: input }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: keys.printers }), client.invalidateQueries({ queryKey: keys.printOptions })]),
  });
}

/** Rename, recolour, or put a printer into or out of maintenance. */
export function useUpdatePrinter() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ code, ...patch }: { code: string } & PrinterPatch) => request<PrinterView>(`/printers/${encodeURIComponent(code)}`, { method: "PATCH", json: patch }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: keys.printers }), client.invalidateQueries({ queryKey: keys.printOptions })]),
  });
}

/** Take a printer away: archived when plates point at it, deleted otherwise. */
export function useRemovePrinter() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => request<{ archived: true } | { deleted: true }>(`/printers/${encodeURIComponent(code)}`, { method: "DELETE" }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: keys.printers }), client.invalidateQueries({ queryKey: keys.printOptions }), client.invalidateQueries({ queryKey: ["plates"] })]),
  });
}
