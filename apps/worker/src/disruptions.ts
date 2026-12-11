/**
 * A mai nap zavarai egy helyen, utasnak:
 *  · cancelled  az MVK hivatalosan törölte
 *  · breakdown  lerobbant: van jele, menet közben 10+ perce áll vagy araszol, és késik
 *  · blocked    akadály: ugyanígy, de egyszerre több jármű áll egy helyen
 *
 * A hiányzó jel nem zavar: a busz elindult, csak az OBU nem küld adatot.
 *
 * Menetenként a pótló indulás (ugyanaz a vonal és irány, ugyanonnan) és  ha
 * a kliens megadja a közelében lévő megállókat  hogy ott mikor állt volna meg.
 */
import { groupStalls, isMvkId, localMidnightUnix, nowUnix, secToHm, type ServiceDay, type StartRisk } from "@mvk/core";
import type { Engine } from "./engine.ts";
import type { FleetBoard } from "./fleet.ts";
import type { TripInsights } from "./insights.ts";
import type { VehiclePredictor } from "./predict.ts";

/** a pótló indulást legfeljebb ennyi időn belül keressük */
const REPLACEMENT_WITHIN_S = 3 * 3600;

export type DisruptionKind = "cancelled" | "breakdown" | "blocked";

export type DisruptionTrip = {
  tripId: string;
  kind: DisruptionKind;
  routeId: string;
  route: string;
  color: string;
  text: string;
  dir: string;
  headsign: string;
  depS: number;
  depTime: string;
  arrTime: string;
  from: string;
  to: string;
  /** a következő, nem kimaradó indulás ugyanazon a vonalon és irányban, ugyanonnan */
  replacement: { tripId: string; depTime: string; gapMin: number } | null;
  /** a kliens közelében lévő megállók egyikén mikor állt volna meg */
  near: { stopId: string; name: string; time: string; timeS: number } | null;
  /** a menet (vagy a közeli megállónál az áthaladása) még előttünk van */
  upcoming: boolean;
  /** a forda-terv szerint melyik busz vitte volna */
  plannedVehicle: string | null;
  /** lerobbanásnál, akadálynál: melyik jármű, hol (az utolsó elhagyott megálló), hány percig állt, és most is áll-e; akadálynál hány jármű állt */
  stall?: { vehicleId: string; at: string; minutes: number; delayMin: number; ongoing: boolean; vehicles: number };
};

/** A mai lerobbant menetek; `ongoing`: a busz most is áll. */
export function liveBreakdowns(fleet: FleetBoard, day: ServiceDay, now: number) {
  const list = fleet.breakdownsToday(now);
  const placed = list.flatMap((b) => (b.lat != null && b.lon != null ? [{ ...b, lat: b.lat, lon: b.lon }] : []));
  const groupOf = new Map<string, number>();
  for (const g of groupStalls(placed)) {
    const n = new Set(g.map((b) => b.vehicleId)).size;
    for (const b of g) groupOf.set(b.tripId, n);
  }
  return list.flatMap((b) => {
    const t = day.feed.trips.get(b.tripId);
    if (!t) return [];
    const stopId = day.feed.tripStopsAlong(b.tripId)?.[b.lastStopIdx]?.stopId;
    const vehicles = groupOf.get(b.tripId) ?? 1;
    return [
      {
        tripId: b.tripId,
        kind: vehicles > 1 ? ("blocked" as const) : ("breakdown" as const),
        vehicleId: b.vehicleId,
        route: day.feed.routes.get(t.routeId)?.short ?? t.routeId,
        headsign: t.headsign,
        at: stopId ? (day.feed.stops.get(stopId)?.name ?? stopId) : "?",
        minutes: Math.floor(b.stallS / 60),
        delayMin: Math.round(b.delayS / 60),
        ongoing: b.ongoing,
        vehicles,
      },
    ];
  });
}

/** Hamarosan induló menet, amelynek a busza még az előző menetén késik (előre, mielőtt kihúznák). */
export type AtRiskTrip = Omit<DisruptionTrip, "kind" | "replacement" | "plannedVehicle"> & { risk: StartRisk };

/** ennyi percen belül induló meneteket nézünk */
const AT_RISK_AHEAD_S = 45 * 60;

function atRiskTrips(engine: Engine, insights: TripInsights, day: ServiceDay, nowS: number, now: number, skip: Set<string>, near: Set<string>): AtRiskTrip[] {
  const feed = day.feed;
  const out: AtRiskTrip[] = [];
  for (const t of feed.trips.values()) {
    if (!isMvkId(t.id) || !day.services.has(t.serviceId) || skip.has(t.id)) continue;
    const st = feed.tripStops.get(t.id);
    if (!st?.length) continue;
    const dep = st[0].dep;
    if (dep < nowS - 120 || dep > nowS + AT_RISK_AHEAD_S) continue;
    const risk = insights.startRisk(t.id, now);
    if (!risk) continue;
    const r = feed.routes.get(t.routeId);
    const hit = near.size ? st.find((s) => near.has(s.stopId)) : undefined;
    out.push({
      tripId: t.id,
      routeId: t.routeId,
      route: r?.short ?? t.routeId,
      color: r?.color ?? "888888",
      text: r?.text ?? "FFFFFF",
      dir: t.dir,
      headsign: t.headsign,
      depS: dep,
      depTime: secToHm(dep),
      arrTime: secToHm(st[st.length - 1].arr),
      from: feed.stops.get(st[0].stopId)?.name ?? st[0].stopId,
      to: feed.stops.get(st[st.length - 1].stopId)?.name ?? st[st.length - 1].stopId,
      near: hit ? { stopId: hit.stopId, name: feed.stops.get(hit.stopId)?.name ?? hit.stopId, time: secToHm(hit.dep), timeS: hit.dep } : null,
      upcoming: true,
      risk,
    });
  }
  // a közeli megállóidat érintők elöl, aztán indulás szerint
  return out.sort((a, b) => Number(Boolean(b.near)) - Number(Boolean(a.near)) || a.depS - b.depS);
}

export function disruptions(engine: Engine, predictor: VehiclePredictor, fleet: FleetBoard, day: ServiceDay, nearStopIds: string[], insights?: TripInsights) {
  const feed = day.feed;
  const now = nowUnix();
  const midnight = localMidnightUnix(engine.today);
  const nowS = now - midnight;
  const near = new Set(nearStopIds.filter((id) => feed.stops.has(id)));

  const kinds = new Map<string, DisruptionKind>();
  for (const id of engine.cancelled.ids) if (feed.trips.has(id)) kinds.set(id, "cancelled");
  const stalls = new Map(liveBreakdowns(fleet, day, now).map((b) => [b.tripId, b]));
  for (const [id, b] of stalls) if (!kinds.has(id)) kinds.set(id, b.kind);

  // Pótló indulás: ugyanazon a vonalon, irányban, ugyanabból a megállóból a következő, ami nem esik ki.
  const departures = new Map<string, { tripId: string; dep: number }[]>();
  for (const t of feed.trips.values()) {
    if (!isMvkId(t.id) || !day.services.has(t.serviceId)) continue;
    const st = feed.tripStops.get(t.id);
    if (!st?.length) continue;
    const key = `${t.routeId}|${t.dir}|${st[0].stopId}`;
    const list = departures.get(key) ?? [];
    list.push({ tripId: t.id, dep: st[0].dep });
    departures.set(key, list);
  }
  for (const list of departures.values()) list.sort((a, b) => a.dep - b.dep);

  const plan = predictor.planSnapshot();
  const trips: DisruptionTrip[] = [];
  for (const [tripId, kind] of kinds) {
    const t = feed.trips.get(tripId)!;
    const st = feed.tripStops.get(tripId);
    if (!st?.length) continue;
    const r = feed.routes.get(t.routeId);
    const dep = st[0].dep;
    const list = departures.get(`${t.routeId}|${t.dir}|${st[0].stopId}`) ?? [];
    const repl = list.find((x) => x.dep > dep && x.dep - dep <= REPLACEMENT_WITHIN_S && !kinds.has(x.tripId));
    const hit = near.size ? st.find((s) => near.has(s.stopId)) : undefined;
    const atS = hit?.dep ?? dep;
    trips.push({
      tripId,
      kind,
      routeId: t.routeId,
      route: r?.short ?? t.routeId,
      color: r?.color ?? "888888",
      text: r?.text ?? "FFFFFF",
      dir: t.dir,
      headsign: t.headsign,
      depS: dep,
      depTime: secToHm(dep),
      arrTime: secToHm(st[st.length - 1].arr),
      from: feed.stops.get(st[0].stopId)?.name ?? st[0].stopId,
      to: feed.stops.get(st[st.length - 1].stopId)?.name ?? st[st.length - 1].stopId,
      replacement: repl ? { tripId: repl.tripId, depTime: secToHm(repl.dep), gapMin: Math.round((repl.dep - dep) / 60) } : null,
      near: hit ? { stopId: hit.stopId, name: feed.stops.get(hit.stopId)?.name ?? hit.stopId, time: secToHm(hit.dep), timeS: hit.dep } : null,
      upcoming: atS > nowS || Boolean(stalls.get(tripId)?.ongoing && kind !== "cancelled"),
      plannedVehicle: plan?.byTrip.get(tripId)?.vehicle ?? null,
      ...(kind !== "cancelled" && stalls.get(tripId) ? { stall: stallOf(stalls.get(tripId)!) } : null),
    });
  }
  trips.sort((a, b) => a.depS - b.depS);

  const byHour = new Map<number, { h: number; cancelled: number; breakdown: number; blocked: number }>();
  for (const t of trips) {
    const h = Math.floor(t.depS / 3600);
    const row = byHour.get(h) ?? { h, cancelled: 0, breakdown: 0, blocked: 0 };
    row[t.kind]++;
    byHour.set(h, row);
  }
  const count = (k: DisruptionKind) => trips.filter((t) => t.kind === k).length;
  return {
    date: engine.today,
    nowS,
    stale: engine.cancelled.stale,
    counts: { cancelled: count("cancelled"), breakdown: count("breakdown"), blocked: count("blocked"), routes: new Set(trips.map((t) => t.route)).size },
    nearStops: [...near].map((id) => ({ id, name: feed.stops.get(id)?.name ?? id })),
    byHour: [...byHour.values()].sort((a, b) => a.h - b.h),
    trips,
    atRisk: insights && engine.poll.lastOkAt ? atRiskTrips(engine, insights, day, nowS, now, new Set(kinds.keys()), near) : [],
  };
}

const stallOf = (b: ReturnType<typeof liveBreakdowns>[number]) => ({ vehicleId: b.vehicleId, at: b.at, minutes: b.minutes, delayMin: b.delayMin, ongoing: b.ongoing, vehicles: b.vehicles });
