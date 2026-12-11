/**
 * Üzemzavarok v3  csak bizonyítékkal, csak lezárt napra.
 *
 * A régi detektor 5 percenként futott a FOLYAMATBAN lévő napra, és minden
 * félbeszakadt menetet (amit egy versenyhelyzet maga okozott) „menet közben
 * elhallgatott”-nak könyvelt  két hónap alatt 2693 hamis esetet.
 *
 * Most:
 *  - cancelled   az MVK hivatalos törlési listája (100% biztos)
 *  - breakdown   lerobbant: menet közben (nem a végállomáson) végig van jele,
 *                 10+ percig egy helyben áll vagy araszol, és utána legalább
 *                 5 percet késik (aki csak a menetrendre várt, nem ide tartozik)
 *  - blocked     akadály: ugyanígy, de egyszerre több jármű áll egy helyen
 *                 (baleset, áramszünet, elakadt jármű)  egy eset, nem több lerobbanás
 *
 * A hiányzó jel nem zavar: az el nem indultnak látszó menetet a busz többnyire
 * levitte, csak az OBU nem küldött adatot. Ezért „kimaradt” esetet nem észlelünk.
 */
import { findStalls, groupStalls, haversineKm, isMvkId, localMidnightUnix, secToHm, type ServiceDay, type StallPing } from "@mvk/core";
import { getPool, sql } from "@mvk/db";
import type { FeedManager } from "./feeds.ts";
import { log } from "./log.ts";

type IncidentIn = {
  kind: "cancelled" | "breakdown" | "blocked";
  source: "mvk" | "detected";
  confidence: number;
  route: string | null;
  tripId: string | null;
  vehicleId: string | null;
  stopId: string | null;
  startedAt: number;
  endedAt: number | null;
  lat: number | null;
  lon: number | null;
  title: string;
  detail: string | null;
  evidence: Record<string, unknown>;
};

export async function detectIncidentsForDay(feeds: FeedManager, iso: string): Promise<{ inserted: number; skipped: string | null }> {
  const day = await feeds.serviceDay(iso);
  if (!day) return { inserted: 0, skipped: "nincs menetrend erre a napra" };
  const health = await sql<{ polls_ok: number; polls_fail: number; pings_kept: number }>(`SELECT polls_ok, polls_fail, pings_kept FROM feed_health WHERE service_date = $1`, [iso]);
  const h = health[0];
  const collectionOk = h && h.polls_ok + h.polls_fail > 0 && h.polls_fail / (h.polls_ok + h.polls_fail) < 0.1;

  const out: IncidentIn[] = [];
  out.push(...(await officialCancellations(day, iso)));
  if (collectionOk) {
    out.push(...(await breakdowns(day, iso)));
  }

  await getPool().query(`DELETE FROM incident WHERE service_date = $1 AND source = 'detected'`, [iso]);
  let inserted = 0;
  for (const x of out) {
    const r = await getPool().query(
      `INSERT INTO incident (service_date, kind, source, confidence, route_short, trip_id, vehicle_id, stop_id, started_at, ended_at, lat, lon, title, detail, evidence)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, to_timestamp($9), to_timestamp($10), $11, $12, $13, $14, $15)
       ON CONFLICT DO NOTHING`,
      [iso, x.kind, x.source, x.confidence, x.route, x.tripId, x.vehicleId, x.stopId, x.startedAt, x.endedAt, x.lat, x.lon, x.title, x.detail, JSON.stringify(x.evidence)],
    );
    inserted += r.rowCount ?? 0;
  }
  log.info("incidents", `${iso}: ${inserted} esemény (${out.filter((x) => x.kind === "cancelled").length} hivatalos törlés)${collectionOk ? "" : "  a gyűjtés akadozott, saját észlelés kihagyva"}`);
  return { inserted, skipped: collectionOk ? null : "a gyűjtés akadozott ezen a napon" };
}

async function officialCancellations(day: ServiceDay, iso: string): Promise<IncidentIn[]> {
  const rows = await sql<{ trip_id: string; first_seen: Date }>(`SELECT trip_id, first_seen FROM cancelled_trip WHERE service_date = $1 AND trip_id NOT LIKE '%:%'`, [iso]);
  const midnight = localMidnightUnix(iso);
  return rows.map((r) => {
    const t = day.feed.trips.get(r.trip_id);
    const st = day.feed.tripStops.get(r.trip_id);
    const route = t ? (day.feed.routes.get(t.routeId)?.short ?? t.routeId) : null;
    const dep = st?.[0]?.dep;
    return {
      kind: "cancelled" as const,
      source: "mvk" as const,
      confidence: 100,
      route,
      tripId: r.trip_id,
      vehicleId: null,
      stopId: st?.[0]?.stopId ?? null,
      startedAt: dep != null ? midnight + dep : Math.floor(r.first_seen.getTime() / 1000),
      endedAt: null,
      lat: null,
      lon: null,
      title: `${route ?? "?"}${dep != null ? ` · ${secToHm(dep)}` : ""}  az MVK törölte a menetet`,
      detail: t ? `${t.headsign}` : null,
      evidence: { source: "list-cancelled-trips", firstSeen: r.first_seen },
    };
  });
}

/** a végállomáson (első / utolsó megálló) ennyin belül a várakozás nem lerobbanás (m) */
const TERMINUS_M = 150;
/** a lerobbanás után legalább ennyit késik (mp) */
const BREAKDOWN_DELAY_S = 5 * 60;

async function breakdowns(day: ServiceDay, iso: string): Promise<IncidentIn[]> {
  const pings = await sql<{ vehicle_id: string; trip_id: string; route_short: string | null; ts: number; lat: number; lon: number }>(
    `SELECT vehicle_id, trip_id, route_short, extract(epoch FROM ts)::int AS ts, lat, lon FROM veh_ping
      WHERE service_date = $1 AND trip_id IS NOT NULL AND trip_id NOT LIKE '%:%' ORDER BY vehicle_id, ts`,
    [iso],
  );
  const events = await sql<{ trip_id: string; vehicle_id: string; ts: number; delay_s: number }>(
    `SELECT trip_id, vehicle_id, extract(epoch FROM ts)::int AS ts, delay_s FROM stop_event WHERE service_date = $1 ORDER BY ts`,
    [iso],
  );
  const midnight = localMidnightUnix(iso);
  const evOf = new Map<string, { ts: number; delay_s: number }[]>();
  for (const e of events) {
    const k = `${e.vehicle_id}|${e.trip_id}`;
    const l = evOf.get(k);
    if (l) l.push(e);
    else evOf.set(k, [e]);
  }

  type Candidate = { vehicleId: string; tripId: string; route: string | null; from: number; to: number; lat: number; lon: number; stop: { id: string; name: string } | null; delayAfterS: number | null };
  const found: Candidate[] = [];
  let i = 0;
  while (i < pings.length) {
    const { vehicle_id: vehicleId, trip_id: tripId } = pings[i];
    const run: StallPing[] = [];
    let route = pings[i].route_short;
    for (; i < pings.length && pings[i].vehicle_id === vehicleId && pings[i].trip_id === tripId; i++) {
      run.push(pings[i]);
      route ??= pings[i].route_short;
    }
    if (!isMvkId(vehicleId)) continue;
    const stops = (day.feed.tripStopsAlong(tripId) ?? []).flatMap((s) => {
      const stop = day.feed.stops.get(s.stopId);
      return stop ? [{ ...stop, dep: s.dep }] : [];
    });
    if (stops.length < 2) continue;
    for (const st of findStalls(run)) {
      const distM = (s: { lat: number; lon: number }) => haversineKm(s.lat, s.lon, st.lat, st.lon) * 1000;
      if (distM(stops[0]) <= TERMINUS_M || distM(stops[stops.length - 1]) <= TERMINUS_M) continue;
      const stop = stops.reduce((best, s) => (distM(s) < distM(best) ? s : best));
      const after = evOf.get(`${vehicleId}|${tripId}`)?.find((e) => e.ts >= st.to - 60);
      // ha nem ment tovább, a menetrendhez mérjük: a legközelebbi megállóból ennyit késve indult volna
      const delayS = after?.delay_s ?? st.to - (midnight + stop.dep);
      if (delayS < BREAKDOWN_DELAY_S) continue;
      found.push({ vehicleId, tripId, route: route ?? null, ...st, stop: { id: stop.id, name: stop.name }, delayAfterS: after?.delay_s ?? null });
    }
  }

  const out: IncidentIn[] = [];
  for (const group of groupStalls(found)) {
    const first = group[0];
    const vehicles = [...new Set(group.map((c) => c.vehicleId))];
    const from = first.from;
    const to = Math.max(...group.map((c) => c.to));
    const minutes = Math.round((to - from) / 60);
    const place = first.stop ? `, ${first.stop.name}` : "";
    const base = { source: "detected" as const, route: first.route, tripId: first.tripId, vehicleId: first.vehicleId, stopId: first.stop?.id ?? null, startedAt: from, endedAt: to, lat: first.lat, lon: first.lon };
    if (vehicles.length > 1) {
      const routes = [...new Set(group.flatMap((c) => c.route ?? []))].sort((a, b) => a.localeCompare(b, "hu", { numeric: true }));
      out.push({
        ...base,
        kind: "blocked",
        confidence: 80,
        route: routes.length === 1 ? routes[0] : first.route,
        title: `${routes.join(", ") || "?"}  akadály${place}`,
        detail: `${vehicles.length} jármű állt egy helyen ${minutes} percig: ${vehicles.join(", ")}.`,
        evidence: { stallMin: minutes, vehicles, routes },
      });
      continue;
    }
    const delayAfterS = group[group.length - 1].delayAfterS;
    out.push({
      ...base,
      kind: "breakdown",
      confidence: delayAfterS != null ? 75 : 85,
      title: `${first.route ?? "?"} (${first.vehicleId}) lerobbant${place}`,
      detail: delayAfterS != null ? `${minutes} percig állt menet közben, utána ${Math.round(delayAfterS / 60)} perc késéssel ment tovább.` : `${minutes} percig állt menet közben, és nem ment tovább ezzel a menettel.`,
      evidence: { stallMin: minutes, delayAfterS },
    });
  }
  return out;
}
