import { describe, expect, it } from "vitest";
import { fleetModelShort, fleetTypeOf, fleetTypeText, fleetTypeTitle } from "../src/transit/fleetTypes.ts";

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
    expect(fleetTypeOf("2602")?.body).toBe("articulated");
  });

  it("Neoplan 15–49: csuklós, a klíma ritkán működik", () => {
    expect(fleetTypeOf("15")).toMatchObject({ body: "articulated", lowFloor: true, ac: "weak" });
    expect(fleetTypeOf("49")?.model).toContain("Neoplan");
    expect(fleetTypeText(fleetTypeOf("33")!)).toBe("csuklós · alacsony padló · a klíma ritkán működik");
  });

  it("2xx: Tatra-villamos", () => {
    expect(fleetTypeText(fleetTypeOf("202")!)).toBe("villamos · magas padló · nincs klíma");
    expect(fleetTypeOf("209")?.model).toBe("Tatra KT8D5");
  });

  it("4xx, 7xx, 8xx: magas padlós csuklós MAN SG263", () => {
    for (const id of ["427", "708", "793", "814"]) expect(fleetTypeText(fleetTypeOf(id)!)).toBe("csuklós · magas padló · nincs klíma");
    expect(fleetTypeTitle(fleetTypeOf("708")!)).toBe("MAN A75 SG263, 2002");
  });

  it("ismeretlen: lízingelt, egyéb, regionális, becsült menet", () => {
    for (const id of ["67", "65", "69", "1676", "hkir:LWA387", "~123", "", null]) expect(fleetTypeOf(id)).toBeNull();
  });

  it("felirat", () => {
    expect(fleetTypeText(fleetTypeOf("1650")!)).toBe("csuklós · alacsony padló · klíma");
    expect(fleetTypeText(fleetTypeOf("2201")!)).toBe("szóló · alacsony padló · klíma · elektromos");
    expect(fleetTypeText(fleetTypeOf("620")!)).toBe("villamos · alacsony padló · klíma");
  });

  it("rövid típusnév kódok nélkül", () => {
    expect(fleetModelShort(fleetTypeOf("27")!)).toBe("Neoplan Centroliner");
    expect(fleetModelShort(fleetTypeOf("1652")!)).toBe("MAN Lion's City");
    expect(fleetModelShort(fleetTypeOf("2602")!)).toBe("BYD B11U");
    expect(fleetModelShort(fleetTypeOf("2303")!)).toBe("Iveco Feniksbus");
    expect(fleetModelShort(fleetTypeOf("610")!)).toBe("Škoda 26T");
    expect(fleetModelShort(fleetTypeOf("750")!)).toBe("MAN SG263");
  });
});
