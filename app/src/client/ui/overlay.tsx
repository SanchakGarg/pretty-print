import { Dialog as Base } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import { useRef, type ReactNode } from "react";

import { IconButton } from "./button";
import { isContextMenuOpen } from "./context-menu";

/** Escape with a right-click menu open closes the menu, not the box under it. */
const keepForMenu = (event: KeyboardEvent) => {
  if (isContextMenuOpen()) event.preventDefault();
};

/** Radix restores focus to the trigger; ours open from many places, so remember where we were. */
function useReturnFocus() {
  const from = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      from.current = document.activeElement as HTMLElement | null;
    },
    onCloseAutoFocus: (event: Event) => {
      if (!from.current?.isConnected) return;
      event.preventDefault();
      from.current.focus();
    },
  };
}

/** A panel that slides in from the right, over the page. */
export function Drawer({
  open,
  onClose,
  title,
  kicker,
  actions,
  footer,
  width = "36rem",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  kicker?: ReactNode;
  /** Small buttons beside the close cross. */
  actions?: ReactNode;
  /** Sticks to the bottom: the drawer's main buttons. */
  footer?: ReactNode;
  width?: string;
  children: ReactNode;
}) {
  const focus = useReturnFocus();
  return (
    <Base.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AnimatePresence>
        {open && (
          <Base.Portal forceMount>
            <Base.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-40 bg-on-marker/40" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} />
            </Base.Overlay>
            <Base.Content asChild forceMount aria-describedby={undefined} {...focus} onEscapeKeyDown={keepForMenu}>
              <motion.aside
                className="fixed inset-y-0 right-0 z-40 flex w-full flex-col bg-card shadow-[-2px_0_0_0_var(--color-ink),-7px_0_0_0_var(--color-drop)] outline-none"
                style={{ maxWidth: width }}
                initial={{ x: "100%" }}
                animate={{ x: 0 }}
                exit={{ x: "100%" }}
                transition={{ type: "spring", stiffness: 420, damping: 38 }}
              >
                <div className="flex items-start gap-3 border-b-2 border-dashed border-rule px-6 pb-4 pt-5">
                  <div className="min-w-0 flex-1">
                    {kicker && <div className="mb-1 flex flex-wrap items-center gap-2 text-[0.84rem] text-quiet">{kicker}</div>}
                    <Base.Title className="font-hand text-[1.6rem] leading-tight text-text">{title}</Base.Title>
                  </div>
                  {actions}
                  <Base.Close asChild>
                    <IconButton icon="x" label="Close" />
                  </Base.Close>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
                {footer && <div className="flex flex-wrap items-center justify-end gap-2.5 border-t-2 border-ink bg-well px-6 py-3.5">{footer}</div>}
              </motion.aside>
            </Base.Content>
          </Base.Portal>
        )}
      </AnimatePresence>
    </Base.Root>
  );
}

/** A box in the middle of the page, for a question or a short form. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  width,
  actions,
  top,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** Controls beside the title, before the close button. */
  actions?: ReactNode;
  /** Sit near the top rather than the middle, so a body that changes height grows downward instead of jumping. */
  top?: boolean;
  /** A width of its own, e.g. "40rem", between the plain and the wide box. */
  width?: string;
}) {
  const focus = useReturnFocus();
  return (
    <Base.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AnimatePresence>
        {open && (
          <Base.Portal forceMount>
            <Base.Overlay asChild forceMount>
              <motion.div className={`fixed inset-0 z-50 grid overflow-y-auto bg-on-marker/45 p-5 ${top ? "items-start justify-items-center sm:pt-[5vh]" : "place-items-center"}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}>
                <Base.Content asChild forceMount aria-describedby={undefined} {...focus} onEscapeKeyDown={keepForMenu}>
                  <motion.div
                    style={width ? { maxWidth: width } : undefined}
                    className={`px px-card w-full ${wide ? "max-w-[52rem]" : "max-w-[28rem]"} overflow-hidden outline-none [--px-c:var(--color-ink)] [--px-b:2px] [--px-d:6px] [--px-dc:var(--color-ink)] [--px-r:14px]`}
                    initial={{ y: 18, opacity: 0, scale: 0.96, rotate: -1.5 }}
                    animate={{ y: 0, opacity: 1, scale: 1, rotate: 0 }}
                    exit={{ y: 8, opacity: 0 }}
                    transition={{ type: "spring", stiffness: 500, damping: 34 }}
                  >
                    <div className="flex items-start justify-between gap-4 px-6 pb-2 pt-5">
                      <Base.Title className="font-hand text-[1.5rem] leading-tight">{title}</Base.Title>
                      {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
                      <Base.Close asChild>
                        <IconButton icon="x" label="Close" className="-mr-2 -mt-1" />
                      </Base.Close>
                    </div>
                    <div className="px-6 pb-5">{children}</div>
                    {footer && <div className="flex flex-wrap justify-end gap-2.5 border-t-2 border-dashed border-rule bg-well px-6 py-3.5">{footer}</div>}
                  </motion.div>
                </Base.Content>
              </motion.div>
            </Base.Overlay>
          </Base.Portal>
        )}
      </AnimatePresence>
    </Base.Root>
  );
}
