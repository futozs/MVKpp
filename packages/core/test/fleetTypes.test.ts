import { describe, expect, it } from "vitest";
import { fleetTypeOf, fleetTypeText } from "../src/transit/fleetTypes.ts";

describe("járműtípus pályaszámból", () => {
  it("a 2016-os MAN-ok: 1640-ig szóló, 1641-től csuklós", () => {
    expect(fleetTypeOf("1640")?.body).toBe("solo");
    expect(fleetTypeOf("1641")?.body).toBe("articulated");
    expect(fleetTypeOf("1675")?.body).toBe("articulated");
  });

  it("villamos, midi, BYD", () => {
    expect(fleetTypeOf("618")?.body).toBe("tram");
    expect(fleetTypeOf("2303")?.body).toBe("midi");
    expect(fleetTypeOf("2205")?.electric).toBe(true);
    expect(fleetTypeOf("2602")).toMatchObject({ body: "articulated", sure: false });
  });

  it("ismeretlen: két számjegyű, lízingelt, 7xx, regionális, becsült menet", () => {
    for (const id of ["67", "15", "708", "202", "1676", "hkir:LWA387", "~123", "", null]) expect(fleetTypeOf(id)).toBeNull();
  });

  it("felirat", () => {
    expect(fleetTypeText(fleetTypeOf("1650")!)).toBe("csuklós · alacsony padló · klíma");
    expect(fleetTypeText(fleetTypeOf("2201")!)).toBe("szóló · alacsony padló · klíma · elektromos");
    expect(fleetTypeText(fleetTypeOf("620")!)).toBe("villamos · alacsony padló · klíma");
  });
});
