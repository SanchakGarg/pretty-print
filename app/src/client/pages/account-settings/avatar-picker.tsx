import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { useSetAvatar } from "@client/lib/api";
import { Tag } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { Creature, cheerBuddy, creatureName } from "@client/ui/creature";
import { Dialog } from "@client/ui/overlay";
import { PixelIcon } from "@client/ui/pixel/icons";
import { useToast } from "@client/ui/toast";

/*
 * Redoing your avatar: six new creatures to choose from, as many fresh
 * sixes as you like, then one save that is for good. The big circle on the
 * profile previews whichever one is picked.
 */

/**
 * Six new seeds: 24 lowercase hex characters each, which the server takes
 * (6 to 64 of a-z, 0-9 and -). getRandomValues works over plain http on the
 * makerspace network too, where crypto.randomUUID does not.
 */
export function freshSeeds(n = 6): string[] {
  return Array.from({ length: n }, () => {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  });
}

/** Each card sits a little crooked, the same way every time. */
const TILT = [-1.6, 1.2, -0.6, 1.6, -1.1, 0.7];

/**
 * The big round avatar: your creature on a marker-yellow disc with an ink
 * edge and a marker ring drawn round it. A new creature hops in from below
 * and cheers for a moment.
 */
export function AvatarCircle({ seed, preview, size = 168 }: { seed: string; preview?: boolean; size?: number }) {
  const [cheer, setCheer] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setCheer(true);
    const t = setTimeout(() => setCheer(false), 1500);
    return () => clearTimeout(t);
  }, [seed]);
  // Sprites stay crisp on multiples of 24.
  const creature = Math.max(24, Math.round((size * 0.6) / 24) * 24);
  return (
    <div className="relative flex-none" style={{ width: size, height: size }}>
      <svg aria-hidden viewBox="0 0 100 100" className="pointer-events-none absolute -inset-[8%] h-[116%] w-[116%] overflow-visible">
        <path
          d="M52 5C77 5 96 25 95 51C94 76 73 96 48 95C23 94 4 73 5 48C6 24 26 6 55 4.5"
          pathLength={1}
          fill="none"
          stroke="var(--color-flame)"
          strokeWidth={2.6}
          strokeLinecap="round"
          className="draw-in"
          style={{ ["--draw-time" as string]: "900ms", ["--draw-delay" as string]: "150ms" }}
        />
      </svg>
      <div className="absolute inset-0 overflow-hidden rounded-full bg-flame-wash shadow-[0_0_0_2.5px_var(--color-ink),5px_5px_0_2.5px_var(--color-drop)]">
        {/* A soft floor for the creature to stand on. */}
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-[28%] bg-flame/35" />
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={seed}
            className="absolute inset-0 grid place-items-center pt-[6%]"
            initial={{ y: "45%", opacity: 0, scale: 0.7 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: "-30%", opacity: 0, scale: 0.8 }}
            transition={{ type: "spring", stiffness: 380, damping: 22 }}
          >
            <Creature seed={seed} size={creature} pose={cheer ? "cheer" : "idle"} />
          </motion.span>
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {preview && (
          <motion.span className="absolute -right-2 top-1" initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 8 }} exit={{ scale: 0 }} transition={{ type: "spring", stiffness: 520, damping: 18 }}>
            <Tag tone="link">Preview</Tag>
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

function Choice({ seed, on, index, onPick }: { seed: string; on: boolean; index: number; onPick: () => void }) {
  const name = creatureName(seed);
  return (
    <motion.button
      type="button"
      role="radio"
      aria-checked={on}
      aria-label={name}
      onClick={onPick}
      initial={{ opacity: 0, y: 14, scale: 0.7, rotate: TILT[index]! * 4 }}
      animate={{ opacity: 1, y: on ? -4 : 0, scale: 1, rotate: on ? -2.5 : TILT[index]! }}
      whileHover={{ y: -3 }}
      whileTap={{ scale: 0.94 }}
      transition={{ type: "spring", stiffness: 460, damping: 22, delay: index * 0.045 }}
      className={`px relative flex min-w-0 flex-col items-center gap-0.5 px-1 pb-2 pt-3 outline-none transition-colors focus-visible:[--px-dc:var(--color-link)] ${
        on ? "bg-flame-wash [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-ink)] [--px-r:12px]" : "bg-card [--px-c:var(--color-ink)] [--px-d:3px] [--px-dc:var(--color-drop)] [--px-r:12px] hover:bg-well"
      }`}
    >
      <Creature seed={seed} size={72} pose={on ? "cheer" : "idle"} />
      <span className="max-w-full truncate font-hand text-[1.05rem] leading-tight text-text">{name}</span>
      <AnimatePresence>
        {on && (
          <motion.span
            aria-hidden
            className="px absolute -right-2 -top-2 grid size-7 place-items-center bg-flame text-on-marker [--px-c:var(--color-ink)] [--px-d:2px] [--px-dc:var(--color-ink)] [--px-r:8px]"
            initial={{ scale: 0, rotate: -40 }}
            animate={{ scale: 1, rotate: 6 }}
            exit={{ scale: 0 }}
            transition={{ type: "spring", stiffness: 600, damping: 16 }}
          >
            <PixelIcon name="check" size={14} weight={3} />
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
}

export function AvatarPicker({ picked, onPick, onClose }: { picked: string | null; onPick: (seed: string | null) => void; onClose: () => void }) {
  const [seeds, setSeeds] = useState(freshSeeds);
  const [round, setRound] = useState(0);
  const [asking, setAsking] = useState(false);
  const save = useSetAvatar();
  const toast = useToast();

  const regenerate = () => {
    setSeeds(freshSeeds());
    setRound((r) => r + 1);
    onPick(null);
  };

  const confirm = () => {
    if (!picked) return;
    // Awaited rather than per-call callbacks: saving locks the avatar, which takes this picker off the page before those would run.
    void save.mutateAsync(picked).then(
      () => {
        cheerBuddy();
        toast.say(`Say hi to ${creatureName(picked)}!`);
        onClose();
      },
      (error: unknown) => {
        setAsking(false);
        toast.oops(error);
      },
    );
  };

  return (
    <div className="px px-card p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="font-hand text-[1.4rem] leading-tight text-text">Pick a new creature</h3>
          <p className="mt-1 text-[0.9rem] text-quiet">None of these? Regenerate as often as you like.</p>
        </div>
        <Button size="s" icon="refresh" onClick={regenerate}>
          Regenerate
        </Button>
      </div>

      <div key={round} role="radiogroup" aria-label="New creatures" className="grid grid-cols-3 gap-3 sm:gap-4 lg:grid-cols-6">
        {seeds.map((seed, i) => (
          <Choice key={seed} seed={seed} index={i} on={seed === picked} onPick={() => onPick(seed === picked ? null : seed)} />
        ))}
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5 border-t-2 border-dashed border-rule pt-4">
        <p className="mr-auto flex items-center gap-1.5 text-[0.84rem] text-faint">
          <PixelIcon name="lock" size={12} />
          Saving is for good.
        </p>
        <Button kind="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button kind="main" icon="check" disabled={!picked} onClick={() => setAsking(true)}>
          Save avatar
        </Button>
      </div>

      <Dialog
        open={asking && Boolean(picked)}
        onClose={() => !save.isPending && setAsking(false)}
        title="Keep this one for good?"
        footer={
          <>
            <Button kind="ghost" onClick={() => setAsking(false)} disabled={save.isPending}>
              Not yet
            </Button>
            <Button kind="main" icon="check" onClick={confirm} busy={save.isPending && "Saving"}>
              Save avatar
            </Button>
          </>
        }
      >
        {picked && (
          <div className="flex items-center gap-4">
            <span className="grid size-[88px] flex-none place-items-center rounded-full bg-flame-wash shadow-[0_0_0_2px_var(--color-ink),3px_3px_0_2px_var(--color-drop)]">
              <Creature seed={picked} size={72} pose="cheer" />
            </span>
            <p className="text-[0.95rem] text-quiet">
              <b className="font-semibold text-text">You can only do this once.</b> After you save, {creatureName(picked)} is you everywhere on Pretty Print.
            </p>
          </div>
        )}
      </Dialog>
    </div>
  );
}
