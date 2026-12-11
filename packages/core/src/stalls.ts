import { haversineKm } from "./geo.ts";

/** lerobbanás: legalább ennyi ideig áll vagy araszol (mp) */
export const STALL_MIN_S = 10 * 60;
/** ennél kisebb körzetben araszolva is áll (m) */
export const STALL_RADIUS_M = 120;
/** a jel ennél hosszabb kimaradása megszakítja: jel nélkül nem tudjuk, állt-e (mp) */
export const STALL_MAX_GAP_S = 120;

/** két állás egy eset, ha ennyin belül folytatódik (mp, m): a sorban araszoló jármű lépései */
const MERGE_GAP_S = 5 * 60;
const MERGE_M = 500;

export type StallPing = { ts: number; lat: number; lon: number };
export type Stall = { from: number; to: number; lat: number; lon: number };

/**
 * Az egy helyben töltött szakaszok egy jármű időrendi pontjaiból: végig van
 * jele (két pont között legfeljebb 2 perc), és legalább 10 percig 120 m-en belül marad.
 * Az 5 percen és 500 m-en belül folytatódó állás ugyanaz az eset.
 */
export function findStalls(pings: readonly StallPing[], minS = STALL_MIN_S): Stall[] {
  const out: Stall[] = [];
  let a = 0;
  for (let i = 1; i <= pings.length; i++) {
    const p = pings[i];
    const breaks = !p || p.ts - pings[i - 1].ts > STALL_MAX_GAP_S || haversineKm(pings[a].lat, pings[a].lon, p.lat, p.lon) * 1000 > STALL_RADIUS_M;
    if (!breaks) continue;
    const last = pings[i - 1];
    if (last.ts - pings[a].ts >= minS) {
      const prev = out[out.length - 1];
      if (prev && pings[a].ts - prev.to <= MERGE_GAP_S && haversineKm(prev.lat, prev.lon, pings[a].lat, pings[a].lon) * 1000 <= MERGE_M) prev.to = last.ts;
      else out.push({ from: pings[a].ts, to: last.ts, lat: pings[a].lat, lon: pings[a].lon });
    }
    a = i;
  }
  return out;
}

/** ennyin belül egyszerre álló járművek egy akadály mögött várnak (m) */
export const BLOCKAGE_M = 300;

export type VehicleStall = Stall & { vehicleId: string };

/**
 * Az egy időben, egymáshoz közel álló járművek csoportjai. Ha egy csoportban
 * több jármű van, a pályát valami elzárta (baleset, áramszünet, elakadt jármű):
 * az egy akadály, nem több lerobbanás.
 */
export function groupStalls<T extends VehicleStall>(stalls: readonly T[]): T[][] {
  const parent = stalls.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < stalls.length; i++) {
    for (let j = i + 1; j < stalls.length; j++) {
      const a = stalls[i];
      const b = stalls[j];
      if (a.vehicleId === b.vehicleId || a.from > b.to || b.from > a.to) continue;
      if (haversineKm(a.lat, a.lon, b.lat, b.lon) * 1000 <= BLOCKAGE_M) parent[root(i)] = root(j);
    }
  }
  const groups = new Map<number, T[]>();
  stalls.forEach((s, i) => {
    const g = groups.get(root(i));
    if (g) g.push(s);
    else groups.set(root(i), [s]);
  });
  return [...groups.values()].map((g) => g.sort((a, b) => a.from - b.from));
}
