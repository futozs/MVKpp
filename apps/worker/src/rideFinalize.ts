/**
 * Az utazási napló lezárása a szerveren. Felszálláskor a telefon azonnal
 * feltölti az utazást (`pending`); hogy a telefon nyitva van-e, nem számít:
 * amint a busz a leszállás megállójához ért (vagy a menete véget ért), itt
 * zárjuk le a mért érkezéssel és késéssel. A telefon élő lezárása legfeljebb
 * pontosítja (frissebb `updatedAt`-tel felülírja), de nélküle sem ragad bent semmi.
 */
import { haversineKm, nowUnix } from "@mvk/core";
import { sql } from "@mvk/db";
import { log } from "./log.ts";

/** a megadott leszállás után ennyivel biztosan lezárjuk (ha nincs mért érkezés) (mp) */
const AFTER_ALIGHT_S = 30 * 60;
/** ennél tovább nyitva maradt utazás véget ért (mp) */
const MAX_OPEN_S = 5 * 3600;

type Ev = { stop_idx: number; stop_id: string; arr: number; delay_s: number };
type RideData = Record<string, unknown> & {
  tripId?: string;
  serviceDate?: string;
  vehicleId?: string;
  boardedAt?: number;
  alightedAt?: number | null;
  fromStopId?: string | null;
  toStopId?: string | null;
  delayAtBoardS?: number | null;
};

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function finalizePendingRides(now = nowUnix()): Promise<number> {
  const rows = await sql<{ user_id: string; ride_id: string; data: RideData }>(`SELECT user_id, ride_id, data FROM ride WHERE data->>'pending' = 'true'`);
  let closed = 0;
  for (const row of rows) {
    const d = row.data;
    const tripId = str(d.tripId);
    const serviceDate = str(d.serviceDate);
    const boardedAt = num(d.boardedAt) ?? now;
    const fromStopId = str(d.fromStopId);
    const toStopId = str(d.toStopId);
    const run =
      tripId && serviceDate
        ? (
            await sql<{ run_key: string; status: string }>(
              `SELECT run_key, status FROM trip_run WHERE service_date = $1 AND trip_id = $2 ORDER BY (vehicle_id = $3) DESC, stops_seen DESC LIMIT 1`,
              [serviceDate, tripId, str(d.vehicleId) ?? ""],
            )
          )[0]
        : undefined;
    const events = run
      ? await sql<Ev>(`SELECT stop_idx, stop_id, extract(epoch FROM ts)::int AS arr, delay_s FROM stop_event WHERE run_key = $1 ORDER BY stop_idx`, [run.run_key])
      : [];
    const fromEv = fromStopId ? events.find((e) => e.stop_id === fromStopId) : undefined;
    const toEv = toStopId ? events.find((e) => e.stop_id === toStopId && (!fromEv || e.stop_idx > fromEv.stop_idx)) : undefined;
    const tripOver = Boolean(run && run.status !== "running");
    const alightedAt = num(d.alightedAt);
    const done = Boolean(toEv) || tripOver || (alightedAt != null && now - alightedAt > AFTER_ALIGHT_S) || now - boardedAt > MAX_OPEN_S;
    if (!done) continue;

    // Se felszállás, se leszállás nem lett megadva: nincs mit megtartani.
    if (!fromStopId && !toStopId) {
      await sql(`DELETE FROM ride WHERE user_id = $1 AND ride_id = $2 AND data->>'pending' = 'true'`, [row.user_id, row.ride_id]);
      closed++;
      continue;
    }
    const patch: Record<string, unknown> = { pending: null, updatedAt: now };
    if (fromEv && d.delayAtBoardS == null) patch.delayAtBoardS = fromEv.delay_s;
    if (toEv) {
      patch.alightedAt = toEv.arr;
      patch.delayAtAlightS = toEv.delay_s;
      patch.endedBy = d.endedBy ?? "dest";
    } else if (!toStopId) {
      // Nem adta meg, hol száll le: a menet végén (az utolsó mért megállónál) zárjuk.
      const last = events[events.length - 1];
      if (last && (!fromEv || last.stop_idx > fromEv.stop_idx)) {
        const leg = fromEv ? events.filter((e) => e.stop_idx >= fromEv.stop_idx && e.stop_idx <= last.stop_idx) : [];
        const coords = await sql<{ stop_id: string; name: string; lat: number; lon: number }>(`SELECT stop_id, name, lat, lon FROM stop WHERE stop_id = ANY($1)`, [
          [...new Set([last.stop_id, ...leg.map((e) => e.stop_id)])],
        ]);
        const at = new Map(coords.map((c) => [c.stop_id, c]));
        let distanceM: number | null = leg.length > 1 ? 0 : null;
        for (let i = 1; i < leg.length && distanceM != null; i++) {
          const a = at.get(leg[i - 1]!.stop_id);
          const b = at.get(leg[i]!.stop_id);
          distanceM = a && b ? distanceM + haversineKm(a.lat, a.lon, b.lat, b.lon) * 1000 : null;
        }
        Object.assign(patch, {
          toStopId: last.stop_id,
          toStopName: at.get(last.stop_id)?.name ?? null,
          alightedAt: last.arr,
          delayAtAlightS: last.delay_s,
          stops: fromEv ? last.stop_idx - fromEv.stop_idx : null,
          distanceM: distanceM == null ? null : Math.round(distanceM),
          endedBy: "terminus",
        });
      } else patch.endedBy = "terminus";
    }
    await sql(`UPDATE ride SET data = data || $3::jsonb, updated_at = now() WHERE user_id = $1 AND ride_id = $2 AND data->>'pending' = 'true'`, [
      row.user_id,
      row.ride_id,
      JSON.stringify(patch),
    ]);
    closed++;
  }
  if (closed) log.info("rides", `${closed} nyitott utazás lezárva`);
  return closed;
}
