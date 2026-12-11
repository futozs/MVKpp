import { describe, expect, it } from "vitest";
import { GAP_M, holdBehind, type Mover } from "@/components/map/noOvertake";
import type { ShapeLine } from "@/components/map/onboard";

// Egyenes út kelet felé (Miskolc szélességén), 2 km, 10 m-enként.
const LAT = 48.1;
const M_LON = 111_320 * Math.cos((LAT * Math.PI) / 180);
const lonAt = (x: number) => 20.7 + x / M_LON;
function line(points: [number, number][]): ShapeLine {
  const cum = [0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    cum.push(cum[i - 1] + Math.hypot((b[0] - a[0]) * 110_540, (b[1] - a[1]) * M_LON));
  }
  return { pts: points, cum };
}
const straight = line(Array.from({ length: 201 }, (_, i): [number, number] => [LAT, lonAt(i * 10)]));
// 1 km-ig közös, onnan dél felé fordul
const turning = line([
  ...Array.from({ length: 101 }, (_, i): [number, number] => [LAT, lonAt(i * 10)]),
  ...Array.from({ length: 100 }, (_, i): [number, number] => [LAT - ((i + 1) * 10) / 110_540, lonAt(1000)]),
]);
const at = (x: number): [number, number] => [LAT, lonAt(x)];

function mover(key: string, shape: ShapeLine, along: number, fixAlong: number, prevAlong: number | null = null): Mover<string> {
  return { key, shape, along, prevAlong, fixAlong, fix: at(fixAlong), at: at(along) };
}

describe("egymás mögött haladó buszok", () => {
  it("a hátsó becslése nem megy át az elsőn", () => {
    const front = mover("14", straight, 500, 480);
    const back = mover("44", straight, 520, 420);
    const held = holdBehind([front, back]);
    expect(held.get("44")).toBeCloseTo(500 - GAP_M, 0);
    expect(held.has("14")).toBe(false);
  });

  it("ha a valós jel szerint már megelőzte, mehet", () => {
    const front = mover("14", straight, 500, 480);
    const back = mover("44", straight, 560, 540);
    expect(holdBehind([front, back]).size).toBe(0);
  });

  it("ha az elöl lévő útja hamarosan elválik (lefordul), az előzés megengedett", () => {
    // a 31-es (elöl) 980 m-nél jár, 1000 m-nél lefordul: a 14-es mehet tovább egyenesen
    const front = mover("31", turning, 980, 960);
    const back = mover("14", straight, 995, 900);
    expect(holdBehind([front, back]).size).toBe(0);
  });

  it("nem tolat: ha már elöl rajzoltuk, ott vár", () => {
    const front = mover("14", straight, 500, 480);
    const back = mover("44", straight, 520, 420, 510);
    expect(holdBehind([front, back]).get("44")).toBe(510);
  });

  it("távoli buszok nem hatnak egymásra", () => {
    const front = mover("14", straight, 1500, 1480);
    const back = mover("44", straight, 520, 420);
    expect(holdBehind([front, back]).size).toBe(0);
  });
});
