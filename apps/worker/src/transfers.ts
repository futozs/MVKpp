/**
 * Átszállás menet közben: a buszon ülve kiválasztott megállóban mikor érkezel,
 * és onnan (meg a pár lépésre álló megállókból) mi indul utána  az átszállási
 * idővel és az elérés esélyével (a két busz bizonytalan idejéből, lásd transferChance).
 */
import { fastDistM, localMidnightUnix, nowUnix, spreadOf, transferChance, type ArrivalItem } from "@mvk/core";
import type { Engine } from "./engine.ts";
import type { TripInsights } from "./insights.ts";
import { WALK_DETOUR, WALK_MPS } from "./planner.ts";

/** ennyire lévő megállókba még átszállunk (légvonal, m) */
const NEAR_M = 280;
/** azonos nevű megállóoszlop ennyire lehet (pl. a Tiszai pu. oszlopai) */
const SAME_NAME_M = 500;
/** az érkezés után ennyi ideig keressük az indulásokat (mp) */
const WINDOW_S = 40 * 60;
/** ennyivel az érkezés előtt induló is szóba jöhet (ha a busz korábban beér) */
const EARLY_S = 3 * 60;
/** vonalanként és irányonként legfeljebb ennyi indulás */
const PER_LINE = 2;
const MAX_OPTIONS = 24;

export type TransferOption = {
  tripId: string;
  route: string;
  color: string;
  text: string;
  headsign: string;
  stopId: string;
  stopName: string;
  /** séta a leszállás megállójától (mp) */
  walkS: number;
  schedUnix: number;
  /** várható indulás (unix) */
  departUnix: number;
  delayS: number | null;
  /** élőben látjuk a buszát */
  live: boolean;
  vehicleId: string | null;
  /** átszállási idő: indulás − (érkezés + séta) (mp) */
  marginS: number;
  /** az elérés esélye (0–1) */
  chance: number;
  cancelled: boolean;
};

export type TransferOptions = {
  stop: { id: string; name: string };
  arrive: { schedUnix: number; expectedUnix: number; upperUnix: number | null };
  options: TransferOption[];
};

export function transferOptions(engine: Engine, insights: TripInsights, fromTrip: string, alightStopId: string, now = nowUnix()): TransferOptions | null {
  const feed = engine.feeds.cachedDay(engine.today)?.feed;
  if (!feed) return null;
  const st = feed.tripStops.get(fromTrip);
  const here = feed.stops.get(alightStopId);
  const at = st?.findIndex((s, i) => i > 0 && s.stopId === alightStopId) ?? -1;
  if (!st || !here || at < 0) return null;

  const midnight = localMidnightUnix(engine.today);
  const arrSched = midnight + st[at].arr;
  const fc = insights.forecast(fromTrip, alightStopId, now);
  const delay = fc?.delayS ?? engine.matcher.liveDelay(fromTrip, now) ?? engine.todayRuns.get(fromTrip)?.lastDelayS ?? 0;
  const arrMed = arrSched + delay;
  const arrUp = fc ? arrSched + fc.upperS : null;
  const arrive = spreadOf(arrMed, arrUp);
  const own = feed.trips.get(fromTrip);

  const near: { id: string; name: string; walkS: number }[] = [];
  for (const s of feed.stops.values()) {
    const d = fastDistM(here.lat, here.lon, s.lat, s.lon);
    if (d <= NEAR_M || (s.name === here.name && d <= SAME_NAME_M)) near.push({ id: s.id, name: s.name, walkS: s.id === here.id ? 0 : Math.round((d * WALK_DETOUR) / WALK_MPS) });
  }
  near.sort((a, b) => a.walkS - b.walkS);

  const best = new Map<string, TransferOption>();
  for (const stop of near) {
    for (const x of insights.arrivals(stop.id, 30, now).arrivals as ArrivalItem[]) {
      if (x.tripId === fromTrip || x.schedUnix == null) continue;
      const tst = feed.tripStops.get(x.tripId);
      // ott véget érő menetre nem lehet átszállni
      if (tst?.length && tst[tst.length - 1].stopId === stop.id) continue;
      // ugyanaz a vonal ugyanarra: a mostani busz is odavisz
      if (own && x.headsign === own.headsign && feed.routes.get(own.routeId)?.short === x.route) continue;
      const depDelay = x.forecastDelaySec ?? x.startRisk?.expectedDelayS ?? x.measuredDelaySec ?? x.delaySec ?? 0;
      const depMed = x.schedUnix + depDelay;
      if (depMed < arrMed - EARLY_S || depMed > arrMed + WINDOW_S) continue;
      const depUp = x.forecastUpperSec != null ? x.schedUnix + x.forecastUpperSec : null;
      const chance = x.cancelled ? 0 : Math.round(transferChance(arrive, spreadOf(depMed, depUp), stop.walkS) * 100) / 100;
      const prev = best.get(x.tripId);
      if (prev && prev.chance >= chance) continue;
      best.set(x.tripId, {
        tripId: x.tripId,
        route: x.route,
        color: x.color,
        text: x.text,
        headsign: x.headsign,
        stopId: stop.id,
        stopName: stop.name,
        walkS: stop.walkS,
        schedUnix: x.schedUnix,
        departUnix: Math.round(depMed),
        delayS: x.forecastDelaySec ?? x.measuredDelaySec ?? x.delaySec ?? null,
        live: Boolean(x.vehicle),
        vehicleId: x.vehicle?.id ?? x.predictedVehicle?.id ?? null,
        marginS: Math.round(depMed - arrMed - stop.walkS),
        chance,
        cancelled: Boolean(x.cancelled),
      });
    }
  }

  const perLine = new Map<string, number>();
  const options = [...best.values()]
    .sort((a, b) => a.departUnix - b.departUnix)
    .filter((o) => {
      const key = `${o.route}|${o.headsign}`;
      const n = perLine.get(key) ?? 0;
      perLine.set(key, n + 1);
      return n < PER_LINE;
    })
    .slice(0, MAX_OPTIONS);
  return {
    stop: { id: here.id, name: here.name },
    arrive: { schedUnix: arrSched, expectedUnix: Math.round(arrMed), upperUnix: arrUp },
    options,
  };
}
