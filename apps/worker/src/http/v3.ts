/** v3 motor-végpontok: menet-részletek, idővonal (múltbeli helyzetek), élő zavarok. */
import { endsAtLoop, isMvkId, isPlausibleIso, localMidnightUnix, nowUnix, parseModes, parseMvkTripId, popularStopIds, secToHm, serviceClock, terminusKind, tripStopRows, type Feed } from "@mvk/core";
import { cached } from "@mvk/cache";
import { sql } from "@mvk/db";
import { HttpError, sendJson, type Router } from "./router.ts";
import type { Ctx } from "./compat.ts";
import { plan, segmentEstimate } from "../planner.ts";
import { disruptions, liveMissing } from "../disruptions.ts";
import { cityHeat, clampHeatQuery, routeHeat } from "../heat.ts";
import { boardAt, findBreakdowns, fleetDay, fleetRecords, type RecordPeriod } from "../fleetHistory.ts";
import { latestReport } from "../ml/store.ts";
import { latestMotionReport } from "../motion/store.ts";
import { transferOptions } from "../transfers.ts";

/** ennél régebbi időpont adatai már nem változnak → hosszan gyorsítótárazható */
const SETTLED_S = 600;
const DAY_S = 86_400;

const isoOf = (v: string | null, fallback: string) => {
  const s = (v ?? "").trim();
  if (!s) return fallback;
  const iso = /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s;
  if (!isPlausibleIso(iso, fallback)) throw new HttpError(400, "érvénytelen dátum");
  return iso;
};

/** `?routes=14,23` → a vonalak rövid nevei (legfeljebb 12, csak érvényes karakterek) */
function routeList(raw: string | null): string[] {
  return (raw ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^[\w-]{1,8}$/.test(x))
    .slice(0, 12);
}

export function registerV3(r: Router, ctx: Ctx) {
  const { engine, feeds, predictor, parking } = ctx;

  /**
   * Egy menet megállónként: menetrend + tény (érkezés, indulás, késés).
   * A mai napon az élő illesztő eseményei is benne vannak  nincs többé
   * órás várakozás az „indult” időpontra.
   */
  r.get("/engine/trip", async (req, res) => {
    const tripId = (req.query.get("trip") ?? "").trim();
    if (!tripId) throw new HttpError(400, "hiányzó ?trip=");
    const iso = isoOf(req.query.get("date"), engine.today);
    const day = await feeds.serviceDay(iso);
    const stops = day ? tripStopRows(day.feed, tripId) : null;
    const runs = await sql(
      `SELECT run_key, vehicle_id, status, stops_seen, stops_total, start_delay_s, end_delay_s, last_delay_s, last_stop_idx,
              extract(epoch FROM actual_start)::int AS actual_start, extract(epoch FROM actual_end)::int AS actual_end, source
         FROM trip_run WHERE service_date = $1 AND trip_id = $2 ORDER BY stops_seen DESC`,
      [iso, tripId],
    );
    const live = iso === engine.today ? engine.todayRuns.get(tripId) : undefined;
    const runKey = live?.runKey ?? (runs[0] as { run_key?: string } | undefined)?.run_key ?? null;
    const events = runKey
      ? await sql(
          `SELECT stop_idx, stop_id, extract(epoch FROM ts)::int AS arr, extract(epoch FROM dep_ts)::int AS dep, delay_s, dwell_s, src
             FROM stop_event WHERE run_key = $1 ORDER BY stop_idx`,
          [runKey],
        )
      : [];
    const midnight = localMidnightUnix(iso);
    sendJson(req, res, 200, {
      date: iso,
      tripId,
      known: Boolean(stops),
      /** a végállomás fordulóhurok: ülve maradva a következő menettel körbe lehet utazni */
      loopEnd: day ? endsAtLoop(day.feed, tripId) : false,
      stops: (stops ?? []).map((s, i) => {
        // v3: vágány (vasút, autóbusz-állomás)  élőben, ha a MÁV+ tudja, különben a menetrendi
        const platform = (iso === engine.today ? ctx.regionalRt.platform(tripId, s.id) : null) ?? day?.feed.stops.get(s.id)?.platform ?? null;
        return { ...s, schedTime: secToHm(s.dep), schedTs: midnight + s.dep, idx: i, ...(platform ? { platform } : {}) };
      }),
      run: live ?? runs[0] ?? null,
      liveDelaySec: live?.status === "running" ? engine.matcher.liveDelay(tripId, nowUnix()) : null,
      forecast: iso === engine.today ? (req.query.get("forecast") === "formula" ? ctx.forecaster.formulaFor(tripId) : ctx.forecaster.forTrip(tripId)) : null,
      events,
      cancelled:
        iso === engine.today
          ? engine.cancelled.ids.has(tripId) || ctx.regionalRt.cancelled.has(tripId)
          : Boolean((await sql(`SELECT 1 FROM cancelled_trip WHERE service_date = $1 AND trip_id = $2`, [iso, tripId]))[0]),
      predictedVehicle: iso === engine.today && !live ? predictor.predict(tripId) : null,
      // v3: a menet kiírt neve (vasút: vonatszám) és a hivatalos megjegyzések (késés oka…)
      ...(day?.feed.trips.get(tripId)?.shortName ? { tripShort: day.feed.trips.get(tripId)!.shortName } : {}),
      notices:
        iso === engine.today
          ? ctx.regionalRt.noticeList(tripId)
          : (await sql<{ text: string; kind: string }>(`SELECT text, kind FROM transit_notice WHERE service_date = $1 AND trip_id = $2`, [iso, tripId]).catch(() => [])),
    });
  });

  /** Idővonal: minden jármű helyzete egy múltbeli pillanatban. */
  r.get("/engine/history/at", async (req, res) => {
    const raw = req.query.get("t");
    const at = raw ? Number(raw) : NaN;
    if (!Number.isFinite(at)) throw new HttpError(400, "hiányzó ?t= (unix mp)");
    // ?modes= nélkül csak az MVK (mint eddig); a regionális járművek azonosítója előtagos
    const prefixes = historyPrefixes(req.query.get("modes"));
    const load = () =>
      sql(
        `SELECT DISTINCT ON (vehicle_id) vehicle_id AS id, extract(epoch FROM ts)::int AS ts, lat, lon, bearing, speed, trip_id, route_short
           FROM veh_ping WHERE ts BETWEEN to_timestamp($1) - interval '3 minutes' AND to_timestamp($1)
            AND (($2::bool AND vehicle_id NOT LIKE '%:%') OR split_part(vehicle_id, ':', 1) = ANY($3::text[]))
          ORDER BY vehicle_id, ts DESC`,
        [at, prefixes.mvk, prefixes.feeds],
      );
    const settled = at < nowUnix() - SETTLED_S;
    const rows = settled ? await cached(`hist-at:${at}:${prefixes.key}`, DAY_S, load) : await load();
    sendJson(req, res, 200, { t: at, vehicles: rows }, { "cache-control": settled ? "public, max-age=86400" : "no-store" });
  });

  /**
   * Idővonal-lejátszáshoz: az összes pont egy legfeljebb 2 órás ablakban,
   * járművenként tömörítve; a lezárult ablakok gyorsítótárból jönnek.
   */
  r.get("/engine/history/frames", async (req, res) => {
    const from = Number(req.query.get("from"));
    const to = Number(req.query.get("to"));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new HttpError(400, "?from= és ?to= (unix mp) kell");
    if (to - from > 2 * 3600) throw new HttpError(400, "legfeljebb 2 órás ablak kérhető");
    const route = req.query.get("route");
    const prefixes = historyPrefixes(req.query.get("modes"));
    const settled = to < nowUnix() - SETTLED_S;
    const build = () => historyFrames(feeds, from, to, route, prefixes);
    const vehicles = settled ? await cached(`frames:v3:${from}:${to}:${route ?? ""}:${prefixes.key}`, 7 * DAY_S, build) : await build();
    sendJson(req, res, 200, { from, to, vehicles }, { "cache-control": settled ? "public, max-age=86400" : "no-store" });
  });

  /** Mely napokra van GPS-történet (az idővonal napválasztójához). */
  r.get("/engine/history/days", async (req, res) => {
    const data = await cached("hist-days", 300, async () => {
      const runs = await sql<{ d: string; n: number }>(
        `SELECT service_date::text AS d, count(*)::int AS n FROM trip_run WHERE service_date >= CURRENT_DATE - 400 GROUP BY 1 ORDER BY 1`,
      );
      // szolgáltatási napok (budapesti idő − 3 óra), nem az adatbázis UTC-dátumai: hajnalban se nyíljon egy még el nem kezdett nap
      const pings = await sql<{ mn: string | null; mx: string | null }>(
        `SELECT ((min(ts) AT TIME ZONE 'Europe/Budapest') - interval '3 hours')::date::text AS mn,
                ((max(ts) AT TIME ZONE 'Europe/Budapest') - interval '3 hours')::date::text AS mx FROM veh_ping`,
      );
      return { runs, gps: pings[0] ?? null };
    });
    sendJson(req, res, 200, data);
  });

  /** Élő zavarok a fejléc-jelvényhez: hivatalos törlések + most valószínűleg kimaradó menetek. */
  r.get("/engine/incidents/live", (req, res) => {
    const day = feeds.cachedDay(engine.today);
    const cancelled = [...engine.cancelled.ids];
    const missing = day
      ? liveMissing(engine, day, nowUnix()).map((m) => ({ tripId: m.tripId, route: m.route, time: secToHm(m.depS), headsign: m.headsign, lateMin: m.lateMin }))
      : [];
    sendJson(req, res, 200, { date: engine.today, cancelled: cancelled.length, cancelledTripIds: cancelled, missing, count: cancelled.length + missing.length });
  });

  /**
   * A mai zavarok összesítve (Menetrend → Mai zavarok): törölt, most kimaradó és
   * korábban el nem indult menetek, pótló indulással. ?near=SP1,SP2  a kliens
   * közelében lévő megállók: az ott megálló menetek ott mikor jöttek volna.
   */
  r.get("/engine/disruptions", (req, res) => {
    const day = feeds.cachedDay(engine.today);
    if (!day) throw new HttpError(503, "még nincs betöltve a mai menetrend");
    const near = (req.query.get("near") ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter((x) => /^[\w:.-]{1,32}$/.test(x))
      .slice(0, 8);
    sendJson(req, res, 200, disruptions(engine, predictor, day, near, ctx.insights), { "cache-control": "no-store" });
  });

  /**
   * Körbeutazás: a menet végállomásán hogyan folytatja a busz  melyik menettel,
   * mikor, és ugyanabból a megállóból indul-e (fordulóhurok). Az élő jármű
   * menete az elsődleges forrás (az MVK percekkel korábban kiosztja), utána a
   * forda-terv.
   */
  r.get("/engine/continuation", (req, res) => {
    const tripId = (req.query.get("trip") ?? "").trim();
    const vehicleId = (req.query.get("vehicle") ?? "").trim();
    if (!tripId || !vehicleId) throw new HttpError(400, "hiányzó ?trip= és ?vehicle=");
    const day = feeds.cachedDay(engine.today);
    if (!day) throw new HttpError(503, "még nincs betöltve a mai menetrend");
    const feed = day.feed;
    const st = feed.tripStops.get(tripId);
    if (!st?.length) throw new HttpError(404, "ismeretlen menet");
    const midnight = localMidnightUnix(engine.today);
    const end = st[st.length - 1];
    const endStop = feed.stops.get(end.stopId);
    const run = engine.todayRuns.get(tripId);
    const own = run?.vehicleId === vehicleId ? run : undefined;

    const candidates: { tripId: string; source: "live" | "plan" }[] = [];
    // A busz ténylegesen futott menetei közül a végállomásra érkezés utáni első: órákkal
    // később megnyitott appnál is ez a folytatás (a busz élő menete addigra egy későbbi lehet).
    let ownNext: { tripId: string; startS: number } | null = null;
    for (const [tid, r] of engine.todayRuns) {
      if (r.vehicleId !== vehicleId || tid === tripId) continue;
      const startS = feed.tripStops.get(tid)?.[0]?.dep;
      if (startS == null || startS < end.arr - 300) continue;
      if (!ownNext || startS < ownNext.startS) ownNext = { tripId: tid, startS };
    }
    if (ownNext) candidates.push({ tripId: ownNext.tripId, source: "live" });
    const live = engine.snapshot.vehicles.find((v) => v.id === vehicleId);
    if (live?.tripId && live.tripId !== tripId && live.tripId !== ownNext?.tripId) candidates.push({ tripId: live.tripId, source: "live" });
    for (const sl of predictor.planSnapshot()?.byVehicle.get(vehicleId) ?? []) {
      if (sl.tripId !== tripId && sl.startS >= end.arr - 300) {
        candidates.push({ tripId: sl.tripId, source: "plan" });
        break;
      }
    }
    let next = null;
    for (const c of candidates) {
      const t = feed.trips.get(c.tripId);
      const nst = feed.tripStops.get(c.tripId);
      if (!t || !nst?.length || nst[0].dep < end.arr - 300) continue;
      const route = feed.routes.get(t.routeId);
      const first = feed.stops.get(nst[0].stopId);
      const nrun = engine.todayRuns.get(c.tripId);
      const mine = nrun?.vehicleId === vehicleId ? nrun : undefined;
      next = {
        tripId: t.id,
        route: route?.short ?? t.routeId,
        color: route?.color ?? "1FB574",
        text: route?.text ?? "FFFFFF",
        headsign: t.headsign,
        firstStopId: nst[0].stopId,
        firstStopName: first?.name ?? nst[0].stopId,
        depS: nst[0].dep,
        depTs: midnight + nst[0].dep,
        depTime: secToHm(nst[0].dep),
        kind: terminusKind(feed, end.stopId, nst[0].stopId),
        source: c.source,
        cancelled: engine.cancelled.ids.has(t.id),
        departed: mine?.actualStart != null,
        departedAt: mine?.actualStart ?? null,
        startDelayS: mine?.startDelayS ?? null,
      };
      break;
    }
    sendJson(
      req,
      res,
      200,
      {
        tripId,
        vehicleId,
        terminus: { stopId: end.stopId, name: endStop?.name ?? end.stopId, idx: st.length - 1 },
        loop: endsAtLoop(feed, tripId),
        arrivedAt: own?.actualEnd ?? null,
        /** a busz most (a fordulás közbeni leszállás-felismeréshez) */
        vehicle: live?.lat != null && live.lon != null ? { lat: live.lat, lon: live.lon } : null,
        next,
      },
      { "cache-control": "no-store" },
    );
  });

  /** Átszállás menet közben: a kiválasztott megállóban mi indul az érkezés után, eséllyel. */
  r.get("/engine/transfers", (req, res) => {
    const tripId = (req.query.get("trip") ?? "").trim();
    const stopId = (req.query.get("stop") ?? "").trim();
    if (!tripId || !stopId) throw new HttpError(400, "hiányzó ?trip= és ?stop=");
    const out = transferOptions(engine, ctx.insights, tripId, stopId);
    if (!out) throw new HttpError(404, "a menet nem áll meg itt, vagy még nincs betöltve a mai menetrend");
    sendJson(req, res, 200, out, { "cache-control": "no-store" });
  });

  /** A térkép „népszerű megállók” nézete: a mai menetrend csomópontjai (napi gyorsítótárral). */
  let popular: { date: string; ids: string[] } | null = null;
  r.get("/engine/stops/popular", (req, res) => {
    if (popular?.date !== engine.today) {
      const day = feeds.cachedDay(engine.today);
      if (!day) throw new HttpError(503, "még nincs betöltve a mai menetrend");
      popular = { date: engine.today, ids: popularStopIds(day.feed, day.services) };
    }
    sendJson(req, res, 200, popular, { "cache-control": "public, max-age=3600" });
  });

  /** Vonal-hőtérkép: megálló × óra  késés és késésnövekmény (lezárt napokból). */
  r.get("/engine/heat/route", async (req, res) => {
    const route = (req.query.get("route") ?? "").trim();
    if (!/^[\w-]{1,8}$/.test(route)) throw new HttpError(400, "hiányzó vagy érvénytelen ?route=");
    const day = feeds.cachedDay(engine.today);
    if (!day) throw new HttpError(503, "még nincs betöltve a mai menetrend");
    const data = await routeHeat(day, route, req.query.get("dir"), clampHeatQuery(req.query.get("days") ?? 28, req.query.get("daytype") ?? 0));
    if (!data) throw new HttpError(404, "ismeretlen vonal");
    sendJson(req, res, 200, data, { "cache-control": "public, max-age=600" });
  });

  /** Városi hőtérkép: megállóközönként, óránként mennyi időt veszít a busz a menetrendhez képest. */
  r.get("/engine/heat/city", async (req, res) => {
    const day = feeds.cachedDay(engine.today);
    if (!day) throw new HttpError(503, "még nincs betöltve a mai menetrend");
    const data = await cityHeat(day, clampHeatQuery(req.query.get("days") ?? 28, req.query.get("daytype") ?? 0));
    sendJson(req, res, 200, data, { "cache-control": "public, max-age=600" });
  });

  r.get("/engine/predict/status", (req, res) => sendJson(req, res, 200, predictor.status()));

  /** Élő forgalom: a most torlódott szakaszok (a buszok menetidejéből), nyomvonallal. */
  r.get("/engine/traffic/live", (req, res) => sendJson(req, res, 200, ctx.traffic.snapshot(), { "cache-control": "no-store" }));

  /** Élő flotta-rangsor: minden úton lévő MVK-jármű késése, hol szedte fel, és a villamos- és buszhálózat állapota. */
  r.get("/engine/fleet/live", (req, res) => sendJson(req, res, 200, ctx.fleet.snapshot(), { "cache-control": "no-store" }));

  /** A fejléc jelzéséhez: csak a villamos és a buszhálózat állapota. */
  r.get("/engine/fleet/status", (req, res) => {
    const s = ctx.fleet.snapshot();
    sendJson(req, res, 200, { at: s.at, tram: s.tram.state, bus: s.bus.state }, { "cache-control": "no-store" });
  });

  /** A flotta egy múltbeli pillanatban (?t= unix mp), az élővel azonos alakban, amíg van adat. */
  r.get("/engine/fleet/at", async (req, res) => {
    const t = Number(req.query.get("t"));
    if (!Number.isFinite(t) || t <= 0) throw new HttpError(400, "hiányzó ?t= (unix mp)");
    if (t > nowUnix()) throw new HttpError(400, "a jövő még nem látszik");
    const settled = t < nowUnix() - SETTLED_S;
    sendJson(req, res, 200, await boardAt(ctx, t), { "cache-control": settled ? "public, max-age=86400" : "no-store" });
  });

  /** A nap késésgörbéje (5 percenként) és összeomlásai; ?routes=14,23: ezeknek a vonalaknak a görbéje is. */
  r.get("/engine/fleet/day", async (req, res) => {
    const iso = isoOf(req.query.get("date"), engine.today);
    if (iso > engine.today) throw new HttpError(400, "a jövő még nem látszik");
    const want = routeList(req.query.get("routes"));
    const { lanes, ...day } = await fleetDay(ctx, iso);
    const out = want.length ? { ...day, lanes: (lanes ?? []).filter((l) => want.includes(l.route)) } : day;
    sendJson(req, res, 200, out, { "cache-control": iso < engine.today ? "public, max-age=3600" : "no-store" });
  });

  /**
   * Késési rekordok: ?period=day|7|30|all (a ?date= naptól visszafelé; all: minden nap, amiről adat van),
   * ?kind=late|early, ?mode=all|bus|tram, ?routes=14,23 (csak ezek a vonalak), ?limit= (legfeljebb 50).
   * Vonalanként a késő menetek aránya is.
   */
  r.get("/engine/fleet/records", async (req, res) => {
    const date = isoOf(req.query.get("date"), engine.today);
    const p = req.query.get("period");
    const period: RecordPeriod = p === "7" || p === "30" || p === "all" ? p : "day";
    const m = req.query.get("mode");
    const mode = m === "bus" || m === "tram" ? m : "all";
    const kind = req.query.get("kind") === "early" ? "early" : "late";
    const limit = Math.min(50, Math.max(1, Number(req.query.get("limit")) || 20));
    const routes = routeList(req.query.get("routes"));
    const settled = period !== "all" && date < engine.today;
    sendJson(req, res, 200, await fleetRecords(ctx, date > engine.today ? engine.today : date, period, { mode, kind, limit, routes }), {
      "cache-control": settled ? "public, max-age=3600" : "no-store",
    });
  });

  /**
   * Korábbi összeomlások visszafelé: ?before=NAP (alap: ma), ?days= ennyi napot néz át (legfeljebb 31),
   * ?limit= ennyit ad vissza, ?kind=tram|bus. A `next` nappal lehet folytatni.
   */
  r.get("/engine/fleet/breakdowns", async (req, res) => {
    const before = isoOf(req.query.get("before"), engine.today);
    const days = Math.min(31, Math.max(1, Number(req.query.get("days")) || 14));
    const limit = Math.min(50, Math.max(1, Number(req.query.get("limit")) || 20));
    const k = req.query.get("kind");
    const kind = k === "tram" || k === "bus" ? k : null;
    sendJson(req, res, 200, await findBreakdowns(ctx, before > engine.today ? engine.today : before, { days, limit, kind }), { "cache-control": "no-store" });
  });

  /** A késés-modell állapota: az utolsó tanítás visszamérése, és mi becsül most. */
  r.get("/engine/ml/status", async (req, res) => {
    const last = await latestReport();
    sendJson(req, res, 200, { inUse: ctx.forecaster.modelInfo(), lastTraining: last }, { "cache-control": "no-store" });
  });

  /**
   * A térképi mozgás-modell: a teszten mért és az élő pontszám (minden új fix leosztályozza az
   * előzőből mutatott pályát  modell és tartalék is), melyik becsül most, és az utolsó tanítás.
   */
  r.get("/engine/motion/status", async (req, res) => {
    const last = await latestMotionReport();
    sendJson(req, res, 200, { inUse: ctx.motion.status(), lastTraining: last }, { "cache-control": "no-store" });
  });

  /**
   * Forda-tábla: buszonként a mai menetek (lefutott / futó) és a forda-terv
   * szerinti következők. Idők a szolgáltatási nap kezdetétől, másodpercben.
   */
  r.get("/engine/blocks", async (req, res) => {
    // Egy korábbi nap forda-táblája az adatbázisból (lefutott menetek, terv nélkül).
    const asked = req.query.get("date");
    if (asked && asked !== engine.today) {
      if (!isPlausibleIso(asked, engine.today) || asked > engine.today) throw new HttpError(400, "érvénytelen ?date=");
      const data = await cached(`blocks:v1:${asked}`, 30 * DAY_S, () => pastBlocks(feeds, asked));
      return sendJson(req, res, 200, data, { "cache-control": "public, max-age=3600" });
    }
    const iso = engine.today;
    const day = feeds.cachedDay(iso);
    if (!day) throw new HttpError(503, "még nincs betöltve a mai menetrend");
    const midnight = localMidnightUnix(iso);
    const rel = (unix: number | null) => (unix == null ? null : unix - midnight);
    const tram = (routeId: string) => day.feed.routes.get(routeId)?.type === "900";
    type Row = { id: string; kind: "bus" | "tram"; runs: unknown[]; plan: unknown[]; first: number };
    const rows = new Map<string, Row>();
    const row = (id: string, routeId: string | null) => {
      let r = rows.get(id);
      if (!r) rows.set(id, (r = { id, kind: routeId && tram(routeId) ? "tram" : "bus", runs: [], plan: [], first: Infinity }));
      return r;
    };
    // A forda-tábla az MVK flottájáé (a Parkoló fül része); a Volán és a vasút nem kerül bele.
    for (const run of engine.todayRuns.values()) {
      if (!isMvkId(run.vehicleId)) continue;
      const r = row(run.vehicleId, run.routeId);
      r.first = Math.min(r.first, run.schedStartS);
      r.runs.push({
        t: run.tripId,
        r: run.routeShort,
        h: run.headsign,
        s: run.schedStartS,
        e: run.schedEndS,
        as: rel(run.actualStart),
        ae: rel(run.actualEnd ?? (run.status === "running" ? null : run.lastTs)),
        st: run.status,
        d: run.status === "running" ? run.lastDelayS : (run.endDelayS ?? run.lastDelayS),
      });
    }
    const plan = predictor.planSnapshot();
    for (const [vehicleId, slots] of plan?.byVehicle ?? []) {
      if (!isMvkId(vehicleId)) continue;
      for (const sl of slots) {
        const trip = day.feed.trips.get(sl.tripId);
        const r = row(vehicleId, trip?.routeId ?? null);
        r.first = Math.min(r.first, sl.startS);
        r.plan.push({ t: sl.tripId, r: sl.route, h: trip?.headsign ?? "", s: sl.startS, e: sl.endS, c: plan?.byTrip.get(sl.tripId)?.confidence ?? null });
      }
    }
    const vehicles = [...rows.values()].sort((a, b) => a.first - b.first || a.id.localeCompare(b.id, "hu", { numeric: true })).map(({ first: _f, ...r }) => r);
    sendJson(req, res, 200, { date: iso, midnight, now: nowUnix() - midnight, vehicles }, { "cache-control": "no-store" });
  });

  /** Parkoló: ki áll melyik végállomáson, ki van a kocsiszínben (élőben a `parking` WebSocket-témán is). */
  r.get("/engine/parking", (req, res) => {
    const snap = parking.snapshot();
    if (!snap) throw new HttpError(503, "még nincs betöltve a mai menetrend");
    sendJson(req, res, 200, snap, { "cache-control": "no-store" });
  });

  /** Az MVK hírei szerkezetes blokkokban, a szövegben említett járatok színeivel (lásd core/news.ts). */
  r.get("/engine/news", async (req, res) => {
    const feed = await ctx.news.get();
    if (!feed) throw new HttpError(503, "az MVK hírei most nem érhetők el");
    sendJson(req, res, 200, feed, { "cache-control": feed.stale ? "no-store" : "public, max-age=120" });
  });

  /**
   * Útvonaltervezés: ?from=stop:SP85 | lat,lon  &to=…  &at=ISO-időpont | unix  &arriveBy=1
   * Múltbeli időpontra a tényleges menetek adataival válaszol.
   */
  r.get("/engine/plan", async (req, res) => {
    const from = (req.query.get("from") ?? "").trim();
    const to = (req.query.get("to") ?? "").trim();
    if (!from || !to) throw new HttpError(400, "hiányzó ?from= és ?to=");
    const atRaw = req.query.get("at");
    const at = !atRaw ? nowUnix() : /^\d+$/.test(atRaw) ? Number(atRaw) : Math.floor(Date.parse(atRaw) / 1000);
    if (!Number.isFinite(at)) throw new HttpError(400, "érvénytelen ?at=");
    const arriveBy = req.query.get("arriveBy") === "1";
    const rawLimit = Number(req.query.get("limit") ?? 4);
    const limit = Number.isInteger(rawLimit) ? rawLimit : 4;
    // ?modes=: a felhasználó bekapcsolt módjai (nélküle csak MVK, mint eddig)
    const rawModes = req.query.get("modes");
    const modes = rawModes ? parseModes(rawModes) : undefined;
    const run = () => plan(engine, { from, to, at, arriveBy, limit, modes }, ctx.insights);
    // A múltbeli tervezés (tényadatokból) már nem változik  a pár órán belüli
    // még kaphat késve beérő adatot, ezért az csak röviden él; az élő mindig friss.
    const age = nowUnix() - at;
    const key = `plan:${from}:${to}:${at}:${arriveBy ? 1 : 0}:${limit}:${modes ? [...modes].sort().join(",") : "mvk"}`;
    const result = age > SETTLED_S ? await cached(key, age > 6 * 3600 ? DAY_S : 120, run) : await run();
    if ("error" in result) throw new HttpError(404, String(result.error));
    sendJson(req, res, 200, result, { "cache-control": result.mode === "past" ? "public, max-age=3600" : "no-store" });
  });

  r.get("/engine/segment", async (req, res) => {
    const from = (req.query.get("from") ?? "").trim();
    const to = (req.query.get("to") ?? "").trim();
    const atRaw = req.query.get("at");
    const at = atRaw ? Math.floor(Date.parse(atRaw) / 1000) : nowUnix();
    if (!from || !to || !Number.isFinite(at)) throw new HttpError(400, "hiányzó ?from= és ?to=");
    const est = await cached(`segment:${from}:${to}:${Math.floor(at / 300)}`, 120, () => segmentEstimate(engine, from, to, at));
    if (!est) throw new HttpError(404, "nincs közvetlen járat a két megálló között");
    sendJson(req, res, 200, est);
  });
}

/**
 * Idővonal-lejátszáshoz: az összes pont egy legfeljebb 2 órás ablakban,
 * járművenként tömörítve ([ts, lat, lon, bearing, vonalindex]).
 */
/**
 * `?modes=` → mely járművek kellenek az idővonalra: MVK (előtag nélküli azonosító)
 * és / vagy a regionális feedek előtagjai (`hkir` Volán, `1` vasút). Nélküle csak MVK.
 */
export function historyPrefixes(raw: string | null): { mvk: boolean; feeds: string[]; key: string } {
  if (!raw) return { mvk: true, feeds: [], key: "mvk" };
  const modes = parseModes(raw);
  const feeds = [...(modes.has("coach") ? ["hkir"] : []), ...(modes.has("rail") ? ["1"] : [])];
  const mvk = modes.has("bus") || modes.has("tram");
  return { mvk, feeds, key: `${mvk ? "m" : ""}${feeds.join("+")}` };
}

/** Egy lezárt nap forda-táblája: járművenként a lefutott menetek, a trip_run-ból. */
async function pastBlocks(feeds: Ctx["feeds"], iso: string) {
  const day = await feeds.mvkServiceDay(iso);
  const midnight = localMidnightUnix(iso);
  const rows = await sql<{
    vehicle_id: string; trip_id: string; route_short: string; route_id: string | null; headsign: string | null; sched_start_s: number; sched_end_s: number;
    as: number | null; ae: number | null; status: string; d: number | null;
  }>(
    `SELECT vehicle_id, trip_id, route_short, route_id, headsign, sched_start_s, sched_end_s,
            extract(epoch FROM actual_start)::int AS "as", extract(epoch FROM coalesce(actual_end, last_seen_at))::int AS ae, status,
            coalesce(end_delay_s, last_delay_s) AS d
       FROM trip_run WHERE service_date = $1 AND status <> 'aborted' AND vehicle_id NOT LIKE '%:%'
      ORDER BY vehicle_id, sched_start_s`,
    [iso],
  );
  type Row = { id: string; kind: "bus" | "tram"; runs: unknown[]; plan: unknown[]; first: number };
  const byVehicle = new Map<string, Row>();
  for (const x of rows) {
    const tram = day ? day.feed.routes.get(x.route_id ?? "")?.type === "900" : /^\d*A?V$/.test(x.route_short);
    let r = byVehicle.get(x.vehicle_id);
    if (!r) byVehicle.set(x.vehicle_id, (r = { id: x.vehicle_id, kind: tram ? "tram" : "bus", runs: [], plan: [], first: Infinity }));
    r.first = Math.min(r.first, x.sched_start_s);
    r.runs.push({
      t: x.trip_id,
      r: x.route_short,
      h: x.headsign ?? "",
      s: x.sched_start_s,
      e: x.sched_end_s,
      as: x.as == null ? null : x.as - midnight,
      ae: x.ae == null ? null : x.ae - midnight,
      st: x.status === "running" ? "complete" : x.status,
      d: x.d,
    });
  }
  const vehicles = [...byVehicle.values()].sort((a, b) => a.first - b.first || a.id.localeCompare(b.id, "hu", { numeric: true })).map(({ first: _f, ...r }) => r);
  return { date: iso, midnight, now: null, vehicles };
}

/** alakzat → vonal feedenként (a régi pingek vonalának visszakereséséhez) */
const shapeRoutes = new WeakMap<Feed, Map<string, string>>();

/**
 * Egy menetazonosító vonala a feedben. Ha a menet nincs benne (a ping idején
 * lejárt vagy hiányzott a menetrend), az MVK-azonosítóban lévő alakzatból.
 */
function routeOfTrip(feed: Feed, id: string): string | null {
  const t = feed.trips.get(id);
  if (t) return feed.routes.get(t.routeId)?.short ?? null;
  const parsed = parseMvkTripId(id);
  if (!parsed) return null;
  let byShape = shapeRoutes.get(feed);
  if (!byShape) {
    byShape = new Map();
    for (const x of feed.trips.values()) {
      const r = feed.routes.get(x.routeId)?.short;
      if (r && !byShape.has(x.shapeId)) byShape.set(x.shapeId, r);
    }
    shapeRoutes.set(feed, byShape);
  }
  return byShape.get(parsed.shapeId) ?? null;
}

async function historyFrames(feeds: Ctx["feeds"], from: number, to: number, route: string | null, prefixes = historyPrefixes(null)) {
  const rows = await sql<{ id: string; ts: number; lat: number; lon: number; bearing: number | null; route_short: string | null; trip_id: string | null; rt: string | null }>(
    `SELECT vehicle_id AS id, extract(epoch FROM ts)::int AS ts, round(lat::numeric, 6)::float8 AS lat, round(lon::numeric, 6)::float8 AS lon,
            bearing, route_short, trip_id, rt_trip_id AS rt
       FROM veh_ping WHERE ts BETWEEN to_timestamp($1) AND to_timestamp($2)
        AND (($3::bool AND vehicle_id NOT LIKE '%:%') OR split_part(vehicle_id, ':', 1) = ANY($4::text[]))
        ${route ? "AND route_short = $5" : ""}
      ORDER BY vehicle_id, ts`,
    route ? [from, to, prefixes.mvk, prefixes.feeds, route] : [from, to, prefixes.mvk, prefixes.feeds],
  );
  // Pontonként a vonal is (indexelve a jármű `routes` listájába): egy ablakon
  // belül a busz vonalat válthat, és az ikonnak mindig az aktuálisat kell mutatnia.
  // A vonal nélküli pingek (a menet a ping idején nem volt feloldható) a nap, ennek híján a mai menetrendből.
  if (!route && rows.some((x) => !x.route_short && (x.rt || x.trip_id))) {
    const days = [await feeds.mvkServiceDay(serviceClock(from).iso), await feeds.mvkServiceDay(serviceClock().iso)].filter((d) => d != null);
    const memo = new Map<string, string | null>();
    for (const x of rows) {
      const id = x.route_short ? null : (x.trip_id ?? x.rt);
      if (!id) continue;
      if (!memo.has(id)) memo.set(id, days.map((d) => routeOfTrip(d.feed, id)).find((r) => r != null) ?? null);
      x.route_short = memo.get(id) ?? null;
    }
  }
  const byVehicle: Record<string, { route: string | null; trip: string | null; routes: string[]; p: [number, number, number, number | null, number][]; d?: [number, number][] }> = {};
  for (const x of rows) {
    const v = (byVehicle[x.id] ??= { route: x.route_short, trip: x.trip_id, routes: [], p: [] });
    let ri = -1;
    if (x.route_short) {
      v.route = x.route_short;
      ri = v.routes.indexOf(x.route_short);
      if (ri < 0) ri = v.routes.push(x.route_short) - 1;
    }
    if (x.trip_id) v.trip = x.trip_id;
    v.p.push([x.ts, x.lat, x.lon, x.bearing, ri]);
  }
  // A késés megállónként (a visszajátszás buborékához): az ablak előtti fél óra is, hogy az elején is legyen érték.
  const delays = await sql<{ id: string; ts: number; d: number }>(
    `SELECT vehicle_id AS id, extract(epoch FROM ts)::int AS ts, delay_s AS d FROM stop_event
      WHERE ts BETWEEN to_timestamp($1) - interval '30 minutes' AND to_timestamp($2) AND vehicle_id = ANY($3::text[])
      ORDER BY vehicle_id, ts`,
    [from, to, Object.keys(byVehicle)],
  );
  for (const x of delays) (byVehicle[x.id].d ??= []).push([x.ts, x.d]);
  return byVehicle;
}
