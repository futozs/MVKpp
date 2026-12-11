import { describe, expect, it } from "vitest";
import { mvkPlateOf } from "../src/transit/otp2Realtime.ts";

describe("MVK-rendszám a MÁV+ feliratából", () => {
  it("régi és új formátum", () => {
    expect(mvkPlateOf("REM855 (73)")).toBe("REM855");
    expect(mvkPlateOf("AAFB790 (708)")).toBe("AAFB790");
    expect(mvkPlateOf("NID-043")).toBe("NID043");
  });

  it("villamos, üres, hibás felirat: nincs rendszám", () => {
    expect(mvkPlateOf("000602 (602)")).toBeNull();
    expect(mvkPlateOf("")).toBeNull();
    expect(mvkPlateOf(null)).toBeNull();
    expect(mvkPlateOf("BUS")).toBeNull();
  });
});
