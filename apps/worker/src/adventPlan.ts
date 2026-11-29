/**
 * Elkapó: honnan, mivel és melyik megállóba menj, hogy pár perccel az adventi
 * villamos előtt odaérj. A villamos ma még hátralévő menetei a RAPTOR-hálózatba
 * kerülnek (az élő késéssel eltolva); az odajutás gyalog vagy bármelyik MVK-járattal megy.
 */
import { fastDistM, localMidnightUnix, MVK_MODES, nowUnix, serviceClock, type TransitMode } from "@mvk/core";
import type { CatchLeg, CatchOption, CatchPlan } from "@mvk/core/advent/catch";
import { adventRuns, type AdventRun, type FeedAdventTrip } from "@mvk/core/advent/runs";
import { dayPlan, seasonOn, type AdventSeason } from "@mvk/core/advent/season";
import type { AdventTracker } from "./advent.ts";
import type { Engine } from "./engine.ts";
import {
  cancelledToday,
  endpoints,
  INF,
  LEG_MODE,
  MAX_ACCESS_M,
  MAX_ROUNDS,
  netFor,
  search,
  trace,
  WALK_DETOUR,
  WALK_MPS,
  withAdventRuns,
  type Endpoint,
  type Net,
  type Parent,
  type Search,
} from "./planner.ts";

export const CATCH_PLAN = {
  /** gyalog legkésőbb ennyivel érj oda (mp): a vártnál korábban is jöhet */
  walkMarginS: 120,
  /** gyalog ennyi az a minimum, amivel még elkapod, ha pontos (mp) */
  walkMinS: 30,
  /** járművel ennyivel: a busz is késhet */
  rideMarginS: 150,
  /** csak gyalog legfeljebb ennyit (m) */
  walkOnlyM: 1500,
  /** ennyi következő menetet nézünk (irányonként kettőt) */
  runsAhead: 4,
  /** az indulási idők söprése: ilyen lépésben (mp), legfeljebb ennyi időre előre */
  sweepS: 5 * 60,
  horizonS: 150 * 60,
  /** egy újabb jármű csak ennyi nyereségért (mp): pár percért nem szállunk fel egy szembe menő villamosra */
  boardS: 10 * 60,
};

export type CatchInput = {
  /** a hálózat a befűzött adventi menetekkel (withAdventRuns) */
  net: Net;
  runs: AdventRun[];
  adventTrips: ReadonlySet<string>;
  season: AdventSeason;
  origin: { eps: Endpoint[]; point: { lat: number; lon: number; name: string } };
  now: number;
  /** a ma kihúzott menetek */
  skip?: ReadonlySet<string>;
  /** a menet élő késése (mp), ha úton van */
  liveDelay?: (tripId: string) => number | null;
};

type Ride = Extract<Parent, { t: "ride" }>;
type Path = { legs: Parent[]; stops: number[] };
/** a nap mp-ében: `leave` indulás, `arrive` odaérés a megállóhoz (a menet élő késésével) */
type Reach = { leave: number; arrive: number; path: Path | null };
type Cand = { run: AdventRun; pos: number; si: number; reach: Reach };

const MODES: ReadonlySet<TransitMode> = new Set(MVK_MODES);

const lastRide = (p: Path): Ride | null => {
  for (let i = p.legs.length - 1; i >= 0; i--) {
    const l = p.legs[i];
    if (l.t === "ride") return l;
  }
  return null;
};

const firstRide = (p: Path): Ride | null => p.legs.find((l): l is Ride => l.t === "ride") ?? null;

const rides = (r: Reach) => r.path?.legs.filter((l) => l.t === "ride").length ?? 0;
/** az út gyaloglása (mp): a kiindulástól a megállóig, az átszállásokkal együtt */
const walked = (r: Reach) => (r.path ? r.path.legs.reduce((s, l) => s + (l.t === "origin" ? l.walk : l.t === "walk" ? l.s : 0), 0) : r.arrive - r.leave);
/**
 * Minél később indulsz, annál jobb; minden jármű `boardS`-et ér, a gyaloglás még egyszer számít:
 * inkább várj ott, ahol leszálltál, mint hogy elébe gyalogolj a villamosnak.
 */
const worth = (r: Reach) => r.leave - rides(r) * CATCH_PLAN.boardS - walked(r);

/**
 * Irányonként (Felső-Majláth, Tiszai pu. felé) a legkorábbi menet, amit még elérsz, és rajta az a megálló,
 * ahol a legkevesebb idő megy el az indulástól a villamosig (`worth`): ugyanarra a villamosra nem szállunk
 * át és nem gyalogolunk pár percért, hogy elébe menjünk. Járművel a legkésőbb induló, még jó út:
 * az indulási időket `sweepS` lépésben söpörjük, a választottat percre pontosítjuk.
 */
export function catchOptions(inp: CatchInput): CatchOption[] {
  const { net, season, origin, now } = inp;
  const midnight = localMidnightUnix(net.iso);
  const t0 = now - midnight;
  const skip = inp.skip ?? new Set<string>();
  // odafelé nem az adventi villamossal: azt éppen elkapni akarjuk
  const accessSkip = new Set([...skip, ...inp.adventTrips]);
  const runs = inp.runs.slice(0, CATCH_PLAN.runsAhead);
  const until = Math.min(t0 + CATCH_PLAN.horizonS, Math.max(t0, ...runs.map((r) => r.stops[r.stops.length - 1].t - midnight)));

  const arrival = (path: Path, a: number) => {
    const last = lastRide(path);
    return a + Math.max(0, (last && inp.liveDelay?.(last.trip.id)) ?? 0);
  };
  const leaveOf = (path: Path) => {
    const first = firstRide(path);
    const o = path.legs[0];
    return (first ? first.trip.dep[first.board] : t0) - (o.t === "origin" ? o.walk : 0);
  };

  /**
   * Az 1-es vonalon a villamosok nem előzik egymást: ha az utolsó szakasz egy azonos
   * irányú villamos, és az adventi már előtte jár (vagy elhagyta a felszállást), nem érjük utol.
   */
  const overtakes = (path: Path, run: AdventRun) => {
    const last = lastRide(path);
    if (!last || last.trip.mode !== "tram") return false;
    const boardId = net.stops[net.patterns[last.p].stops[last.board]].id;
    if (!season.stops.some((s) => (run.dir === "out" ? s.out : s.back) === boardId)) return false;
    const at = run.stops.find((s) => s.stopId === boardId);
    return !at || at.t - midnight < last.trip.dep[last.board];
  };

  /** a legkevesebb átszállással időben odaérő út a keresésből */
  const rideTo = (sr: Search, run: AdventRun, si: number, deadline: number): Reach | null => {
    for (let k = 1; k <= MAX_ROUNDS; k++) {
      const a = sr.tau[k][si];
      if (a >= INF) continue;
      const path = trace(sr, k, si);
      if (!path || overtakes(path, run)) continue;
      const arrive = arrival(path, a);
      if (arrive + CATCH_PLAN.rideMarginS <= deadline) return { leave: leaveOf(path), arrive, path };
    }
    return null;
  };

  // megállónként a legkésőbbi még jó indulás: gyalog pontosan, járművel söpréssel
  type Cell = { si: number; deadline: number; best: Reach | null; open: boolean };
  const cells = runs.map((run) =>
    run.stops.map((rs): Cell | null => {
      const si = net.stopIdx.get(rs.stopId);
      if (si == null) return null;
      const st = net.stops[si];
      const d = fastDistM(origin.point.lat, origin.point.lon, st.lat, st.lon);
      const walkS = Math.round((d * WALK_DETOUR) / WALK_MPS);
      const deadline = rs.t - midnight;
      const onFoot = d <= CATCH_PLAN.walkOnlyM && t0 + walkS + CATCH_PLAN.walkMinS <= deadline;
      const leave = Math.max(t0, deadline - CATCH_PLAN.walkMarginS - walkS);
      return { si, deadline, best: onFoot ? { leave, arrive: leave + walkS, path: null } : null, open: deadline <= until };
    }),
  );
  for (let tau = t0; tau <= until; tau += CATCH_PLAN.sweepS) {
    if (!cells.some((row) => row.some((c) => c?.open))) break;
    const sr = search(net, origin.eps, null, tau, accessSkip, MODES, until);
    runs.forEach((run, ri) =>
      cells[ri].forEach((c) => {
        if (!c?.open) return;
        const got = rideTo(sr, run, c.si, c.deadline);
        // később indulva sem lesz jobb: ennél a megállónál vége a söprésnek
        if (!got) c.open = false;
        else if (!c.best || worth(got) > worth(c.best)) c.best = got;
      }),
    );
  }

  /** a söprés lépésközén belül: percenként még később indulva is odaér-e */
  const refine = (run: AdventRun, si: number, deadline: number, r: Reach): Reach => {
    let cur = r;
    for (let i = 0; cur.path && i < CATCH_PLAN.sweepS / 60; i++) {
      const sr = search(net, origin.eps, [{ stop: si, walk: 0 }], cur.leave + 60, accessSkip, MODES, until);
      const next = rideTo(sr, run, si, deadline);
      if (!next || worth(next) <= worth(cur)) break;
      cur = next;
    }
    return cur;
  };

  const picked: Cand[] = [];
  for (const [ri, run] of runs.entries()) {
    if (picked.some((c) => c.run.dir === run.dir)) continue;
    const cost = (c: Cand) => run.stops[c.pos].t - midnight - worth(c.reach);
    const coarse = cells[ri].flatMap((c, pos): Cand[] => (c?.best ? [{ run, pos, si: c.si, reach: c.best }] : []));
    if (!coarse.length) continue;
    // a söprés lépésköze miatt a percre pontosított út legfeljebb ~`sweepS`-sel jobb: csak ezeket érdemes pontosítani
    const floor = Math.min(...coarse.map(cost));
    let calm: Cand | null = null;
    for (const c of coarse) {
      if (cost(c) >= floor + CATCH_PLAN.sweepS) continue;
      const fine: Cand = { ...c, reach: refine(run, c.si, run.stops[c.pos].t - midnight, c.reach) };
      if (!calm || cost(fine) < cost(calm)) calm = fine;
    }
    if (calm) picked.push(calm);
  }

  picked.sort((a, b) => a.run.stops[a.pos].t - b.run.stops[b.pos].t);
  return picked.map(({ run, pos, si, reach }) => {
    const rs = run.stops[pos];
    const stop = net.stops[si];
    const legs = reach.path ? legsOf(net, reach.path, origin.point, midnight, inp.liveDelay) : [walkLeg(origin.point.name, stop.name, midnight + reach.leave, midnight + reach.arrive, origin.point, stop)];
    return {
      run: run.key,
      dir: run.dir,
      headsign: run.headsign,
      live: run.live,
      uncertain: run.uncertain,
      stop: rs.stop,
      name: season.stops[rs.stop].name,
      at: rs.t,
      sched: rs.sched,
      leave: midnight + reach.leave,
      arrive: midnight + reach.arrive,
      slackS: rs.t - (midnight + reach.arrive),
      walkOnly: reach.path == null,
      legs,
    };
  });
}

function walkLeg(from: string, to: string, dep: number, arr: number, a: { lat: number; lon: number }, b: { lat: number; lon: number }): CatchLeg {
  return { kind: "walk", from, to, dep, arr, m: Math.round(fastDistM(a.lat, a.lon, b.lat, b.lon)) };
}

function legsOf(net: Net, path: Path, from: { lat: number; lon: number; name: string }, midnight: number, liveDelay?: (tripId: string) => number | null): CatchLeg[] {
  const out: CatchLeg[] = [];
  const o = path.legs[0];
  const first = firstRide(path);
  let cursor = first ? first.trip.dep[first.board] : 0;
  if (o.t === "origin" && o.walk > 0) {
    const s = net.stops[path.stops[0]];
    out.push(walkLeg(from.name, s.name, midnight + cursor - o.walk, midnight + cursor, from, s));
  }
  for (let i = 1; i < path.legs.length; i++) {
    const l = path.legs[i];
    if (l.t === "walk") {
      const a = net.stops[l.from];
      const b = net.stops[path.stops[i]];
      // átszállás az azonos nevű megálló másik oszlopára: nem külön lépés
      if (a.name !== b.name) out.push(walkLeg(a.name, b.name, midnight + cursor, midnight + cursor + l.s, a, b));
      cursor += l.s;
    } else if (l.t === "ride") {
      const pat = net.patterns[l.p];
      const t = l.trip;
      out.push({
        kind: "ride",
        mode: LEG_MODE[t.mode],
        route: t.short,
        color: t.color,
        text: t.text,
        headsign: t.headsign,
        from: net.stops[pat.stops[l.board]].name,
        to: net.stops[pat.stops[l.alight]].name,
        dep: midnight + t.dep[l.board],
        arr: midnight + t.arr[l.alight],
        stops: l.alight - l.board,
        delayS: liveDelay?.(t.id) ?? null,
      });
      cursor = t.arr[l.alight];
    }
  }
  return out;
}

/** a betöltött feed ADV-menetei (ha az MVK már közzétette őket) */
export function feedAdventTrips(net: Net, season: AdventSeason): FeedAdventTrip[] {
  const midnight = localMidnightUnix(net.iso);
  const out: FeedAdventTrip[] = [];
  for (const p of net.patterns)
    for (const t of p.trips)
      if (season.routeShorts.includes(t.short)) out.push({ id: t.id, stops: p.stops.map((s, i) => ({ stopId: net.stops[s].id, dep: midnight + t.dep[i] })) });
  return out;
}

export async function adventPlan(engine: Engine, advent: AdventTracker, from: string, now = nowUnix()): Promise<CatchPlan | { error: string }> {
  const iso = serviceClock(now).iso;
  const season = seasonOn(iso);
  if (!season) return { error: "Ma nem jár az adventi villamos." };
  const base = await netFor(engine, iso);
  if (!base) return { error: "Erre a napra nincs menetrend." };
  const day = advent.live(now);
  const feedTrips = feedAdventTrips(base, season);
  const onRoad = day?.trips.find((t) => t.verdict === "running" && t.key === day.now.trip);
  const running = onRoad ? { key: onRoad.key, delayS: day?.now.delayS ?? null } : null;
  const runs = adventRuns(season, dayPlan(season, iso), day?.etas ?? null, now, feedTrips, running);
  const place = (id: string) => {
    const s = engine.feeds.latest()?.stops.get(id) ?? base.day?.feed.stops.get(id);
    return s ? { name: s.name, lat: s.lat, lon: s.lon } : null;
  };
  const { net, tripIds } = withAdventRuns(base, runs, season, place);
  const origin = endpoints(net, from, MAX_ACCESS_M, place);
  if (!origin) return { error: "Ismeretlen kiindulópont, vagy nincs a közelében megálló." };
  const options = catchOptions({
    net,
    runs,
    adventTrips: tripIds,
    season,
    origin,
    now,
    skip: iso === engine.today ? cancelledToday(engine) : new Set(),
    liveDelay: (id) => engine.matcher.liveDelay(id, now),
  });
  const plan: CatchPlan = { at: now, date: iso, from: origin.point, live: day != null, source: feedTrips.length ? "feed" : "poster", runsLeft: runs.length, options };
  return plan;
}
