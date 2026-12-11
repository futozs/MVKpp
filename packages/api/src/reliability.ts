/**
 * Havi vonal-megbízhatóság: vonalanként a pontos érkezés aránya, a késés, az
 * indulás pontossága, a törölt menetek és a lerobbanások egy hónapban, az előző
 * hónaphoz mérve. A megálló-késések a `stop_event_hourly` folyamatos aggregátumból
 * jönnek (óránként előre összegezve, percentilis-vázlattal), így egy hónap olcsó.
 * Csak lezárt napok: a folyó hónap a tegnapi napig számol.
 */
import { serviceClock, shiftIso } from "@mvk/core";
import { sql, sqlOne } from "@mvk/db";
import { ApiError, cached, dispatch, json, route, scopeSql, type Route, type Scope } from "./http.ts";

/** ennél kevesebb megálló-érkezésből nem rangsorolunk vonalat */
const MIN_EVENTS = 200;
/** a lerobbanás saját észlelés: csak a biztos esetek számítanak */
const MIN_CONFIDENCE = 50;
/** pontos: legfeljebb 1 perccel korábban, legfeljebb 5 perc késéssel (mint a `n_ontime`) */
const START_EARLY_S = -60;
const START_LATE_S = 180;

/** az MVK vonalai (a regionálisak előtagosak) */
const MVK: Scope = { mvk: true, feeds: [], key: "mvk" };

export type MonthRange = { month: string; from: string; to: string; partial: boolean };

/** „2026-11” → a hónap első napja és (a folyó hónapban a tegnapi) utolsó napja. `null`, ha még nincs lezárt napja. */
export function monthRange(month: string, today: string): MonthRange | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const from = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const last = shiftIso(next, -1);
  const yesterday = shiftIso(today, -1);
  if (from > yesterday) return null;
  const to = last < yesterday ? last : yesterday;
  return { month, from, to, partial: to < last };
}

export function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** a hónap, amit alapból mutatunk: a folyó, ha már van lezárt napja; különben az előző */
export function defaultMonth(today: string): string {
  const cur = today.slice(0, 7);
  return monthRange(cur, today) ? cur : prevMonth(cur);
}

type RouteRow = {
  route_short: string;
  color: string | null;
  text_color: string | null;
  n: number;
  otp: number | null;
  late_pct: number | null;
  avg: number | null;
  p50: number | null;
  p85: number | null;
};

async function delaysByRoute(from: string, to: string, scope: Scope): Promise<RouteRow[]> {
  return sql<RouteRow>(
    `SELECT h.route_short, ro.color, ro.text_color, sum(h.n)::int AS n,
            round(1000.0 * sum(h.n_ontime) / nullif(sum(h.n), 0)) / 10 AS otp,
            round(100.0 * sum(h.n_late) / nullif(sum(h.n), 0))::int AS late_pct,
            round(sum(h.avg_delay_s * h.n) / nullif(sum(h.n), 0))::int AS avg,
            round(approx_percentile(0.5, rollup(h.delay_pct)))::int AS p50,
            round(approx_percentile(0.85, rollup(h.delay_pct)))::int AS p85
       FROM stop_event_hourly h LEFT JOIN route ro USING (route_short)
      WHERE h.service_date BETWEEN $1 AND $2 AND ${scopeSql(scope, "h.route_short")}
      GROUP BY 1, 2, 3 HAVING sum(h.n) >= $3`,
    [from, to, MIN_EVENTS],
  );
}

async function month(range: MonthRange, scope: Scope) {
  const prev = monthRange(prevMonth(range.month), shiftIso(range.from, 1));
  const [routes, before, runs, incidents, allCancelled] = await Promise.all([
    delaysByRoute(range.from, range.to, scope),
    prev ? delaysByRoute(prev.from, prev.to, scope) : Promise.resolve([] as RouteRow[]),
    sql<{ route_short: string; runs: number; start_ok: number; start_n: number; days: number }>(
      `SELECT route_short, count(*) FILTER (WHERE status <> 'aborted')::int AS runs,
              count(*) FILTER (WHERE start_delay_s BETWEEN $3 AND $4)::int AS start_ok,
              count(*) FILTER (WHERE start_delay_s IS NOT NULL)::int AS start_n,
              count(DISTINCT service_date)::int AS days
         FROM trip_run WHERE service_date BETWEEN $1 AND $2 AND ${scopeSql(scope, "trip_id")} GROUP BY 1`,
      [range.from, range.to, START_EARLY_S, START_LATE_S],
    ),
    sql<{ route_short: string; cancelled: number; breakdowns: number }>(
      `SELECT route_short, count(*) FILTER (WHERE kind = 'cancelled')::int AS cancelled,
              count(*) FILTER (WHERE kind = 'breakdown' AND confidence >= $3)::int AS breakdowns
         FROM incident WHERE service_date BETWEEN $1 AND $2 AND route_short IS NOT NULL AND ${scopeSql(scope, "route_short")} GROUP BY 1`,
      [range.from, range.to, MIN_CONFIDENCE],
    ),
    // a hálózat összesen: a vonal nélküli törlés is (a menetrendben már nem található menet)
    sqlOne<{ n: number }>(`SELECT count(*)::int AS n FROM incident WHERE kind = 'cancelled' AND service_date BETWEEN $1 AND $2`, [range.from, range.to]),
  ]);
  const prevOtp = new Map(before.map((r) => [r.route_short, r.otp]));
  const runOf = new Map(runs.map((r) => [r.route_short, r]));
  const incOf = new Map(incidents.map((r) => [r.route_short, r]));
  const rows = routes.map((r) => {
    const run = runOf.get(r.route_short);
    const inc = incOf.get(r.route_short);
    const p = prevOtp.get(r.route_short);
    return {
      route: r.route_short,
      color: r.color,
      text: r.text_color,
      events: r.n,
      otp: r.otp == null ? null : Number(r.otp),
      otpChange: r.otp != null && p != null ? Math.round((Number(r.otp) - Number(p)) * 10) / 10 : null,
      latePct: r.late_pct,
      avgDelayS: r.avg,
      p50DelayS: r.p50,
      p85DelayS: r.p85,
      runs: run?.runs ?? 0,
      startOtp: run?.start_n ? Math.round((1000 * run.start_ok) / run.start_n) / 10 : null,
      cancelled: inc?.cancelled ?? 0,
      breakdowns: inc?.breakdowns ?? 0,
    };
  });
  const sum = (f: (r: RouteRow) => number) => routes.reduce((a, r) => a + f(r), 0);
  const weighted = (list: RouteRow[]) => {
    const n = list.reduce((a, r) => a + r.n, 0);
    return n ? Math.round((10 * list.reduce((a, r) => a + Number(r.otp ?? 0) * r.n, 0)) / n) / 10 : null;
  };
  const events = sum((r) => r.n);
  const network = {
    events,
    otp: weighted(routes),
    otpChange: (() => {
      const a = weighted(routes);
      const b = weighted(before);
      return a != null && b != null ? Math.round((a - b) * 10) / 10 : null;
    })(),
    avgDelayS: events ? Math.round(sum((r) => (r.avg ?? 0) * r.n) / events) : null,
    runs: rows.reduce((a, r) => a + r.runs, 0),
    cancelled: allCancelled?.n ?? 0,
    breakdowns: incidents.reduce((a, r) => a + r.breakdowns, 0),
    days: runs.reduce((a, r) => Math.max(a, r.days), 0),
  };
  return { ...range, previous: prev?.month ?? null, network, routes: rows };
}

async function routeMonth(range: MonthRange, short: string) {
  const [daily, hourly, stops, breakdowns] = await Promise.all([
    sql<{ date: string; n: number; otp: number | null; avg: number | null }>(
      `SELECT service_date::text AS date, sum(n)::int AS n, round(1000.0 * sum(n_ontime) / nullif(sum(n), 0)) / 10 AS otp,
              round(sum(avg_delay_s * n) / nullif(sum(n), 0))::int AS avg
         FROM stop_event_hourly WHERE route_short = $1 AND service_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`,
      [short, range.from, range.to],
    ),
    sql<{ hour: number; n: number; otp: number | null; avg: number | null }>(
      `SELECT floor(extract(epoch FROM bucket - (service_date::timestamp AT TIME ZONE 'Europe/Budapest')) / 3600)::int AS hour,
              sum(n)::int AS n, round(1000.0 * sum(n_ontime) / nullif(sum(n), 0)) / 10 AS otp,
              round(sum(avg_delay_s * n) / nullif(sum(n), 0))::int AS avg
         FROM stop_event_hourly WHERE route_short = $1 AND service_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`,
      [short, range.from, range.to],
    ),
    sql<{ stop_id: string; name: string | null; n: number; otp: number | null; p50: number | null }>(
      `SELECT h.stop_id, s.name, sum(h.n)::int AS n, round(1000.0 * sum(h.n_ontime) / nullif(sum(h.n), 0)) / 10 AS otp,
              round(approx_percentile(0.5, rollup(h.delay_pct)))::int AS p50
         FROM stop_event_hourly h LEFT JOIN stop s USING (stop_id)
        WHERE h.route_short = $1 AND h.service_date BETWEEN $2 AND $3
        GROUP BY 1, 2 HAVING sum(h.n) >= 30 ORDER BY p50 DESC NULLS LAST LIMIT 5`,
      [short, range.from, range.to],
    ),
    sqlOne<{ n: number }>(
      `SELECT count(*)::int AS n FROM incident WHERE route_short = $1 AND kind = 'breakdown' AND confidence >= $4 AND service_date BETWEEN $2 AND $3`,
      [short, range.from, range.to, MIN_CONFIDENCE],
    ),
  ]);
  const num = (v: number | string | null) => (v == null ? null : Number(v));
  return {
    ...range,
    route: short,
    daily: daily.map((d) => ({ ...d, otp: num(d.otp) })),
    hourly: hourly.map((h) => ({ ...h, otp: num(h.otp) })),
    worstStops: stops.map((s) => ({ stopId: s.stop_id, name: s.name ?? s.stop_id, events: s.n, otp: num(s.otp), p50DelayS: s.p50 })),
    breakdowns: breakdowns?.n ?? 0,
  };
}

/** az első és az utolsó hónap, amelyről van mérés */
const dataMonths = () =>
  cached("rel:span", 3600_000, async () => {
    const r = await sqlOne<{ a: string | null; b: string | null }>(`SELECT min(service_date)::text AS a, max(service_date)::text AS b FROM trip_run`);
    return { first: r?.a?.slice(0, 7) ?? null, last: r?.b?.slice(0, 7) ?? null };
  });

/** a kért hónap; kérés nélkül a legutóbbi, amelyről már van lezárt napnyi mérés */
async function rangeOf(url: URL): Promise<{ range: MonthRange; first: string; last: string }> {
  const today = serviceClock().iso;
  const span = await dataMonths();
  const newest = defaultMonth(today);
  const last = span.last && span.last < newest ? span.last : newest;
  const range = monthRange(url.searchParams.get("month") ?? last, today);
  if (!range) throw new ApiError(400, "érvénytelen vagy még el nem kezdődött hónap (?month=ÉÉÉÉ-HH)");
  return { range, first: span.first ?? last, last };
}

/** lezárt hónap: fél nap; a folyó hónap: 10 perc (a tegnapi nap éjjel zárul) */
const ttlOf = (r: MonthRange) => (r.partial ? 10 * 60_000 : 12 * 3600_000);

const routes: Route[] = [
  route("GET", "/v3/reliability", async (_req, _p, url) => {
    const { range: r, first, last } = await rangeOf(url);
    const data = await cached(`rel:v2:${r.month}:${r.to}`, ttlOf(r), () => month(r, MVK));
    return json({ ...data, firstMonth: first, lastMonth: last });
  }),
  route("GET", "/v3/reliability/route", async (_req, _p, url) => {
    const { range: r } = await rangeOf(url);
    const short = (url.searchParams.get("route") ?? "").trim();
    if (!/^[\w-]{1,8}$/.test(short)) throw new ApiError(400, "hiányzó vagy érvénytelen ?route=");
    return json(await cached(`rel:${r.month}:${r.to}:${short}`, ttlOf(r), () => routeMonth(r, short)));
  }),
];

export const handleReliability = (req: Request) => dispatch(routes, req);
