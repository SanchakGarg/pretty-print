import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import { useMe } from "@client/lib/api";
import { IdChip } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { creatureName } from "@client/ui/creature";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Card, Fact, PageHeader, Section } from "@client/ui/surface";

import { AvatarCircle, AvatarPicker } from "./avatar-picker";
import { RoleTag, YOU_CAN } from "./role-words";

/** You: your creature, big, and what Pretty Print knows about you. Your creature can be redone once. */
export default function Profile() {
  const { data: me } = useMe();
  const [redo, setRedo] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  if (!me) return null;

  // Once saved, the picked creature is simply yours: no longer a preview.
  const previewing = picked != null && !me.avatarLocked;
  const seed = previewing ? picked : me.avatar;
  const close = () => {
    setRedo(false);
    setPicked(null);
  };

  return (
    <div>
      <PageHeader title="Profile" lead="You on Pretty Print." />

      <Card as="section" aria-label="You" className="p-6 sm:p-8">
        <div className="flex flex-col items-center gap-x-10 gap-y-6 sm:flex-row sm:items-center">
          <div className="flex flex-none flex-col items-center gap-3 pt-2">
            <AvatarCircle seed={seed} preview={previewing} />
            <span className="font-hand text-[1.15rem] leading-none text-quiet" aria-live="polite">
              {creatureName(seed)}
            </span>
          </div>

          <div className="w-full min-w-0 flex-1">
            <h2 className="break-words font-hand text-[clamp(1.7rem,3vw,2.1rem)] leading-[1.1] text-text">{me.name}</h2>
            <p className="mt-1 break-all text-[0.95rem] text-quiet">{me.email}</p>

            <dl className="mt-5 grid gap-x-6 gap-y-4 sm:grid-cols-[auto_minmax(0,1fr)]">
              <Fact label="Your code">
                <IdChip code={me.code} />
              </Fact>
              <Fact label="Role">
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <RoleTag role={me.role} />
                  <span className="text-[0.9rem] font-normal text-quiet">{YOU_CAN[me.role]}</span>
                </span>
              </Fact>
            </dl>

            <p className="mt-6 flex items-start gap-2 border-t-2 border-dashed border-rule pt-4 text-[0.84rem] leading-snug text-faint">
              <PixelIcon name="info" size={12} className="mt-[3px] flex-none" />
              Your name and email come from Zitadel, so they change there.
            </p>
          </div>
        </div>
      </Card>

      <Section title="Your creature" className="mt-9">
        {me.avatarLocked ? (
          <p className="flex items-center gap-2 text-[0.92rem] text-quiet">
            <PixelIcon name="lock" size={14} className="text-faint" />
            Your avatar is set for good.
          </p>
        ) : (
          <AnimatePresence mode="wait" initial={false}>
            {redo ? (
              <motion.div key="pick" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} transition={{ duration: 0.18 }}>
                <AvatarPicker picked={picked} onPick={setPicked} onClose={close} />
              </motion.div>
            ) : (
              <motion.div key="ask" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}>
                <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <p className="max-w-[48ch] text-[0.94rem] text-quiet">
                    Your creature grew from your account. Fancy a different one? You can pick a new one <b className="font-semibold text-text">once</b>.
                  </p>
                  <Button icon="sparkle" onClick={() => setRedo(true)}>
                    Redo my avatar
                  </Button>
                </Card>
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </Section>
    </div>
  );
}
