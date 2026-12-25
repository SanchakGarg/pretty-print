import { afterEach, describe, expect, it, vi } from "vitest";

import { PretendLink } from "@server/bambu/pretend";
import { isPretend, linkConfigKey, linkConfigured } from "@server/links/config";

const row = { link: "bambu", host: null, serial: null, accessCode: null, apiKey: null, port: null, cameraUrl: null, model: "Bambu Lab H2C", nozzle: "0.4" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("which printers are made up", () => {
  it("only with PRETEND_PRINTERS=1, and only Bambu printers with no details", () => {
    expect(isPretend(row)).toBe(false);
    expect(linkConfigured(row)).toBe(false);
    vi.stubEnv("PRETEND_PRINTERS", "1");
    expect(isPretend(row)).toBe(true);
    expect(linkConfigured(row)).toBe(true);
    expect(linkConfigKey(row)).toBe("pretend|Bambu Lab H2C|0.4");
    expect(isPretend({ ...row, host: "10.0.0.5", serial: "S", accessCode: "A" })).toBe(false);
    expect(isPretend({ ...row, link: "moonraker" })).toBe(false);
  });
});

describe("PretendLink", () => {
  it("comes online as an H2C with both nozzles and spools on each", () => {
    const link = new PretendLink({ twoNozzles: true, nozzle: 0.4 });
    link.start();
    expect(link.state.connection).toBe("online");
    expect(link.state.gcodeState).toBe("IDLE");
    expect(link.state.commandsAllowed).toBe(true);
    expect(link.state.nozzles?.map((n) => n.diameter)).toEqual([0.4, 0.4]);
    expect(new Set(link.state.trays.map((t) => t.extruder))).toEqual(new Set([0, 1]));
    link.stop();
  });

  it("answers a print with success, then runs it to the end", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PRETEND_PRINT_MINUTES", "1");
    const link = new PretendLink({ twoNozzles: false, nozzle: 0.4 });
    link.start();
    expect(link.state.trays.filter((t) => t.type)).toHaveLength(3);
    const ack = link.command("project_file", { subtask_name: "P-TEST01", ams_mapping: [0] });
    await vi.advanceTimersByTimeAsync(200);
    await expect(ack).resolves.toMatchObject({ result: "success" });
    expect(link.state.gcodeState).toBe("PREPARE");
    expect(link.state.subtask).toBe("P-TEST01");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(link.state.gcodeState).toBe("RUNNING");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(link.state.gcodeState).toBe("FINISH");
    expect(link.state.percent).toBe(100);
    link.stop();
  });
});
