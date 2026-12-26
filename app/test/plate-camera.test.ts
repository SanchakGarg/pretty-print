/** A plate's page shows its printer's camera only while that plate, sent from here, is printing on it. */
import { describe, expect, it } from "vitest";

describe("plate camera", () => {
  it("is open only while the plate it was sent as is printing", async () => {
    process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";
    const { plateCameraRefusal } = await import("@server/routes/plates");
    const sent = { status: "printing", taskName: "P-ABCD" } as const;
    expect(plateCameraRefusal(sent, "P-ABCD")).toBeNull();
    // Paused prints stay "printing"; an offline printer has no subtask, and the camera itself then says why.
    expect(plateCameraRefusal(sent, null)).toBeNull();
    expect(plateCameraRefusal(sent, "someone-elses-print")).not.toBeNull();
    expect(plateCameraRefusal({ status: "printing", taskName: null }, null)).not.toBeNull();
    for (const status of ["draft", "slicing", "ready", "sending", "printed", "failed", "cancelled"] as const)
      expect(plateCameraRefusal({ status, taskName: "P-ABCD" }, "P-ABCD"), status).not.toBeNull();
  });

  it("does not open the printer's own camera route to makers", async () => {
    process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";
    const { makerMay } = await import("@server/routes/printers");
    expect(makerMay("GET", "/api/printers/M-ABCD/camera")).toBe(false);
  });
});
