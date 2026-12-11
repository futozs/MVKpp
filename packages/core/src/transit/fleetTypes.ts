/**
 * Az MVK járműtípusai pályaszám szerint. A forrás az MVK járműállomány-oldala
 * (mvkzrt.hu/az-mvk-rol/rolunk/jarmuallomany). A pályaszám évkódos: 16xx a
 * 2016-os MAN-ok, 22xx a 2022-es, 26xx a 2025–26-os BYD-k, 23xx a 2023-as
 * Iveco midik, 600–630 a Škoda-villamosok.
 *
 * Bizonytalan (`sure: false`): a 26xx-en belül a négy csuklós BYD helye.
 * A 2602–2604 a csuklós vonalakon jár (32, 34, 35, 54), a 2605–2610 a szólókén,
 * ezért a 2601–2604-et vesszük csuklósnak. A két számjegyű (Neoplan, illetve a
 * lízingelt 65–69) és a 7xx/8xx kocsik típusa nem ismert: azokra nincs adat.
 */

export type FleetBody = "solo" | "articulated" | "midi" | "tram";

export type FleetType = {
  model: string;
  year: string;
  body: FleetBody;
  lowFloor: boolean;
  ac: boolean;
  electric: boolean;
  /** false: a pályaszám-tartományon belüli besorolás becsült */
  sure: boolean;
};

type Range = { from: number; to: number; type: FleetType };

const RANGES: Range[] = [
  { from: 600, to: 630, type: { model: "Škoda 26T", year: "2013", body: "tram", lowFloor: true, ac: true, electric: true, sure: true } },
  { from: 1601, to: 1640, type: { model: "MAN Lion's City A21 CNG", year: "2016", body: "solo", lowFloor: true, ac: true, electric: false, sure: true } },
  { from: 1641, to: 1675, type: { model: "MAN Lion's City A40 CNG", year: "2016", body: "articulated", lowFloor: true, ac: true, electric: false, sure: true } },
  { from: 2201, to: 2210, type: { model: "BYD K9UD (eBus B12)", year: "2022", body: "solo", lowFloor: true, ac: true, electric: true, sure: true } },
  { from: 2301, to: 2306, type: { model: "Iveco Feniksbus FBI", year: "2023", body: "midi", lowFloor: false, ac: true, electric: false, sure: true } },
  { from: 2601, to: 2604, type: { model: "BYD B11U (eBus B19)", year: "2025", body: "articulated", lowFloor: true, ac: true, electric: true, sure: false } },
  { from: 2605, to: 2612, type: { model: "BYD K9UD (eBus B12)", year: "2026", body: "solo", lowFloor: true, ac: true, electric: true, sure: false } },
];

/** Egy MVK-jármű típusa a pályaszámából; `null`, ha nem ismert (vagy nem MVK-jármű). */
export function fleetTypeOf(vehicleId: string | null | undefined): FleetType | null {
  if (!vehicleId || !/^\d{1,4}$/.test(vehicleId)) return null;
  const n = Number(vehicleId);
  return RANGES.find((r) => n >= r.from && n <= r.to)?.type ?? null;
}

const BODY_TEXT: Record<FleetBody, string> = { solo: "szóló", articulated: "csuklós", midi: "midibusz", tram: "villamos" };

/** rövid felirat: „csuklós · alacsony padló · klíma” */
export function fleetTypeText(t: FleetType): string {
  return [BODY_TEXT[t.body], t.lowFloor ? "alacsony padló" : null, t.ac ? "klíma" : null, t.electric && t.body !== "tram" ? "elektromos" : null]
    .filter(Boolean)
    .join(" · ");
}
