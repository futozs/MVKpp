import { describe, expect, it } from "vitest";
import { defaultMonth, monthRange, prevMonth } from "../src/reliability.ts";

describe("havi megbízhatóság: hónap-tartomány", () => {
  it("lezárt hónap: első és utolsó nap", () => {
    expect(monthRange("2026-11", "2026-12-11")).toEqual({ month: "2026-11", from: "2026-11-01", to: "2026-11-30", partial: false });
    expect(monthRange("2028-02", "2028-04-01")?.to).toBe("2028-02-29");
  });

  it("a folyó hónap a tegnapi napig számol", () => {
    expect(monthRange("2026-12", "2026-12-11")).toEqual({ month: "2026-12", from: "2026-12-01", to: "2026-12-10", partial: true });
  });

  it("hónap első napján a folyó hónapnak még nincs lezárt napja: az előző a kezdő", () => {
    expect(monthRange("2026-12", "2026-12-01")).toBeNull();
    expect(defaultMonth("2026-12-01")).toBe("2026-11");
    expect(defaultMonth("2026-12-02")).toBe("2026-12");
  });

  it("hibás hónap", () => {
    expect(monthRange("2026-13", "2026-12-11")).toBeNull();
    expect(monthRange("abc", "2026-12-11")).toBeNull();
  });

  it("előző hónap évváltáskor", () => {
    expect(prevMonth("2027-01")).toBe("2026-12");
    expect(prevMonth("2026-10")).toBe("2026-09");
  });
});
