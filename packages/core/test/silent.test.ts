import { describe, expect, it } from "vitest";
import { silentPose } from "../src/silent.ts";
import type { StopAlong } from "../src/gtfs/feed.ts";

const M = 1_000_000;
// 3 megálló: 0 m (08:00 indul), 1200 m (08:03 érk., 08:03:30 indul), 3000 m (08:08 érk.)
const stops: StopAlong[] = [
  { stopId: "A", arr: 8 * 3600, dep: 8 * 3600, seq: 1, alongM: 0 },
  { stopId: "B", arr: 8 * 3600 + 180, dep: 8 * 3600 + 210, seq: 2, alongM: 1200 },
  { stopId: "C", arr: 8 * 3600 + 480, dep: 8 * 3600 + 480, seq: 3, alongM: 3000 },
];
const t = (s: number) => M + 8 * 3600 + s;
const noDelay = () => 0;

describe("jel nélküli menet becsült helye", () => {
  it("jel nélkül a menetrend szerint halad, a megállóban vár", () => {
    expect(silentPose(stops, M, noDelay, null, t(-30))?.alongM).toBe(0);
    expect(silentPose(stops, M, noDelay, null, t(90))?.alongM).toBe(600);
    const atB = silentPose(stops, M, noDelay, null, t(195));
    expect(atB?.alongM).toBe(1200);
    expect(atB?.speedMs).toBe(0);
    expect(atB?.nextIdx).toBe(2);
  });

  it("a várható késéssel később ér oda", () => {
    expect(silentPose(stops, M, () => 60, null, t(90))?.alongM).toBe(200);
  });

  it("az utolsó ismert ponttól megy tovább, sosem visszafelé", () => {
    // 08:02-kor 1500 m-en volt (B után, késve indult volna): onnan a C felé
    const p = silentPose(stops, M, noDelay, { alongM: 1500, ts: t(120) }, t(240));
    expect(p!.alongM).toBeGreaterThanOrEqual(1500);
    expect(p!.nextIdx).toBe(2);
  });

  it("a végállomás után rövid ideig marad, aztán eltűnik", () => {
    expect(silentPose(stops, M, noDelay, null, t(500))?.alongM).toBe(3000);
    expect(silentPose(stops, M, noDelay, null, t(600))).toBeNull();
  });

  it("a pálya a mostani helyről indul és előre halad", () => {
    const p = silentPose(stops, M, noDelay, null, t(60))!;
    expect(p.k[0]).toEqual([400, 0]);
    for (let i = 1; i < p.k.length; i++) {
      expect(p.k[i][0]).toBeGreaterThanOrEqual(p.k[i - 1][0]);
      expect(p.k[i][1]).toBeGreaterThan(p.k[i - 1][1]);
    }
  });
});
