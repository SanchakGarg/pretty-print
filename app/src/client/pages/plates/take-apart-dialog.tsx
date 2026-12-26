import { useTakeApart } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { Dialog } from "@client/ui/overlay";
import { useToast } from "@client/ui/toast";

/** Deleting is for plates that have not reached the printer. */
export const CAN_TAKE_APART = new Set(["draft", "slicing", "ready", "failed"]);

/** Asks before deleting a plate: its copies go back to waiting, and the plate is gone. */
export function TakeApartDialog({
  plate,
  open,
  onClose,
  onDone,
}: {
  plate: { code: string; objectCount: number };
  open: boolean;
  onClose: () => void;
  onDone?: () => void;
}) {
  const toast = useToast();
  const takeApart = useTakeApart();
  const copies = plate.objectCount;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Delete ${plate.code}?`}
      footer={
        <>
          <Button onClick={onClose}>Keep it</Button>
          <Button
            kind="danger"
            icon="trash"
            busy={takeApart.isPending && "Deleting"}
            onClick={() =>
              // A promise, not mutate's callbacks: the caller may leave the page as soon as it is done.
              void takeApart.mutateAsync(plate.code).then(
                () => {
                  onClose();
                  onDone?.();
                },
                (error: unknown) => toast.oops(error),
              )
            }
          >
            Delete plate
          </Button>
        </>
      }
    >
      <p className="text-quiet">
        {copies === 0 ? "Nothing is on it." : copies === 1 ? "Its one copy goes back to waiting," : `All ${copies} copies on it go back to waiting,`}
        {copies > 0 && " at their old place in the queue."} The plate and its sliced file are deleted for good.
      </p>
    </Dialog>
  );
}
