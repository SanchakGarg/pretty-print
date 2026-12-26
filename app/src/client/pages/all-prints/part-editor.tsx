import { useState } from "react";

import type { JobView, PartUpdate, PartView } from "@shared/api";
import { choosableColour, colourOf, filamentById } from "@shared/filaments";
import { RequestError, useFilaments, useUpdatePart } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { sadBuddy } from "@client/ui/creature";
import { NumberField } from "@client/ui/fields";
import { ColourSelect, Select } from "@client/ui/select";
import { useToast } from "@client/ui/toast";

import { held, plural } from "./rules";

/** An admin changes one part: how many, what material, what colour. */
export function PartEditor({ job, part, onDone }: { job: JobView; part: PartView; onDone: () => void }) {
  const toast = useToast();
  const update = useUpdatePart();
  const filaments = useFilaments();
  // What the printers offer now, and the part's own material if that is no longer on offer.
  const materials = filaments.map((f) => ({ value: f.id, label: f.label, hint: f.hint || undefined }));
  if (!materials.some((m) => m.value === part.material)) materials.push({ value: part.material, label: filamentById(part.material)?.label ?? part.material, hint: "No printer has it now" });
  const [quantity, setQuantity] = useState(part.quantity);
  const [material, setMaterial] = useState<string | null>(filamentById(part.material)?.id ?? null);
  const [colour, setColour] = useState<string | null>(colourOf(part.material, part.colourName)?.name ?? null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const floor = Math.max(1, held(part.counts));
  const change: PartUpdate = {
    ...(quantity !== part.quantity ? { quantity } : {}),
    ...(material && material !== part.material ? { material } : {}),
    ...(colour && (colour !== part.colourName || material !== part.material) ? { colourName: colour } : {}),
  };
  const changed = Object.keys(change).length > 0;
  const ready = Boolean(material && colour);

  function save() {
    update.mutate(
      { code: job.code, n: part.n, ...change },
      {
        onSuccess: () => {
          toast.say(`${part.code} is now ${plural(quantity, "copy", "copies")} in ${material} ${colour}.`);
          onDone();
        },
        onError: (e) => {
          if (e instanceof RequestError && Object.keys(e.fields).length) setErrors(e.fields);
          else {
            sadBuddy();
            toast.oops(e);
          }
        },
      },
    );
  }

  return (
    <form
      className="flex flex-col gap-4 bg-well p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && ready) save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[8.5rem_1fr_1fr]">
        <NumberField
          label="Copies"
          value={quantity}
          min={floor}
          max={50}
          error={errors.quantity}
          hint={floor > 1 ? `At least ${floor}: already on plates` : undefined}
          onChange={(n) => {
            setQuantity(n);
            setErrors((x) => ({ ...x, quantity: "" }));
          }}
        />
        <Select
          label="Material"
          value={material}
          placeholder="Pick a material"
          options={materials}
          onChange={(m) => {
            setMaterial(m);
            // Keep the colour if the new material comes in it.
            setColour((c) => choosableColour(m, c)?.name ?? null);
          }}
        />
        <ColourSelect
          colours={filamentById(material)?.colours ?? null}
          value={colour}
          error={errors.colourName}
          onChange={(c) => {
            setColour(c);
            setErrors((x) => ({ ...x, colourName: "" }));
          }}
        />
      </div>
      {material !== part.material && <p className="text-[0.84rem] text-quiet">A new material is weighed again, and a new colour gets a fresh picture.</p>}
      <div className="flex flex-wrap justify-end gap-2.5">
        <Button kind="ghost" onClick={onDone} disabled={update.isPending}>
          Cancel
        </Button>
        <Button type="submit" icon="check" disabled={!changed || !ready} busy={update.isPending && "Saving"}>
          Save part
        </Button>
      </div>
    </form>
  );
}
