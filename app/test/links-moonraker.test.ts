import { describe, expect, it } from "vitest";

import { moonrakerState, toolheadGcode, withSubType } from "../src/server/links/moonraker";
import { knownFamily } from "../src/shared/tray-match";

const idle = {
  print_stats: { state: "standby", filename: "" },
  webhooks: { state: "ready" },
  heater_bed: { temperature: 24, target: 0 },
  extruder: { temperature: 25, target: 0 },
  toolhead: { extruder: "extruder", homed_axes: "xyz" },
};

describe("moonrakerState", () => {
  it("maps standby to IDLE", () => {
    const s = moonrakerState(idle);
    expect(s.gcodeState).toBe("IDLE");
    expect(s.percent).toBeNull();
    expect(s.homed).toEqual({ x: true, y: true, z: true });
    expect(s.commandsAllowed).toBe(true);
    expect(s.toolheads).toBeUndefined();
  });

  it("maps printing at 37% with layers and a clean file name", () => {
    const s = moonrakerState({
      ...idle,
      print_stats: {
        state: "printing",
        filename: "plates/P-AB12CD.gcode",
        print_duration: 740,
        info: { current_layer: 12, total_layer: 80 },
      },
      display_status: { progress: 0.37 },
      extruder: { temperature: 210.4, target: 210 },
    });
    expect(s.gcodeState).toBe("RUNNING");
    expect(s.percent).toBe(37);
    expect(s.layer).toBe(12);
    expect(s.totalLayers).toBe(80);
    expect(s.subtask).toBe("P-AB12CD");
    expect(s.remainingMinutes).toBe(Math.round((740 / 0.37 - 740) / 60));
    expect(s.nozzleTemp).toBe(210.4);
    expect(s.nozzleTarget).toBe(210);
  });

  it("falls back to the sd card progress and gives no estimate under 1%", () => {
    const s = moonrakerState({
      ...idle,
      print_stats: { state: "printing", print_duration: 10 },
      virtual_sdcard: { progress: 0.005 },
    });
    expect(s.percent).toBe(1);
    expect(s.remainingMinutes).toBeNull();
  });

  it("maps paused, complete and cancelled", () => {
    expect(
      moonrakerState({ ...idle, print_stats: { state: "paused" } }).gcodeState,
    ).toBe("PAUSE");
    expect(
      moonrakerState({ ...idle, print_stats: { state: "complete" } })
        .gcodeState,
    ).toBe("FINISH");
    expect(
      moonrakerState({ ...idle, print_stats: { state: "cancelled" } })
        .gcodeState,
    ).toBe("FAILED");
  });

  it("maps a firmware shutdown to FAILED with a message, and startup to PREPARE", () => {
    const s = moonrakerState({
      ...idle,
      webhooks: {
        state: "shutdown",
        state_message: "Lost communication with MCU",
      },
    });
    expect(s.gcodeState).toBe("FAILED");
    expect(s.error).toBe("Lost communication with MCU");
    expect(s.firmwareDown).toBe(true);
    expect(moonrakerState(idle).firmwareDown).toBe(false);
    expect(
      moonrakerState({ ...idle, webhooks: { state: "startup" } }).gcodeState,
    ).toBe("PREPARE");
  });

  it("reports every toolhead and the active nozzle on a multi-extruder printer", () => {
    const s = moonrakerState({
      ...idle,
      toolhead: { extruder: "extruder1", homed_axes: "xy" },
      extruder: { temperature: 30, target: 0 },
      extruder1: { temperature: 220, target: 225 },
      extruder2: { temperature: 28, target: 0 },
      filament_detect: {
        channels: [
          {},
          { filament_type: "PLA", color: "ff6a13", vendor: "Snapmaker" },
        ],
      },
    });
    expect(s.nozzleTemp).toBe(220);
    expect(s.nozzleTarget).toBe(225);
    expect(s.activeNozzle).toBe(1);
    expect(s.nozzles).toHaveLength(3);
    expect(s.homed).toEqual({ x: true, y: true, z: false });
    expect(s.toolheads?.map((t) => t.active)).toEqual([false, true, false]);
    expect(s.toolheads?.[1]).toMatchObject({
      index: 1,
      temp: 220,
      target: 225,
      filament: { type: "PLA", colour: "#FF6A13", name: "Snapmaker" },
    });
    expect(s.toolheads?.[0]?.filament).toBeNull();
  });

  const parked = {
    state: "PARKED",
    park_pin: true,
    active_pin: false,
    switch_count: 3,
    nozzle_diameter: 0.4,
  };
  const u1 = {
    ...idle,
    toolhead: { extruder: "extruder3", homed_axes: "xyz" },
    extruder: { temperature: 21, target: 0, extruder_index: 0, ...parked },
    extruder1: { temperature: 22, target: 0, extruder_index: 1, ...parked },
    extruder2: { temperature: 23, target: 180, extruder_index: 2, ...parked },
    extruder3: {
      temperature: 210,
      target: 220,
      extruder_index: 3,
      ...parked,
      state: "ACTIVE",
      nozzle_diameter: 0.6,
    },
    print_task_config: {
      filament_vendor: ["Generic", "Generic", "Snapmaker", "Generic"],
      filament_type: ["PLA", "PLA", "PETG", "PLA"],
      filament_sub_type: ["", "", "", "Silk"],
      filament_color_rgba: ["8BD5EEFF", "E72F1DFF", "F8F81CFF", "FFFFFFFF"],
      filament_exist: [true, true, true, false],
    },
    "filament_feed left": {
      extruder0: { filament_detected: true, channel_state: "load_finish" },
      extruder1: { filament_detected: false, channel_state: "idle" },
    },
    "filament_feed right": {
      extruder2: { filament_detected: true, channel_state: "load_finish" },
    },
    "filament_motion_sensor e3_filament": {
      filament_detected: true,
      enabled: true,
    },
    filament_detect: { info: [{ VENDOR: "NONE", MAIN_TYPE: "NONE" }] },
  };

  it("keeps the material when a U1 spool has a sub-type, so SnapSpeed PLA is still PLA", () => {
    expect(withSubType("PLA", "SnapSpeed")).toBe("PLA SnapSpeed");
    expect(knownFamily(withSubType("PLA", "SnapSpeed"))).toBe("PLA");
    expect(withSubType("PLA", "Silk")).toBe("PLA Silk");
    expect(withSubType("PLA", "")).toBe("PLA");
    expect(withSubType("PLA", null)).toBe("PLA");
    expect(withSubType("PLA", "pla")).toBe("PLA");
    expect(withSubType("PLA", "PLA-CF")).toBe("PLA-CF");
    expect(withSubType(null, "SnapSpeed")).toBeNull();
    const t = moonrakerState({
      ...u1,
      print_task_config: { ...u1.print_task_config, filament_vendor: ["Snapmaker", "Generic", "Snapmaker", "Generic"], filament_sub_type: ["SnapSpeed", "", "", "Silk"] },
    }).toolheads!;
    expect(t[0]!.filament).toMatchObject({ type: "PLA SnapSpeed", name: "Snapmaker" });
  });

  it("reads a Snapmaker U1's toolheads from print_task_config, the feed channels and the motion sensors", () => {
    const t = moonrakerState(u1).toolheads!;
    expect(t).toHaveLength(4);
    expect(t[0]).toMatchObject({
      index: 0,
      active: false,
      parked: true,
      state: "PARKED",
      loaded: true,
      feed: "load_finish",
      nozzle: 0.4,
      filament: { type: "PLA", colour: "#8BD5EE", name: "Generic" },
    });
    expect(t[1]).toMatchObject({
      loaded: false,
      feed: "idle",
      filament: { colour: "#E72F1D" },
    });
    expect(t[2]).toMatchObject({
      target: 180,
      filament: { type: "PETG", name: "Snapmaker", colour: "#F8F81C" },
    });
    expect(t[3]).toMatchObject({
      active: true,
      parked: false,
      state: "ACTIVE",
      loaded: true,
      feed: null,
      nozzle: 0.6,
      filament: null,
    });
  });

  it("has no active toolhead when toolhead.extruder is empty, and falls back to RFID data", () => {
    const { print_task_config: _drop, ...rest } = u1;
    const t = moonrakerState({
      ...rest,
      toolhead: { extruder: "", homed_axes: "xyz" },
      filament_detect: {
        info: [
          { VENDOR: "Snapmaker", MAIN_TYPE: "ABS", RGB_1: 0x112233 },
          { VENDOR: "NONE", MAIN_TYPE: "NONE" },
        ],
      },
    }).toolheads!;
    expect(t.some((x) => x.active)).toBe(false);
    expect(t[0]?.filament).toEqual({
      type: "ABS",
      colour: "#112233",
      name: "Snapmaker",
    });
    expect(t[1]?.filament).toBeNull();
  });
});

describe("toolheadGcode", () => {
  it("names pick and park after the extruder object", () => {
    expect(toolheadGcode(0, { kind: "pick" })).toEqual(["PICK_EXTRUDER"]);
    expect(toolheadGcode(1, { kind: "pick" })).toEqual(["PICK_EXTRUDER1"]);
    expect(toolheadGcode(3, { kind: "pick" })).toEqual(["PICK_EXTRUDER3"]);
    expect(toolheadGcode(0, { kind: "park" })).toEqual(["PARK_EXTRUDER"]);
    expect(toolheadGcode(2, { kind: "park" })).toEqual(["PARK_EXTRUDER2"]);
  });
  it("sets a temperature per tool", () => {
    expect(toolheadGcode(2, { kind: "temp", celsius: 210 })).toEqual([
      "M104 S210 T2",
    ]);
    expect(toolheadGcode(0, { kind: "temp", celsius: 0 })).toEqual([
      "M104 S0 T0",
    ]);
  });
  it("loads and unloads in two stages", () => {
    expect(toolheadGcode(2, { kind: "load" })).toEqual([
      "AUTO_FEEDING EXTRUDER=2 LOAD=1 STAGE=prepare",
      "AUTO_FEEDING EXTRUDER=2 LOAD=1 STAGE=doing",
    ]);
    expect(toolheadGcode(1, { kind: "unload" })).toEqual([
      "AUTO_FEEDING EXTRUDER=1 UNLOAD=1 STAGE=prepare",
      "AUTO_FEEDING EXTRUDER=1 UNLOAD=1 STAGE=doing",
    ]);
  });
  it("refuses a bad index", () => {
    expect(() => toolheadGcode(-1, { kind: "pick" })).toThrow();
  });
});
