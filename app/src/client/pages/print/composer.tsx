import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { RequestError, useCreateJob } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { TextArea, TextField } from "@client/ui/fields";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Card } from "@client/ui/surface";
import { useToast } from "@client/ui/toast";
import type { JobView } from "@shared/api";
import { choosableColour, choosableFilament } from "@shared/filaments";
import { formatGrams, placeInLine } from "@shared/format";

import { StepNumber } from "./doodles";
import { DropError, DropOverlay, DropZone, FileInput, useWindowDrop } from "./drop-zone";
import { PartRow } from "./part-row";
import { PartStrip } from "./part-strip";
import { PartWork } from "./part-work";
import { PartStage } from "./stage";
import { keepPicture } from "./use-picture";
import { forget, makingMesh, useParts, type Draft } from "./use-parts";
import { nameFrom, plural } from "./words";
import "./print.css";

/** Why it cannot be sent yet, in one line, and the part it is about. Null when it can. */
function whyNot(drafts: Draft[], title: string): { text: string; key?: string } | null {
  if (drafts.length === 0) return { text: "Add a file to start." };
  const one = drafts.length === 1;
  const failed = drafts.find((d) => d.failed);
  if (failed) return { text: `${failed.file.name} did not upload. Try again or remove it.`, key: failed.key };
  const noMaterial = drafts.find((d) => !choosableFilament(d.material));
  if (noMaterial) return { text: one ? "Pick a material." : `Pick a material for ${noMaterial.file.name}.`, key: noMaterial.key };
  const noColour = drafts.find((d) => !choosableColour(d.material, d.colourName));
  if (noColour) return { text: one ? "Pick a colour." : `Pick a colour for ${noColour.file.name}.`, key: noColour.key };
  if (!title.trim()) return { text: "Give the print a name." };
  const meshing = drafts.filter(makingMesh).length;
  if (meshing && drafts.every((d) => d.upload || makingMesh(d))) return { text: meshing === 1 ? "Waiting for the STEP file to become a mesh." : `Waiting for ${meshing} STEP files to become meshes.` };
  const going = drafts.filter((d) => !d.upload).length;
  if (going) return { text: going === 1 ? "Waiting for the upload to finish." : `Waiting for ${going} uploads to finish.` };
  return null;
}

/**
 * The left column: a new print made of one or more files. At first it is only
 * a place to drop them. Once there are files, the selected one shows in 3D,
 * with every part's settings under it, then the name, a note and Send.
 *
 * On the Slicer (`slicer`), the same files go straight in the queue as the
 * maker's own print, with no review, and onSent opens them in the plate builder.
 */
export function Composer({ onSent, slicer = false }: { onSent: (job: JobView) => void; slicer?: boolean }) {
  const toast = useToast();
  const client = useQueryClient();
  const create = useCreateJob();
  const { drafts, add, change, remove, retry, clear } = useParts();
  const picker = useRef<HTMLInputElement>(null);

  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [dropError, setDropError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);

  // The part on show: the one picked, or the first if that one is gone.
  const shownAt = Math.max(0, drafts.findIndex((d) => d.key === picked));
  const shown = drafts[shownAt];
  const title = typed ?? nameFrom(drafts[0]?.file.name ?? "");
  const sending = create.isPending;
  const reason = whyNot(drafts, title);

  const take = (files: File[]) => {
    if (sending) return;
    const { problem, added } = add(files);
    setDropError(problem);
    // Show the first of the new files.
    if (added[0]) setPicked(added[0]);
  };
  const over = useWindowDrop(take);
  const browse = () => picker.current?.click();

  const drop = (key: string) => {
    // Removing the part on show moves to its neighbour.
    if (key === shown?.key) {
      const next = drafts[shownAt + 1] ?? drafts[shownAt - 1];
      setPicked(next?.key ?? null);
    }
    remove(key);
  };

  const copyToAll = (from: Draft) => {
    for (const d of drafts) if (d.key !== from.key) change(d.key, { material: from.material, colourName: from.colourName });
  };

  const copies = drafts.reduce((n, d) => n + d.quantity, 0);
  const weighed = drafts.every((d) => d.weight?.material === d.material && d.weight.grams != null);
  const grams = drafts.reduce((g, d) => g + (d.weight?.material === d.material ? (d.weight?.grams ?? 0) : 0) * d.quantity, 0);

  async function send() {
    if (reason || sending) return;
    const sent = drafts;
    try {
      const job = await create.mutateAsync({
        title: title.trim(),
        note: note.trim(),
        ...(slicer ? { direct: true } : {}),
        parts: sent.map((d) => ({
          upload: d.upload!,
          quantity: d.quantity,
          material: d.material!,
          colourName: d.colourName!,
          size: d.weight?.size ?? d.size,
          grams: d.weight?.material === d.material ? d.weight.grams : null,
        })),
      });
      cheerBuddy();
      // New prints wait for an admin to check them before they join the queue; Slicer ones go on a plate now.
      if (!slicer) toast.say(job.place ? `${job.code} is in the queue. It's ${placeInLine(job.place).toLowerCase()}.` : `${job.code} is sent. An admin will check it, then it joins the queue.`);
      clear();
      setPicked(null);
      setTyped(null);
      setNote("");
      setTitleError(null);
      setDropError(null);
      onSent(job);
      // Draw each part in its colour from the file still on this computer, then let go of it.
      void Promise.all(
        job.parts.map((part, i) => {
          const d = sent[i];
          return d ? keepPicture(part.id, d.url, d.format, part.colourHex).finally(() => forget(d)) : null;
        }),
      ).then(() => client.invalidateQueries({ queryKey: ["jobs"] }));
    } catch (error) {
      sadBuddy();
      toast.oops(error);
      if (error instanceof RequestError) {
        if (error.fields.title) setTitleError(error.fields.title);
        let first: string | null = null;
        for (const [field, message] of Object.entries(error.fields)) {
          const at = /^parts\.(\d+)\./.exec(field);
          const d = at ? sent[Number(at[1])] : undefined;
          if (d) {
            change(d.key, { problem: message });
            first ??= d.key;
          }
        }
        // Open the first part the server had a problem with.
        if (first) setPicked(first);
      }
    }
  }

  return (
    <Card as="section" aria-labelledby="new-print" data-buddy="drop" className="relative isolate p-5 sm:p-6">
      {over && !shown && <span aria-hidden className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-done-wash" />}
      <FileInput ref={picker} onFiles={take} />
      {drafts.map((d) => (
        <PartWork key={d.key} draft={d} onChange={(next) => change(d.key, next)} />
      ))}

      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="new-print" className="font-hand text-[1.45rem] font-bold leading-tight">
          {slicer ? "New plate" : "New print"}
        </h2>
        {drafts.length > 0 && (
          <span className="tnum text-[0.86rem] text-quiet">
            {plural(drafts.length, "file")} · {plural(copies, "copy", "copies")}
          </span>
        )}
      </div>

      {!shown ? (
        <>
          <DropZone over={over} disabled={sending} error={dropError} onBrowse={browse} />
          <ol aria-label="What happens next" className="m-0 mt-5 flex list-none flex-wrap items-center justify-center gap-x-5 gap-y-2 p-0 text-[0.9rem] text-quiet">
            <Step n={1}>Add your files</Step>
            <Step n={2}>See each in 3D and pick its colour</Step>
            <Step n={3}>{slicer ? "Lay out the plate, slice and print" : "Send it to the queue"}</Step>
          </ol>
        </>
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {over && <DropOverlay />}
          <fieldset disabled={sending} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
            <div className="pp-rise flex flex-col gap-3">
              <PartStage draft={shown} index={shownAt} count={drafts.length} busy={drafts.some((d) => !d.upload && !d.failed)} short={slicer} />
              <PartStrip drafts={drafts} selected={shown.key} over={over} disabled={sending} onSelect={setPicked} onRemove={drop} onBrowse={browse} />
              {dropError && <DropError error={dropError} />}
            </div>

            <div>
              <h3 className="mb-2 flex items-center gap-2 text-[0.9rem] font-semibold">
                Settings
                <span className="font-normal text-quiet">for each part</span>
              </h3>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {drafts.map((d) => (
                  <PartRow
                    key={d.key}
                    draft={d}
                    selected={d.key === shown.key}
                    locked={sending}
                    others={drafts.filter((o) => o.key !== d.key && (o.material !== d.material || o.colourName !== d.colourName)).length}
                    onSelect={() => setPicked(d.key)}
                    onChange={(next) => change(d.key, next)}
                    onRemove={() => drop(d.key)}
                    onRetry={() => retry(d.key)}
                    onUseForAll={() => copyToAll(d)}
                  />
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-4 border-t border-rule pt-5">
              <TextField
                label="Print name"
                value={title}
                maxLength={120}
                placeholder="What should we call it?"
                error={titleError}
                onChange={(e) => {
                  setTyped(e.target.value);
                  setTitleError(null);
                }}
              />
              <TextArea label={slicer ? "Note" : "Note for the admins"} optional rows={2} maxLength={2000} value={note} placeholder={slicer ? "What is it for?" : "What is it for? Anything to watch out for?"} onChange={(e) => setNote(e.target.value)} />
            </div>
          </fieldset>

          <div className="mt-6 flex flex-col gap-3 border-t border-rule pt-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[0.88rem] text-quiet">
              <span>
                {plural(drafts.length, "part")}, {plural(copies, "copy", "copies")} in all
              </span>
              {grams > 0 && (
                <span>
                  {weighed ? "About" : "At least"} <span className="font-mono font-semibold text-text">{formatGrams(grams)}</span> of filament
                </span>
              )}
            </div>
            <Button type="submit" kind="main" size="l" icon={slicer ? "plate" : "send"} wide disabled={Boolean(reason)} busy={sending && (slicer ? "Opening" : "Sending")} aria-describedby="send-why">
              {slicer ? "Build plate" : "Send to queue"}
            </Button>
            <p id="send-why" aria-live="polite" className={`flex min-h-5 flex-wrap items-center justify-center gap-1.5 text-center text-[0.86rem] ${reason ? "text-quiet" : "text-done-deep"}`}>
              {reason ? (
                <>
                  <PixelIcon name="info" size={12} className="flex-none" />
                  {reason.text}
                  {reason.key && reason.key !== shown.key && (
                    <button type="button" onClick={() => setPicked(reason.key!)} className="font-semibold text-link underline decoration-2 underline-offset-2">
                      Show it
                    </button>
                  )}
                </>
              ) : sending ? null : (
                <>
                  <PixelIcon name="check" size={12} className="flex-none" />
                  {slicer ? "Ready to lay out." : "Ready to send."}
                </>
              )}
            </p>
          </div>
        </form>
      )}
    </Card>
  );
}

function Step({ n, children }: { n: number; children: string }) {
  return (
    <li className="flex items-center gap-2">
      <StepNumber n={n} />
      {children}
    </li>
  );
}
