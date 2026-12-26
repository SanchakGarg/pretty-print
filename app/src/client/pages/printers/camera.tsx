import { useEffect, useRef, useState } from "react";

import { cameraUrl, checkCamera, checkPlateCamera, plateCameraUrl } from "@client/lib/api";
import { Badge } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { PixelIcon } from "@client/ui/pixel/icons";
import type { PrinterView } from "@shared/api";

type Step = { step: "off" } | { step: "connecting" } | { step: "live" } | { step: "failed"; message: string };

/**
 * The printer's camera, over its drawing: a "Watch live" button, then the
 * feed until someone stops it. The server is asked first, so a camera that
 * can't be shown says why (an <img> can't read an error).
 */
export function LiveCamera({
  printer,
  request = 0,
  plate,
  poster = false,
}: {
  printer: Pick<PrinterView, "code" | "name">;
  /** Goes up each time something else (the right-click menu) asks to start watching. */
  request?: number;
  /** Watch through this plate (while it prints) rather than the printer itself: makers may do that for their own print. */
  plate?: string;
  /** Stopped, fill the box with a quiet poster and a play button, instead of a button in the corner over a drawing. */
  poster?: boolean;
}) {
  const [state, setState] = useState<Step>({ step: "off" });
  const [take, setTake] = useState(0);
  const start = () => {
    setTake((n) => n + 1);
    setState({ step: "connecting" });
  };
  const stop = () => setState({ step: "off" });
  useEffect(() => {
    if (request > 0) start();
    // Only when asked again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  useEffect(() => {
    if (state.step !== "connecting") return;
    const controller = new AbortController();
    (plate ? checkPlateCamera(plate, controller.signal) : checkCamera(printer.code, controller.signal))
      .then(() => setState({ step: "live" }))
      .catch((error: Error) => {
        if (error.name !== "AbortError") setState({ step: "failed", message: error.message });
      });
    return () => controller.abort();
  }, [state.step, take, printer.code, plate]);

  if (state.step === "off" && poster) {
    return (
      <div className="squared absolute inset-0 grid place-items-center bg-well p-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="px grid size-11 place-items-center bg-card text-quiet [--px-c:var(--color-rule)]">
            <PixelIcon name="eye" size={20} />
          </span>
          <p className="m-0 max-w-[16rem] text-[0.88rem] leading-snug text-quiet">See it on the {printer.name}'s bed through its camera.</p>
          <Button size="s" icon="play" onClick={start}>
            Watch live
          </Button>
        </div>
      </div>
    );
  }

  if (state.step === "off") {
    return (
      <div className="absolute right-3 top-3 z-10">
        <Button size="s" icon="play" onClick={start}>
          Watch live
        </Button>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-10" aria-live="polite">
      {state.step === "live" ? (
        <Feed src={plate ? plateCameraUrl(plate, take) : cameraUrl(printer.code, take)} name={printer.name} onBroken={() => setState({ step: "failed", message: "The camera stopped sending pictures." })} />
      ) : state.step === "connecting" ? (
        <div className="grid size-full place-items-center bg-black/55">
          <span className="px inline-flex items-center gap-2 bg-card px-3 py-2 text-[0.9rem] font-semibold [--px-c:var(--color-rule)]">
            <PixelIcon name="eye" size={16} className="motion-safe:animate-[pp-wiggle_900ms_ease-in-out_infinite]" />
            Connecting to the camera
          </span>
        </div>
      ) : (
        <div className="grid size-full place-items-center bg-black/60 p-5">
          <div className="px flex max-w-sm gap-3 bg-card p-4 [--px-c:var(--color-rule)]">
            <PixelIcon name="warning" size={18} className="mt-px flex-none text-back-deep" />
            <div className="min-w-0 text-[0.88rem] leading-snug">
              <div className="font-bold">Can't show the camera</div>
              <p className="mb-0 mt-0.5 text-quiet">{state.message}</p>
              <div className="mt-3">
                <Button size="s" icon="refresh" onClick={start}>
                  Try again
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="absolute inset-x-3 top-3 flex items-start justify-between gap-2">
        {state.step === "live" ? (
          <Badge tone="run" icon="eye" live>
            Live
          </Badge>
        ) : (
          <span />
        )}
        <Button size="s" icon={state.step === "failed" ? "x" : "stop"} onClick={stop}>
          {state.step === "failed" ? "Close" : "Stop"}
        </Button>
      </div>
    </div>
  );
}

/** The pictures themselves. Letting go of the address on the way out ends the stream at once; removing the <img> alone may not. */
function Feed({ src, name, onBroken }: { src: string; name: string; onBroken: () => void }) {
  const ref = useRef<HTMLImageElement>(null);
  const leaving = useRef(false);
  useEffect(() => {
    const img = ref.current;
    leaving.current = false;
    return () => {
      leaving.current = true;
      if (img) img.src = "data:,";
    };
  }, [src]);
  return (
    <img
      ref={ref}
      src={src}
      alt={`Live camera of ${name}`}
      draggable={false}
      onError={() => !leaving.current && onBroken()}
      className="size-full bg-black object-contain"
    />
  );
}
