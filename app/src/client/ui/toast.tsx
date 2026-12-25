import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { BUSY_EVENT } from "@client/lib/api";

import { PixelIcon } from "./pixel/icons";

/** A button on a toast, for the one thing to do about it ("Slice again"). */
export type ToastAction = { label: string; run: () => void };
type Toast = { id: number; text: string; kind: "good" | "bad" | "info"; action?: ToastAction };
type Api = {
  /** Good news. */
  say: (text: string) => void;
  /** Something did not work. Takes an error or words. */
  oops: (what: unknown) => void;
  /** Plain news. */
  note: (text: string) => void;
  /** A heads-up with something to do about it: stays a while longer, with its button. */
  warn: (text: string, action?: ToastAction) => void;
};

const Context = createContext<Api | null>(null);

/** Short messages that rise from the bottom of the screen and leave by themselves. Click one to dismiss it. */
export function Toaster({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const count = useRef(0);

  const push = useCallback((text: string, kind: Toast["kind"], action?: ToastAction) => {
    count.current += 1;
    const id = count.current;
    setToasts((list) => [...list.slice(-2), { id, text, kind, action }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), Math.max(action ? 12000 : 3500, text.length * 70));
  }, []);

  const api = useMemo<Api>(
    () => ({
      say: (text) => push(text, "good"),
      note: (text) => push(text, "info"),
      warn: (text, action) => push(text, "info", action),
      oops: (what) => push(what instanceof Error ? what.message : String(what), "bad"),
    }),
    [push],
  );

  // "Too many requests" from a background read: say it once in a while, not on every retry.
  useEffect(() => {
    let last = 0;
    const onBusy = (event: Event) => {
      if (Date.now() - last < 8000) return;
      last = Date.now();
      api.oops((event as CustomEvent<string>).detail);
    };
    window.addEventListener(BUSY_EVENT, onBusy);
    return () => window.removeEventListener(BUSY_EVENT, onBusy);
  }, [api]);

  return (
    <Context.Provider value={api}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-[5.25rem] right-5 z-[60] sm:bottom-5 flex w-[min(26rem,calc(100vw-2.5rem))] flex-col-reverse items-end gap-2.5">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.div
              layout
              key={t.id}
              role={t.action ? "status" : "button"}
              onClick={() => setToasts((list) => list.filter((x) => x.id !== t.id))}
              initial={{ y: 24, opacity: 0, scale: 0.96 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ x: 24, opacity: 0, transition: { duration: 0.15 } }}
              transition={{ type: "spring", stiffness: 480, damping: 30 }}
              className="px pointer-events-auto flex w-full cursor-pointer items-start gap-3 bg-card px-4 py-3 text-left text-[0.92rem] font-medium leading-snug text-text [--px-b:2px] [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-ink)] [--px-r:12px]"
              style={{ rotate: `${t.id % 2 ? -0.8 : 0.6}deg` }}
            >
              <span
                className={`px mt-[-1px] grid size-6 flex-none place-items-center text-on-marker [--px-b:1.5px] [--px-c:var(--color-ink)] [--px-r:10px] ${t.kind === "bad" ? "bg-back" : t.kind === "good" ? "bg-done" : "bg-wait"}`}
              >
                <PixelIcon name={t.kind === "bad" ? "x" : t.kind === "good" ? "check" : "info"} size={14} weight={3} />
              </span>
              <span className="min-w-0 flex-1">
                {t.text}
                {t.action && (
                  <button
                    type="button"
                    className="mt-1.5 block cursor-pointer font-semibold text-link underline underline-offset-2"
                    onClick={(e) => {
                      e.stopPropagation();
                      setToasts((list) => list.filter((x) => x.id !== t.id));
                      t.action!.run();
                    }}
                  >
                    {t.action.label}
                  </button>
                )}
              </span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Context.Provider>
  );
}

export function useToast(): Api {
  const api = useContext(Context);
  if (!api) throw new Error("useToast needs <Toaster> above it");
  return api;
}
