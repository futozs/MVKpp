import { describe, expect, it } from "vitest";
import { fingerprintOf, normalizeMessage, topFrame } from "@mvk/db/errors";

describe("hiba-ujjlenyomat", () => {
  it("a számok, azonosítók és címek nem bontják külön ugyanazt a hibát", () => {
    expect(normalizeMessage("GET /engine/trip/4512 sikertelen 503")).toBe(normalizeMessage("GET /engine/trip/77 sikertelen 502"));
    expect(normalizeMessage("felhasználó 0b4c2a1e-9f3d-4c1a-8e2b-1234567890ab nem található")).toContain("<id>");
    expect(normalizeMessage("fetch https://mvk.futozs.hu/x?y=1 hiba")).toBe("fetch <url> hiba");
  });

  it("a verem legfelső saját kerete számít, sor és oszlop nélkül", () => {
    const stack = "Error: x\n    at Object.<anonymous> (node:internal/foo:1:1)\n    at plan (/app/apps/worker/src/planner.ts:120:15)\n    at run (/app/apps/worker/src/http/v3.ts:40:3)";
    expect(topFrame(stack)).toBe("plan@apps/worker/src/planner.ts");
    const moved = stack.replace("120:15", "131:9");
    const a = { source: "worker" as const, level: "error" as const, kind: "http", message: "hiba 1" };
    expect(fingerprintOf({ ...a, stack })).toBe(fingerprintOf({ ...a, stack: moved }));
    expect(fingerprintOf({ ...a, stack })).not.toBe(fingerprintOf({ ...a, kind: "push", stack }));
  });

  it("a böngészőnél csak az üzenet számít (a build más fájlneveket ad)", () => {
    const a = { source: "client" as const, level: "error" as const, kind: "error", message: "TypeError: x is undefined" };
    expect(fingerprintOf({ ...a, stack: "at e (https://h/_next/static/chunks/aa.js:1:2)" })).toBe(fingerprintOf({ ...a, stack: "at t (https://h/_next/static/chunks/bb.js:9:9)" }));
  });
});
