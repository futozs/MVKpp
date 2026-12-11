/**
 * Az útvonaltervező tiszta része (RAPTOR): se adatbázis, se motor. Így a fő szál
 * és a tervező szál (planThread) ugyanazt a kódot futtatja.
 */
import { fastDistM, type ServiceDay, type TransitMode } from "@mvk/core";

export const WALK_MPS = 1.25;
export const WALK_DETOUR = 1.3;
const MAX_FOOTPATH_M = 450;
export const MAX_ACCESS_M = 700;
export const MIN_TRANSFER_S = 60;
export const MAX_ROUNDS = 4;
export const INF = 1e12;

export type PStop = { id: string; name: string; lat: number; lon: number };
/** `key`: a vonal kulcsa a statisztikában (MVK: a rövid név, máshol a vonal-azonosító); `mode`: a közlekedési mód */
export type PTrip = { id: string; routeId: string; short: string; key: string; mode: TransitMode; long: string; color: string; text: string; type: string; headsign: string; dep: number[]; arr: number[]; tripShort?: string };
export type Pattern = { stops: number[]; trips: PTrip[]; shapeId: string | null };
export type Net = {
  iso: string;
  feedVersion: string;
  source: "feed" | "legacy";
  fallback: string | null;
  stops: PStop[];
  stopIdx: Map<string, number>;
  patterns: Pattern[];
  stopPatterns: { p: number; pos: number }[][];
  foot: { to: number; s: number }[][];
  day: ServiceDay | null;
};

/** gyalogos átszállás két megálló közt (mp), ha elég közel vannak */
export function footS(sa: PStop, sb: PStop): number | null {
  if (Math.abs(sa.lat - sb.lat) > 0.005 || Math.abs(sa.lon - sb.lon) > 0.007) return null;
  const d = fastDistM(sa.lat, sa.lon, sb.lat, sb.lon);
  if ((d > MAX_FOOTPATH_M && sa.name !== sb.name) || d > 900) return null;
  return Math.round((d * WALK_DETOUR) / WALK_MPS) + 20;
}

/** megálló → minta-pozíciók és a gyalogos átszállások (n² pár: a hálózatépítés nehéz része) */
export function linkNet(base: Pick<Net, "stops" | "patterns">): Pick<Net, "stopPatterns" | "foot"> {
  const n = base.stops.length;
  const stopPatterns: Net["stopPatterns"] = Array.from({ length: n }, () => []);
  base.patterns.forEach((pt, p) => pt.stops.forEach((s, pos) => stopPatterns[s].push({ p, pos })));
  const foot: Net["foot"] = Array.from({ length: n }, () => []);
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const s = footS(base.stops[a], base.stops[b]);
      if (s == null) continue;
      foot[a].push({ to: b, s });
      foot[b].push({ to: a, s });
    }
  }
  return { stopPatterns, foot };
}

export type NetBase = Omit<Net, "stopPatterns" | "foot">;

/** a menetek indulás szerint rendezve (a keresés ezt várja) */
export function sortTrips(base: NetBase): NetBase {
  for (const p of base.patterns) p.trips.sort((x, y) => x.dep[0] - y.dep[0]);
  return base;
}

export function finishNet(base: NetBase): Net {
  sortTrips(base);
  return { ...base, ...linkNet(base) };
}

export type Parent =
  | { t: "origin"; walk: number }
  | { t: "ride"; p: number; trip: PTrip; board: number; alight: number; from: number }
  | { t: "walk"; from: number; s: number };

export type Endpoint = { stop: number; walk: number };

export type Search = { tau: Float64Array[]; parent: (Parent | null)[][] };

/**
 * Körönkénti legkorábbi érkezés minden megállóba. `dests`: ha megvan, a célnál
 * későbbi címkéket nem visszük tovább (gyorsabb); null: teljes keresés.
 * `skip`: kihagyandó menetek (az MVK által ma kihúzottak  azokra nem tervezünk);
 * `modes`: csak ezekkel a közlekedési módokkal (a felhasználó beállítása szerint);
 * `until`: ennél későbbi érkezés már nem érdekes (a nap mp-e).
 */
export function search(net: Net, origins: Endpoint[], dests: Endpoint[] | null, dep: number, skip: ReadonlySet<string> = new Set(), modes: ReadonlySet<TransitMode> | null = null, until = INF): Search {
  const n = net.stops.length;
  const tau: Float64Array[] = Array.from({ length: MAX_ROUNDS + 1 }, () => new Float64Array(n).fill(INF));
  const parent: (Parent | null)[][] = Array.from({ length: MAX_ROUNDS + 1 }, () => new Array(n).fill(null));
  const best = new Float64Array(n).fill(INF);
  let marked = new Set<number>();
  for (const o of origins) {
    const t = dep + o.walk;
    if (t < tau[0][o.stop]) {
      tau[0][o.stop] = t;
      best[o.stop] = t;
      parent[0][o.stop] = { t: "origin", walk: o.walk };
      marked.add(o.stop);
    }
  }
  const destBest = () => {
    let b = INF;
    for (const d of dests ?? []) b = Math.min(b, best[d.stop] + d.walk);
    return b;
  };

  for (let k = 1; k <= MAX_ROUNDS; k++) {
    const queue = new Map<number, number>();
    for (const s of marked)
      for (const { p, pos } of net.stopPatterns[s]) {
        const cur = queue.get(p);
        if (cur == null || pos < cur) queue.set(p, pos);
      }
    const nextMarked = new Set<number>();
    const bound = Math.min(destBest(), until);
    for (const [p, startPos] of queue) {
      const pat = net.patterns[p];
      let trip: PTrip | null = null;
      let boardPos = -1;
      let boardStop = -1;
      for (let i = startPos; i < pat.stops.length; i++) {
        const s = pat.stops[i];
        if (trip) {
          const a = trip.arr[i];
          if (a < Math.min(best[s], bound)) {
            tau[k][s] = a;
            best[s] = a;
            parent[k][s] = { t: "ride", p, trip, board: boardPos, alight: i, from: boardStop };
            nextMarked.add(s);
          }
        }
        const prevArr = tau[k - 1][s];
        if (prevArr < INF && (!trip || prevArr + (k > 1 ? MIN_TRANSFER_S : 0) <= trip.dep[i])) {
          const need = prevArr + (k > 1 ? MIN_TRANSFER_S : 0);
          let cand: PTrip | null = null;
          for (const t of pat.trips) if (!skip.has(t.id) && (!modes || modes.has(t.mode)) && t.dep[i] >= need && (!cand || t.dep[i] < cand.dep[i])) cand = t;
          if (cand && (!trip || cand.dep[i] < trip.dep[i])) {
            trip = cand;
            boardPos = i;
            boardStop = s;
          }
        }
      }
    }
    for (const s of [...nextMarked]) {
      for (const f of net.foot[s]) {
        const a = tau[k][s] + f.s;
        if (a < tau[k][f.to] && a < best[f.to] && a <= until) {
          tau[k][f.to] = a;
          best[f.to] = a;
          parent[k][f.to] = { t: "walk", from: s, s: f.s };
          nextMarked.add(f.to);
        }
      }
    }
    if (!nextMarked.size) break;
    marked = nextMarked;
  }
  return { tau, parent };
}

/** a k. körös címke útja visszafelé a kiindulásig (null, ha nem az indulásból jön) */
export function trace(sr: Search, k: number, stop: number): { legs: Parent[]; stops: number[] } | null {
  const legs: Parent[] = [];
  const stops: number[] = [];
  let s = stop;
  let r = k;
  for (let guard = 0; guard < 20; guard++) {
    const pa = sr.parent[r][s];
    if (!pa) break;
    legs.unshift(pa);
    stops.unshift(s);
    if (pa.t === "origin") break;
    if (pa.t === "ride") {
      s = pa.from;
      r -= 1;
    } else s = pa.from;
  }
  return legs[0]?.t === "origin" ? { legs, stops } : null;
}

export function raptor(net: Net, origins: Endpoint[], dests: Endpoint[], dep: number, skip: ReadonlySet<string> = new Set(), modes: ReadonlySet<TransitMode> | null = null) {
  const sr = search(net, origins, dests, dep, skip, modes);
  // Pareto: körönként (átszállásszám) a legjobb érkezés.
  type Journey = { arrival: number; rounds: number; dest: Endpoint; legs: Parent[]; stops: number[] };
  const out: Journey[] = [];
  let bestSoFar = INF;
  for (let k = 1; k <= MAX_ROUNDS; k++) {
    let bd: Endpoint | null = null;
    let ba = INF;
    for (const d of dests) {
      const a = sr.tau[k][d.stop] + d.walk;
      if (a < ba) {
        ba = a;
        bd = d;
      }
    }
    if (!bd || ba >= bestSoFar) continue;
    bestSoFar = ba;
    const path = trace(sr, k, bd.stop);
    if (path) out.push({ arrival: ba, rounds: k, dest: bd, ...path });
  }
  return out;
}

export type Journey = ReturnType<typeof raptor>[number] & { dep: number };
export type JourneyQuery = { origins: Endpoint[]; dests: Endpoint[]; target: number; arriveBy: boolean; limit: number; skip: ReadonlySet<string>; modes: ReadonlySet<TransitMode> };

/** Több egymást követő RAPTOR-kör: a legjobb `limit` utazás az időpont körül. */
export function journeys(net: Net, q: JourneyQuery): Journey[] {
  const { origins, dests, target, limit, skip, modes } = q;
  const found = new Map<string, Journey>();
  let t = target - (q.arriveBy ? 2 * 3600 : 0);
  // Indulási időre: néhány egymást követő indulás elég. Érkezésire: a célidőig végigmegyünk.
  const more = (iter: number) => (q.arriveBy ? iter < 60 && t < target : iter < 16 && found.size < limit * 3);
  for (let iter = 0; more(iter); iter++) {
    const js = raptor(net, origins, dests, t, skip, modes);
    if (!js.length) break;
    let nextT = INF;
    for (const j of js) {
      const first = j.legs.find((x) => x.t === "ride") as Extract<Parent, { t: "ride" }> | undefined;
      if (!first) continue;
      const depAt = first.trip.dep[first.board];
      nextT = Math.min(nextT, depAt + 60);
      const key = j.legs.map((x) => (x.t === "ride" ? `${x.trip.id}:${x.board}-${x.alight}` : x.t)).join("|");
      if (!found.has(key)) found.set(key, { ...j, dep: depAt });
    }
    if (nextT >= INF || nextT <= t) break;
    t = nextT;
  }
  let list = [...found.values()];
  if (q.arriveBy) {
    list = list.filter((j) => j.arrival <= target).sort((a, b) => b.dep - a.dep || a.arrival - b.arrival);
  } else {
    // Ne kínáljunk olyat, ami később indul ÉS később ér be, mint egy másik.
    list.sort((a, b) => a.arrival - b.arrival || a.rounds - b.rounds);
    list = list.filter((j, i) => !list.slice(0, i).some((x) => x.dep >= j.dep && x.arrival <= j.arrival && x.rounds <= j.rounds));
    list.sort((a, b) => a.dep - b.dep);
  }
  return list.slice(0, limit);
}
