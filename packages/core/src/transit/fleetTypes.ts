/**
 * Az MVK járműtípusai pályaszám szerint. A forrás az MVK járműállomány-oldala
 * (mvkzrt.hu/az-mvk-rol/rolunk/jarmuallomany), a kiegészítések a felhasználótól.
 * A pályaszám évkódos: 16xx a 2016-os MAN-ok, 22xx a 2022-es, 26xx a 2025–26-os
 * BYD-k, 23xx a 2023-as Iveco midik, 600–630 a Škoda-villamosok, 15–49 a 2006-os
 * Neoplanok, 2xx a Tatra-villamosok (202 az adventi). A 4xx/7xx/8xx kocsik a
 * 2002-es magas padlós csuklós MAN SG263-asok. A 65–69 lízingelt busz: a típusa nem ismert.
 *
 * A 26xx-en belül a négy csuklós BYD helye a vonalbeosztásból jön (a 2602–2604
 * a csuklós vonalakon jár); a felhasználó megerősítette.
 */

export type FleetBody = "solo" | "articulated" | "midi" | "tram";

/** "weak": van klíma, de ritkán működik (a Neoplanokban) */
export type FleetAc = "yes" | "weak" | "no";

export type FleetType = {
  model: string | null;
  year: string | null;
  body: FleetBody | null;
  /** null: nem ismert (a midi rámpás, de nem alacsony padlós kivitel) */
  lowFloor: boolean | null;
  ac: FleetAc | null;
  electric: boolean;
};

type Range = { from: number; to: number; type: FleetType };

/** a 4xx, 7xx és 8xx kocsik: magas padlós csuklós MAN-ok, klíma nélkül */
const MAN_SG263: FleetType = { model: "MAN A75 SG263", year: "2002", body: "articulated", lowFloor: false, ac: "no", electric: false };

const RANGES: Range[] = [
  { from: 15, to: 49, type: { model: "Neoplan N4522 Centroliner", year: "2006", body: "articulated", lowFloor: true, ac: "weak", electric: false } },
  { from: 200, to: 299, type: { model: "Tatra KT8D5", year: "1986–1990", body: "tram", lowFloor: false, ac: "no", electric: true } },
  { from: 400, to: 499, type: MAN_SG263 },
  { from: 600, to: 630, type: { model: "Škoda 26T", year: "2013", body: "tram", lowFloor: true, ac: "yes", electric: true } },
  { from: 700, to: 899, type: MAN_SG263 },
  { from: 1601, to: 1640, type: { model: "MAN Lion's City A21 CNG", year: "2016", body: "solo", lowFloor: true, ac: "yes", electric: false } },
  { from: 1641, to: 1675, type: { model: "MAN Lion's City A40 CNG", year: "2016", body: "articulated", lowFloor: true, ac: "yes", electric: false } },
  { from: 2201, to: 2210, type: { model: "BYD K9UD (eBus B12)", year: "2022", body: "solo", lowFloor: true, ac: "yes", electric: true } },
  { from: 2301, to: 2306, type: { model: "Iveco Feniksbus FBI", year: "2023", body: "midi", lowFloor: null, ac: "yes", electric: false } },
  { from: 2601, to: 2604, type: { model: "BYD B11U (eBus B19)", year: "2025", body: "articulated", lowFloor: true, ac: "yes", electric: true } },
  { from: 2605, to: 2612, type: { model: "BYD K9UD (eBus B12)", year: "2026", body: "solo", lowFloor: true, ac: "yes", electric: true } },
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
  return [
    t.body ? BODY_TEXT[t.body] : null,
    t.lowFloor === true ? "alacsony padló" : t.lowFloor === false ? "magas padló" : null,
    t.ac === "yes" ? "klíma" : t.ac === "weak" ? "a klíma ritkán működik" : t.ac === "no" ? "nincs klíma" : null,
    t.electric && t.body !== "tram" ? "elektromos" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** a buborék / súgó címe: „Neoplan N4522 Centroliner, 2006” */
export function fleetTypeTitle(t: FleetType): string | null {
  return t.model ? `${t.model}${t.year ? `, ${t.year}` : ""}` : null;
}

/** rövid típusnév a buborékba: a gyártó és a család, kódok nélkül („Neoplan Centroliner”, „BYD K9UD”) */
export function fleetModelShort(t: FleetType): string | null {
  if (!t.model) return null;
  return t.model
    .replace(/\s*\(.*?\)/g, "")
    .split(" ")
    .filter((w) => !/^(A\d+|N\d+|CNG|FBI)$/.test(w))
    .join(" ");
}
