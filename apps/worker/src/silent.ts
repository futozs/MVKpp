/**
 * Jel nélküli MVK-buszok a térképen: ahol nincs friss jel, ott a menetrend és a
 * késés-előrejelző alapján becsüljük, merre járhat a busz.
 *
 *  - elnémult menet: az illesztő nyitott menete, aminek a busza SILENT_AFTER_S óta
 *    nem küldött jelet (rossz fedélzeti egység, ~10 percenként jelentkezik). A becslés
 *    az utolsó ismert pontjától megy tovább, a busz saját azonosítójával: amikor újra
 *    jelentkezik, a térképi jelvény ugyanaz marad, nem ugrik.
 *  - jel nélküli menet: a menetrend szerint most úton lévő menet, amelyiket egy busz
 *    sem visz a feedben, és nincs törölve. Csak akkor, ha a forda szerint valószínű
 *    busza nincs kint jellel és nem az előző menetén jár (különben azzal indul majd, késve).
 *
 * Ez csak megjelenítés: nem mérünk belőle és nem mentjük (a jelvény szaggatott, „becsült”).
 */
import { isMvkId, modeOfRoute, nowUnix, serviceClock, silentPose, type DecodedVehicle, type ServiceDay, type SilentAnchor, type StopAlong } from "@mvk/core";
import type { Engine } from "./engine.ts";
import type { DelayForecaster } from "./forecast.ts";
import type { VehiclePredictor } from "./predict.ts";

/** ennyi csend után becsüljük a menet közben elnémult buszt (mp) */
const SILENT_AFTER_S = 90;
/** a menetrend szerint úton lévő menetek listája ennyi ideig érvényes (mp) */
const SCHEDULE_CACHE_S = 60;
/** a forda-tipp ennél bizonytalanabb jelöltjét nem írjuk ki */
const LIKELY_MIN_CONFIDENCE = 0.5;

export type SilentMotion = { s: string; a: number; t: number; e: number; v: number; k: [number, number][] };
export type SilentVehicle = DecodedVehicle & { motion: SilentMotion };

export class SilentTrips {
  private engine: Engine;
  private forecaster: DelayForecaster;
  private predictor: VehiclePredictor;
  /** a menetrend szerint most úton lévő MVK-menetek (percenként újraszámolva) */
  private scheduled: { at: number; iso: string; trips: string[] } | null = null;
  /** járművenként a legutóbb kiadott becsült hossz: a becslés sosem lép vissza */
  private shown = new Map<string, { tripId: string; alongM: number }>();

  constructor(engine: Engine, forecaster: DelayForecaster, predictor: VehiclePredictor) {
    this.engine = engine;
    this.forecaster = forecaster;
    this.predictor = predictor;
  }

  list(now = nowUnix()): SilentVehicle[] {
    const day = this.engine.feeds.cachedDay(this.engine.today);
    if (!day) return [];
    const clock = serviceClock(now);
    const offset = clock.offset;
    const midnight = clock.midnightUnix;
    const out: SilentVehicle[] = [];
    const freshIds = new Set<string>();
    const liveTrips = new Set<string>();
    for (const v of this.engine.snapshot.decoded) {
      if (v.estimated || !isMvkId(v.id)) continue;
      if (v.tripId) liveTrips.add(v.tripId);
      if (v.timestamp != null && now - (v.timestamp - offset) < SILENT_AFTER_S) freshIds.add(v.id);
    }

    // 1) menet közben elnémult busz
    const covered = new Set<string>();
    /** akinek most fut menete (jellel vagy némán): a következő menetét még nem kezdte el */
    const busy = new Set<string>();
    for (const run of this.engine.matcher.activeRuns()) {
      if (run.status !== "running" || !isMvkId(run.vehicleId) || run.serviceDate !== day.iso) continue;
      covered.add(run.tripId);
      busy.add(run.vehicleId);
      if (freshIds.has(run.vehicleId) || now - run.lastTs < SILENT_AFTER_S) continue;
      const stops = day.feed.tripStopsAlong(run.tripId);
      if (!stops) continue;
      const m = this.engine.matcher.motion(run.vehicleId);
      const anchor: SilentAnchor | null = m && m.tripId === run.tripId ? { alongM: m.alongM, ts: m.ts } : null;
      const f = this.forecaster.forTrip(run.tripId, now);
      const current = f?.currentDelayS ?? this.engine.matcher.liveDelay(run.tripId, now) ?? run.lastDelayS ?? 0;
      const byIdx = new Map(f?.stops.map((s) => [s.idx, s.delayS]) ?? []);
      const v = this.vehicle(day, run.vehicleId, run.tripId, stops, midnight, (i) => byIdx.get(i) ?? current, anchor, now, offset);
      if (v) out.push({ ...v, silentSince: run.lastTs });
    }

    // 2) a menetrend szerint úton lévő, jel nélküli menet
    const cancelled = this.engine.cancelled.ids;
    for (const tripId of this.scheduledNow(day, midnight, now)) {
      if (covered.has(tripId) || liveTrips.has(tripId) || cancelled.has(tripId) || this.engine.todayRuns.has(tripId)) continue;
      const guess = this.predictor.predict(tripId);
      // a valószínű busza kint van (jellel, vagy még az előző menetén): ez a menet késve indul majd vele
      if (guess && (freshIds.has(guess.id) || busy.has(guess.id))) continue;
      const stops = day.feed.tripStopsAlong(tripId);
      if (!stops) continue;
      const f = this.forecaster.plannedFor(tripId, 0, day.iso);
      const byIdx = new Map(f?.stops.map((s) => [s.idx, s.delayS]) ?? []);
      const v = this.vehicle(day, `~${tripId}`, tripId, stops, midnight, (i) => byIdx.get(i) ?? 0, null, now, offset);
      if (!v) continue;
      out.push(guess && guess.confidence >= LIKELY_MIN_CONFIDENCE ? { ...v, likelyId: guess.id } : v);
    }

    const keep = new Set(out.map((v) => v.id));
    for (const id of this.shown.keys()) if (!keep.has(id)) this.shown.delete(id);
    return out;
  }

  private vehicle(
    day: ServiceDay,
    id: string,
    tripId: string,
    stops: StopAlong[],
    midnight: number,
    delayAt: (i: number) => number,
    anchor: SilentAnchor | null,
    now: number,
    offset: number,
  ): SilentVehicle | null {
    const pose = silentPose(stops, midnight, delayAt, anchor, now);
    const trip = day.feed.trips.get(tripId);
    const shape = trip?.shapeId ? day.feed.shapes.get(trip.shapeId) : undefined;
    if (!pose || !trip || !shape) return null;
    const prev = this.shown.get(id);
    const alongM = prev && prev.tripId === tripId ? Math.max(prev.alongM, pose.alongM) : pose.alongM;
    this.shown.set(id, { tripId, alongM });
    const k = pose.k.map(([x, t]) => [Math.max(alongM, x), t] as [number, number]);
    const [lat, lon] = shape.pointAt(alongM);
    const ahead = shape.pointAt(Math.min(shape.lengthM, alongM + 25));
    const r = day.feed.routes.get(trip.routeId);
    const mode = modeOfRoute(trip.routeId, r?.type ?? "");
    return {
      id,
      label: mode === "tram" ? "TRAM" : "BUS",
      routeId: trip.routeId,
      routeShort: r?.short || trip.routeId,
      routeColor: r?.color || "888888",
      routeText: r?.text || "FFFFFF",
      headsign: trip.headsign,
      lat,
      lon,
      bearing: Math.round(bearingDeg(lat, lon, ahead[0], ahead[1])),
      speed: pose.speedMs,
      tripId,
      timestamp: now + offset,
      mode,
      routeKey: r?.key ?? trip.routeId,
      estimated: true,
      motion: { s: trip.shapeId, a: alongM, t: now, e: stops[pose.nextIdx]?.alongM ?? alongM, v: pose.speedMs, k },
    };
  }

  /** a menetrend szerint most úton lévő MVK-menetek (indulás után, beérkezés + 1 perc előtt) */
  private scheduledNow(day: ServiceDay, midnight: number, now: number): string[] {
    const c = this.scheduled;
    if (c && c.iso === day.iso && now - c.at < SCHEDULE_CACHE_S) return c.trips;
    const sec = now - midnight;
    const trips: string[] = [];
    for (const t of day.feed.trips.values()) {
      if (!isMvkId(t.id) || !day.services.has(t.serviceId)) continue;
      const stops = day.feed.tripStopsAlong(t.id);
      if (!stops) continue;
      if (stops[0].dep <= sec && sec <= stops[stops.length - 1].arr + 60) trips.push(t.id);
    }
    this.scheduled = { at: now, iso: day.iso, trips };
    return trips;
  }
}

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}
