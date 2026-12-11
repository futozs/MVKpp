import type { Feed } from "./gtfs/feed.ts";

/** ennyi különböző vonal már csomópont */
export const POPULAR_MIN_LINES = 10;
/** vagy ennyi napi indulás (a villamosvonal forgalmas megállói kevés vonallal is ide tartoznak) */
export const POPULAR_MIN_DEPARTURES = 400;

/**
 * A nagyon népszerű megállók: névre összevonva (mindkét irány oszlopa egy
 * megálló), az adott nap menetrendje szerint legalább 10 vonal vagy 400 indulás.
 * Miskolcon ez a 292 megállónévből nagyjából 35: a csomópontok és a villamos fő megállói.
 */
export function popularStopIds(feed: Feed, services: Set<string>): string[] {
  const byName = new Map<string, { ids: string[]; lines: Set<string>; deps: number }>();
  for (const [stopId, sched] of feed.stopSched) {
    const stop = feed.stops.get(stopId);
    if (!stop) continue;
    let g = byName.get(stop.name);
    if (!g) byName.set(stop.name, (g = { ids: [], lines: new Set(), deps: 0 }));
    g.ids.push(stopId);
    for (const s of sched) {
      const trip = feed.trips.get(s.trip);
      if (!trip || !services.has(trip.serviceId)) continue;
      g.deps++;
      g.lines.add(feed.routes.get(trip.routeId)?.short ?? trip.routeId);
    }
  }
  const out: string[] = [];
  for (const g of byName.values()) if (g.lines.size >= POPULAR_MIN_LINES || g.deps >= POPULAR_MIN_DEPARTURES) out.push(...g.ids);
  return out.sort();
}
