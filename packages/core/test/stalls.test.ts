import { describe, expect, it } from "vitest";
import { findStalls, groupStalls } from "../src/stalls.ts";

const LAT = 48.1;
const at = (m: number) => 20.7 + m / (111_320 * Math.cos((LAT * Math.PI) / 180));
/** 15 mp-enként egy pont; a `pos` percenként adja a helyet méterben */
const series = (minutes: number, pos: (min: number) => number, t0 = 1000) =>
  Array.from({ length: minutes * 4 + 1 }, (_, i) => ({ ts: t0 + i * 15, lat: LAT, lon: at(pos(i / 4)) }));

describe("findStalls", () => {
  it("a 12 percig egy helyben álló busz lerobbanás", () => {
    const pings = [...series(3, (m) => m * 400), ...series(12, () => 1200, 1000 + 3 * 60 + 15)];
    const s = findStalls(pings);
    expect(s).toHaveLength(1);
    expect(s[0].to - s[0].from).toBeGreaterThanOrEqual(600);
  });

  it("a 10 percen át alig haladó busz is (100 m alatt)", () => {
    expect(findStalls(series(11, (m) => m * 9))).toHaveLength(1);
  });

  it("a rendesen haladó busz nem", () => {
    expect(findStalls(series(15, (m) => m * 300))).toHaveLength(0);
  });

  it("a rövid araszolással megszakított két hosszú állás egy eset", () => {
    const pings = [...series(11, () => 0), ...series(1, (m) => 200 * m, 1000 + 11 * 60 + 15), ...series(11, () => 200, 1000 + 12 * 60 + 30)];
    expect(findStalls(pings)).toHaveLength(1);
  });

  it("jel nélkül nem tudjuk, hogy állt-e: a kiesés megszakítja", () => {
    const pings = [...series(6, () => 0), ...series(6, () => 0, 1000 + 6 * 60 + 300)];
    expect(findStalls(pings)).toHaveLength(0);
  });
});

describe("groupStalls", () => {
  const st = (vehicleId: string, from: number, to: number, m: number) => ({ vehicleId, from, to, lat: LAT, lon: at(m) });

  it("az egyszerre, egymás mögött álló járművek egy akadály", () => {
    const g = groupStalls([st("620", 0, 2900, 0), st("610", 300, 2400, 80), st("624", 600, 1300, 2500)]);
    expect(g.map((x) => x.map((s) => s.vehicleId))).toEqual([["620", "610"], ["624"]]);
  });

  it("ugyanott, de más időben álló járművek külön esetek", () => {
    expect(groupStalls([st("1615", 0, 700, 0), st("1632", 900, 1600, 20)])).toHaveLength(2);
  });

  it("ugyanannak a járműnek két állása nem akadály", () => {
    const g = groupStalls([st("620", 0, 700, 0), st("620", 800, 1600, 50)]);
    expect(g.every((x) => x.length === 1)).toBe(true);
  });
});
