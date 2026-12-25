import { describe, expect, it } from "vitest";

import { activeNozzleOf, funBit, homedOf, hotendsOf, keepBothNozzles, nozzlesOf, rangesOf, readingsOf, supportOf, unpackTemp } from "@server/bambu/readings";
import type { PrinterState } from "@shared/printer-state";
import { measuresChamber, tempWords, temperaturesOf } from "@shared/printer-temps";

/** Packed the way newer firmware sends it: target in the high 16 bits, current in the low 16. */
const pack = (now: number, target: number) => target * 65536 + now;

/** A two-nozzle report like the H2C's (shape from ha-bambulab's notes), right nozzle in use. */
const h2c = (extruderState = 0x02) => ({
  nozzle_temper: 219.6,
  nozzle_target_temper: 220,
  bed_temper: 59.8,
  device: {
    extruder: {
      state: extruderState,
      info: [
        { id: 0, temp: pack(218, 220), snow: 259 },
        { id: 1, temp: pack(31, 0), snow: 3 },
      ],
    },
    bed: { info: { temp: pack(60, 65) }, state: 2 },
    ctc: { info: { temp: 38 }, state: 0 },
  },
});

describe("unpackTemp", () => {
  it("splits current (low word) and target (high word)", () => {
    expect(unpackTemp(14418140)).toEqual({ now: 220, target: 220 });
    expect(unpackTemp(6553700)).toEqual({ now: 100, target: 100 });
    expect(unpackTemp(5767327)).toEqual({ now: 159, target: 88 });
    expect(unpackTemp(43)).toEqual({ now: 43, target: 0 });
  });

  it("gives null for anything that is not a number", () => {
    expect(unpackTemp(undefined)).toBeNull();
    expect(unpackTemp("hot")).toBeNull();
    expect(unpackTemp(-5)).toBeNull();
    expect(unpackTemp(null)).toBeNull();
  });
});

describe("which nozzle is in use", () => {
  it("reads bits 4 to 7 of device.extruder.state: 0 right, 1 left", () => {
    expect(activeNozzleOf(h2c(0x02))).toBe(0);
    expect(activeNozzleOf(h2c(0x12))).toBe(1);
  });

  it("is unknown while it changes nozzles (15) or when it has not said", () => {
    expect(activeNozzleOf(h2c(0xf2))).toBeNull();
    expect(activeNozzleOf({ nozzle_temper: 25 })).toBeNull();
  });
});

describe("readingsOf", () => {
  it("decodes both nozzles of a two-nozzle printer, the bed and the chamber", () => {
    expect(readingsOf(h2c())).toEqual({
      nozzleTemp: 218,
      nozzleTarget: 220,
      bedTemp: 60,
      bedTarget: 65,
      chamberTemp: 38,
      chamberTarget: 0,
      nozzles: [
        { id: 0, temp: 218, target: 220, diameter: null },
        { id: 1, temp: 31, target: 0, diameter: null },
      ],
      activeNozzle: 0,
      hotends: [],
    });
  });

  it("follows the nozzle in use for the single nozzle reading", () => {
    const left = readingsOf(h2c(0x12));
    expect(left.nozzleTemp).toBe(31);
    expect(left.nozzleTarget).toBe(0);
  });

  it("falls back to the plain fields on older reports", () => {
    expect(readingsOf({ nozzle_temper: 24.5, nozzle_target_temper: 0, bed_temper: 23.1, bed_target_temper: 55, chamber_temper: 27 })).toEqual({
      nozzleTemp: 24.5,
      nozzleTarget: 0,
      bedTemp: 23.1,
      bedTarget: 55,
      chamberTemp: 27,
      chamberTarget: null,
      nozzles: [],
      activeNozzle: null,
      hotends: [],
    });
  });

  it("uses the plain nozzle fields while a two-nozzle printer is changing nozzles", () => {
    const switching = readingsOf(h2c(0xf2));
    expect(switching.nozzleTemp).toBe(219.6);
    expect(switching.nozzles).toHaveLength(2);
  });

  it("leaves out what is missing and skips broken nozzle entries", () => {
    const r = readingsOf({ device: { extruder: { info: [{ id: 0 }, { id: 7, temp: 99 }, "x", { id: 0, temp: pack(25, 0) }] } } });
    expect(r.nozzles).toEqual([{ id: 0, temp: 25, target: 0, diameter: null }]);
    expect(r.nozzleTemp).toBe(25);
    expect(r.bedTemp).toBeNull();
    expect(r.chamberTemp).toBeNull();
  });
});

describe("keepBothNozzles", () => {
  it("merges a partial nozzle list by id instead of dropping the other nozzle", () => {
    const merged = h2c() as Record<string, unknown>;
    const patch = { device: { extruder: { info: [{ id: 1, temp: pack(150, 220) }] } } };
    keepBothNozzles(merged, patch);
    expect(nozzlesOf(patch)).toEqual([
      { id: 0, temp: 218, target: 220, diameter: null },
      { id: 1, temp: 150, target: 220, diameter: null },
    ]);
  });

  it("leaves reports without a nozzle list alone", () => {
    const patch = { bed_temper: 30 };
    keepBothNozzles(h2c(), patch);
    expect(patch).toEqual({ bed_temper: 30 });
  });
});

describe("rangesOf", () => {
  it("reads the heater limits the printer reports", () => {
    expect(rangesOf({ nozzle_temp_range: [0, 350], bed_temp_range: [0, 120] })).toEqual({ nozzle: [0, 350], bed: [0, 120] });
  });

  it("ignores missing or broken ranges", () => {
    expect(rangesOf({})).toEqual({ nozzle: null, bed: null });
    expect(rangesOf({ nozzle_temp_range: [300], bed_temp_range: ["a", 2] })).toEqual({ nozzle: null, bed: null });
    expect(rangesOf({ nozzle_temp_range: [300, 20] })).toEqual({ nozzle: null, bed: null });
  });
});

describe("homedOf", () => {
  it("reads X, Y and Z from bits 0 to 2 of home_flag", () => {
    expect(homedOf({ home_flag: -1066934785 })).toEqual({ x: true, y: true, z: true });
    expect(homedOf({ home_flag: 0b1000 })).toEqual({ x: false, y: false, z: false });
    expect(homedOf({ home_flag: 0b1101 })).toEqual({ x: true, y: false, z: true });
  });

  it("counts 0 as homed, as Bambu Studio does, and missing as unknown", () => {
    expect(homedOf({ home_flag: 0 })).toEqual({ x: true, y: true, z: true });
    expect(homedOf({})).toBeNull();
  });
});

describe("supportOf", () => {
  it("reads MQTT homing (bit 32) and axis control (bit 38) from fun", () => {
    const bit = (n: number) => (BigInt(1) << BigInt(n)).toString(16);
    expect(funBit({ fun: bit(32) }, 32)).toBe(true);
    expect(supportOf({ fun: bit(32) })).toMatchObject({ mqttHoming: true, mqttAxis: false });
    expect(supportOf({ fun: bit(38) })).toMatchObject({ mqttHoming: false, mqttAxis: true });
    expect(supportOf({ fun: "zz" })).toMatchObject({ mqttHoming: false, mqttAxis: false });
  });

  it("reads MQTT bed control from bit 39", () => {
    const bit = (n: number) => (BigInt(1) << BigInt(n)).toString(16);
    expect(supportOf({ fun: bit(39) }).mqttBed).toBe(true);
    expect(supportOf({ fun: bit(38) }).mqttBed).toBe(false);
  });

  it("calls it the new protocol only with cfg, fun, aux and stat all there", () => {
    expect(supportOf({ cfg: "1", fun: "0", aux: "0", stat: "0" }).newProtocol).toBe(true);
    expect(supportOf({ cfg: "1", fun: "0", aux: "0" }).newProtocol).toBe(false);
  });

  it("counts extruders from the low bits of device.extruder.state, else the nozzle list, else one", () => {
    expect(supportOf(h2c()).extruders).toBe(2);
    expect(supportOf({ device: { extruder: { info: [{ id: 0, temp: 1 }, { id: 1, temp: 1 }] } } }).extruders).toBe(2);
    expect(supportOf({ nozzle_temper: 20 }).extruders).toBe(1);
  });
});

describe("temperaturesOf", () => {
  const base: PrinterState = {
    connection: "online",
    error: null,
    lastReportAt: 0,
    gcodeState: "RUNNING",
    percent: 40,
    remainingMinutes: 20,
    layer: 10,
    totalLayers: 100,
    subtask: "P-ABCDE",
    printError: null,
    nozzleTemp: 217.6,
    bedTemp: 59.6,
    trays: [],
    trayNow: null,
    commandsAllowed: true,
  };

  it("shows both nozzles, left first, the one in use marked, then bed and chamber", () => {
    const live: PrinterState = { ...base, ...readingsOf(h2c()) };
    expect(temperaturesOf(live, "H2C")).toEqual([
      { key: "left", label: "Left nozzle", now: 31, target: null, inUse: false },
      { key: "right", label: "Right nozzle", now: 218, target: 220, inUse: true },
      { key: "bed", label: "Bed", now: 60, target: 65 },
      { key: "chamber", label: "Chamber", now: 38, target: null },
    ]);
  });

  it("shows one nozzle and rounds, with no target when the heater is off", () => {
    expect(temperaturesOf({ ...base, nozzleTarget: 220, bedTarget: 0 }, "P2S")).toEqual([
      { key: "nozzle", label: "Nozzle", now: 218, target: 220 },
      { key: "bed", label: "Bed", now: 60, target: null },
    ]);
  });

  it("works on a state from before the new readings, and hides what is missing", () => {
    expect(temperaturesOf({ ...base, bedTemp: null }, "P2S")).toEqual([{ key: "nozzle", label: "Nozzle", now: 218, target: null }]);
    expect(temperaturesOf({ ...base, nozzleTemp: null, bedTemp: null }, "P2S")).toEqual([]);
  });

  it("leaves out the chamber on printers without a sensor", () => {
    expect(measuresChamber("P1S")).toBe(false);
    expect(measuresChamber("A1 mini")).toBe(false);
    expect(measuresChamber("H2C")).toBe(true);
    expect(measuresChamber("P2S")).toBe(true);
    expect(temperaturesOf({ ...base, chamberTemp: 5 }, "P1S").map((r) => r.key)).toEqual(["nozzle", "bed"]);
  });

  it("words a reading as now / target °C", () => {
    expect(tempWords({ now: 218, target: 220 })).toBe("218 / 220 °C");
    expect(tempWords({ now: 25, target: null })).toBe("25 °C");
  });
});

describe("hotendsOf", () => {
  it("lists the mounted nozzles and every one in the rack", () => {
    const print = {
      device: {
        nozzle: {
          info: [
            { id: 1, diameter: 0.6, type: "HH01", wear: 3 },
            { id: 0, diameter: 0.4, type: "HS" },
            { id: 17, diameter: "0.4", type: "HS", wear: 0 },
            { id: 18, diameter: 0, type: "" },
            { type: "HS" },
          ],
        },
      },
    };
    expect(hotendsOf(print)).toEqual([
      { id: 0, diameter: 0.4, type: "HS", wear: null, mounted: 0 },
      { id: 1, diameter: 0.6, type: "HH01", wear: 3, mounted: 1 },
      { id: 17, diameter: 0.4, type: "HS", wear: 0, mounted: null },
      { id: 18, diameter: null, type: null, wear: null, mounted: null },
    ]);
  });
  it("is empty without a nozzle list", () => {
    expect(hotendsOf({ nozzle_diameter: "0.4" })).toEqual([]);
  });
});
