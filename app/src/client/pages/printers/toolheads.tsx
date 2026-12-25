import { useState } from "react";

import { HeatReadout, colourOf } from "./temp-panel";
import { useToolheadAction } from "@client/lib/api";
import { Tag } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { NumberField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { Spool3D } from "@client/ui/spool";
import { accentCss } from "@client/ui/scene/ink";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import { mm } from "@shared/nozzles";
import { toolheadBlocked } from "@shared/printer-controls";
import type { ToolheadReading } from "@shared/printer-state";

import { onlineOf } from "./words";

/** People count toolheads from 1: index 0 is T1. */
export const toolheadLabel = (index: number) => `T${index + 1}`;

const FEED_WORDS: Record<string, string> = { load_finish: "Loaded" };
const feedWords = (feed: string) =>
  feed.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The toolheads of a printer that has several, as cards. Click one to pick it up, park it, heat it, or load and unload filament. */
export function Toolheads({
  printer,
  toolheads,
}: {
  printer: PrinterView;
  toolheads: ToolheadReading[];
}) {
  const [open, setOpen] = useState<number | null>(null);
  const blocked = toolheadBlocked(printer);
  const accent = accentCss(printer.accent);
  const current = toolheads.find((t) => t.index === open) ?? null;
  return (
    <div>
      <div className="mb-2 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">
        Toolheads
      </div>
      <ul
        aria-label="Toolheads"
        className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4"
      >
        {toolheads.map((t) => {
          const label = toolheadLabel(t.index);
          const where =
            t.parked === false ? "On the carriage" : t.parked ? "Parked" : null;
          return (
            <li key={t.index} className="min-w-0">
              <button
                type="button"
                onClick={() => setOpen(t.index)}
                aria-label={`${label}, ${t.filament?.type ?? "empty"}${where ? `, ${where.toLowerCase()}` : ""}. Open its controls`}
                className="px flex w-full min-w-0 cursor-pointer flex-col items-stretch gap-1 bg-well p-2.5 text-left text-inherit hover:bg-card [--px-c:var(--color-rule)]"
                style={
                  t.active
                    ? ({
                        ["--px-b" as string]: "2px",
                        ["--px-c" as string]: accent,
                      } as React.CSSProperties)
                    : undefined
                }
              >
                <span className="flex items-center justify-between gap-1">
                  <span className="font-mono text-[0.76rem] font-semibold text-quiet">
                    {label}
                  </span>
                  {where && (
                    <Tag className="!h-4 !px-1 !text-[0.66rem]">{where}</Tag>
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-[0.88rem] font-semibold">
                  <Spool3D
                    colour={t.filament?.colour ?? null}
                    empty={!t.filament}
                    turning={t.active && Boolean(t.filament)}
                    size={44}
                  />
                  <span className="truncate">
                    {t.filament?.type ?? "Empty"}
                  </span>
                </span>
                <span className="truncate text-[0.78rem] text-quiet">
                  {t.filament?.name ?? "\u00a0"}
                </span>
                <span className="tnum flex items-baseline justify-between gap-1 font-mono text-[0.78rem] text-quiet">
                  <span>
                    {t.temp != null ? (
                      <>
                        <span className="font-semibold" style={{ color: t.target ? colourOf(`t${t.index}`) : undefined }}>
                          {Math.round(t.temp)}°
                        </span>
                        <span className="text-faint"> / {t.target ? `${Math.round(t.target)}°` : "off"}</span>
                      </>
                    ) : (
                      "\u00a0"
                    )}
                  </span>
                  {t.nozzle != null && (
                    <span className="text-faint" title="Nozzle size">
                      {mm(t.nozzle)}
                    </span>
                  )}
                </span>
                {t.feed && t.feed !== "load_finish" ? (
                  <span className="text-[0.74rem] text-faint">
                    {FEED_WORDS[t.feed] ?? feedWords(t.feed)}
                  </span>
                ) : null}
                {t.active && (
                  <span
                    className="text-[0.72rem] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: accent }}
                  >
                    In use
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {blocked && (
        <p className="m-0 mt-2 text-[0.82rem] text-quiet">
          Toolheads can be changed when the printer is idle.
        </p>
      )}
      {current && (
        <ToolheadDialog
          printer={printer}
          toolhead={current}
          blocked={blocked}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

type Confirm = "load" | "unload" | null;

function ToolheadDialog({
  printer,
  toolhead: t,
  blocked,
  onClose,
}: {
  printer: PrinterView;
  toolhead: ToolheadReading;
  blocked: string | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const act = useToolheadAction();
  const live = onlineOf(printer.live);
  const label = toolheadLabel(t.index);
  const [celsius, setCelsius] = useState(
    t.target && t.target > 0 ? Math.round(t.target) : 210,
  );
  const [confirm, setConfirm] = useState<Confirm>(null);
  const printing = ["RUNNING", "PREPARE", "PAUSE"].includes(
    live?.gcodeState ?? "",
  );
  const why = printing
    ? `${printer.name} is printing. Toolheads can be changed when it is idle.`
    : blocked;
  const busy = act.isPending ? act.variables?.action.kind : null;

  const run = async (
    action: Parameters<typeof act.mutateAsync>[0]["action"],
    done: string,
  ) => {
    try {
      await act.mutateAsync({ code: printer.code, index: t.index, action });
      toast.say(done);
      setConfirm(null);
    } catch (error) {
      toast.oops(error);
    }
  };
  const off = why !== null || !live;

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${label}${t.filament ? ` · ${t.filament.type ?? ""}${t.filament.name ? ` ${t.filament.name}` : ""}` : " · Empty"}`}
      footer={
        <Button size="s" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="flex flex-col gap-4 p-1">
        {why && <p className="m-0 text-[0.86rem] text-run-deep">{why}</p>}
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="s"
            icon="up"
            disabled={off || t.parked === false}
            busy={busy === "pick" && "Picking up"}
            onClick={() =>
              void run({ kind: "pick" }, `${label} is being picked up.`)
            }
          >
            Pick up
          </Button>
          <Button
            size="s"
            icon="down"
            disabled={off || t.parked === true}
            busy={busy === "park" && "Parking"}
            onClick={() =>
              void run({ kind: "park" }, `${label} is being parked.`)
            }
          >
            Park
          </Button>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">
            Temperature
          </span>
          <div className="flex items-center gap-2">
            <HeatReadout heater={`t${t.index}`} now={t.temp} target={t.target} />
            <NumberField
              compact
              className="w-[7.5rem]"
              label={`${label} temperature in °C`}
              hideLabel
              value={celsius}
              min={0}
              max={350}
              onChange={setCelsius}
            />
            <span className="text-[0.86rem] text-quiet">°C</span>
            <Button
              size="s"
              disabled={off}
              busy={busy === "temp" && "Setting"}
              onClick={() =>
                void run(
                  { kind: "temp", celsius },
                  celsius === 0
                    ? `${label} heater is off.`
                    : `Heating ${label} to ${celsius} °C.`,
                )
              }
              className="ml-auto"
            >
              Set
            </Button>
            <Button
              size="s"
              disabled={off}
              onClick={() =>
                void run(
                  { kind: "temp", celsius: 0 },
                  `${label} heater is off.`,
                )
              }
            >
              Off
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">
            Filament
          </span>
          {confirm ? (
            <div className="px flex flex-col gap-2 bg-well p-3 [--px-c:var(--color-rule)]">
              <p className="m-0 text-[0.88rem]">
                The toolhead heats and the printer moves.
                {confirm === "unload" ? " It is cut and pushed back out." : ""}
              </p>
              <div className="flex gap-2">
                <Button
                  size="s"
                  kind="main"
                  disabled={off}
                  busy={(busy === "load" || busy === "unload") && "Sending"}
                  onClick={() =>
                    void run(
                      { kind: confirm },
                      confirm === "load"
                        ? `Loading filament into ${label}.`
                        : `Unloading filament from ${label}.`,
                    )
                  }
                >
                  {confirm === "load" ? "Load" : "Unload"}
                </Button>
                <Button size="s" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Button
                size="s"
                icon="down"
                disabled={off}
                onClick={() => setConfirm("load")}
              >
                Load filament
              </Button>
              <Button
                size="s"
                icon="up"
                disabled={off}
                onClick={() => setConfirm("unload")}
              >
                Unload filament
              </Button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
