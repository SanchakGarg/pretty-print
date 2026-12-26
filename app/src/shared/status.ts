/**
 * The life of a plate:
 *
 *   (draft →) slicing → ready → sending → printing → printed
 *
 * A draft is saved from the plate builder without slicing; it holds its
 * copies like any planned plate and is sliced from its page. Two side exits: failed, and cancelled ("taken apart"). Jobs have no
 * stored status of their own any more: shared/progress.ts works it out from
 * where their copies are.
 *
 * No path aliases here: drizzle-kit loads this file without them.
 */
export const PLATE_STATUSES = ["draft", "slicing", "ready", "failed", "sending", "printing", "printed", "cancelled"] as const;
export type PlateStatus = (typeof PLATE_STATUSES)[number];

export const PLATE_STATUS_LABEL: Record<PlateStatus, string> = {
  draft: "Not sliced",
  slicing: "Slicing",
  ready: "Ready",
  failed: "Failed",
  sending: "Sending",
  printing: "Printing",
  printed: "Done",
  cancelled: "Taken apart",
};

/** What an admin can set by hand on a plate. "Cancelled" is the Take apart action. */
export const SETTABLE_PLATE_STATUSES = ["ready", "printing", "printed", "failed"] as const satisfies readonly PlateStatus[];
export type SettablePlateStatus = (typeof SETTABLE_PLATE_STATUSES)[number];

/**
 * A plate in one of these may still be changed: its objects moved, added or removed. One that is
 * sending, printing or printed can be too (the print on the printer goes on); saving it makes it
 * a plate to slice and print again.
 */
export const EDITABLE_PLATE_STATUSES = ["draft", "slicing", "ready", "failed", "sending", "printing", "printed"] as const satisfies readonly PlateStatus[];

/**
 * What a person's request is, as the admins decide. Everything else is worked out.
 *
 *   review → active (approved: in the queue) → done
 *
 * with two side exits:
 *   rejected   an admin will not print it, with a reason (remarks); also set
 *              by itself when the last of its files is rejected
 *   withdrawn  cancelled, by its owner or an admin (the screens say "Cancelled")
 *
 * "sent_back" is no longer used: sending back and rejecting are one thing
 * now, and migrateAndSeed() moves any old sent-back jobs to rejected on
 * start. It stays in the list only because Postgres cannot drop a value
 * from an enum.
 */
export const JOB_STATES = ["review", "active", "sent_back", "rejected", "done", "withdrawn"] as const;
export type JobState = (typeof JOB_STATES)[number];

/**
 * What a job's state may be set to by hand. Admins: approve ("active"), back
 * to review, reject (needs remarks), mark done, cancel ("withdrawn"). Owners:
 * only cancel.
 */
export const SETTABLE_JOB_STATES = ["review", "active", "rejected", "done", "withdrawn"] as const satisfies readonly JobState[];
export type SettableJobState = (typeof SETTABLE_JOB_STATES)[number];

/** An owner may still cancel it: it is waiting for an admin, or in the queue. */
export const WITHDRAWABLE_JOB_STATES = ["review", "active"] as const satisfies readonly JobState[];
