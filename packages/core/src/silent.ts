/**
 * Jel nélküli menet becsült helye: a menetrend és a várható késés idővonalán.
 *
 * Két eset: a busz a menete közben elnémult (rossz fedélzeti egység, ~10 percenként
 * küld), ilyenkor az utolsó ismert pontjától visszük tovább; vagy egyáltalán nem
 * küld jelet, ilyenkor a kiinduló megállótól a menetrend és a várható késés szerint.
 */
import type { StopAlong } from "./gtfs/feed.ts";

/** a becslés ennél gyorsabban nem viszi a buszt (m/s) */
const MAX_SPEED_MS = 16;
/** a végállomásra ért becsült busz ennyi ideig marad kint (mp) */
const ARRIVED_HOLD_S = 60;

export type SilentAnchor = { alongM: number; ts: number };

export type SilentPose = {
  /** hol tart most a nyomvonalon (m) */
  alongM: number;
  /** a következő megálló indexe (a menet megállósorában) */
  nextIdx: number;
  /** a mostani szakasz várható sebessége (m/s), álló buszra 0 */
  speedMs: number;
  /** várható pálya a térképnek: [nyomvonal-hossz (m), mp mostantól] */
  k: [number, number][];
};

/**
 * Idővonal: [idő (unix), hossz (m)] pontok, időben és hosszban is monoton.
 * `delayAt(i)` az i. megálló várható késése (mp).
 */
export function silentTimeline(stops: readonly StopAlong[], midnight: number, delayAt: (idx: number) => number, anchor: SilentAnchor | null): { pts: [number, number][]; idx: number[] } {
  const pts: [number, number][] = [];
  const idx: number[] = [];
  if (anchor) {
    pts.push([anchor.ts, anchor.alongM]);
    idx.push(-1);
  }
  const last = stops.length - 1;
  for (let i = 0; i <= last; i++) {
    const s = stops[i];
    if (anchor && s.alongM <= anchor.alongM + 5) continue;
    const d = delayAt(i);
    const arrT = midnight + s.arr + d;
    const depT = i === last ? arrT : midnight + s.dep + d;
    const prev = pts[pts.length - 1];
    const minT = prev ? prev[0] + Math.max(0, s.alongM - prev[1]) / MAX_SPEED_MS : arrT;
    const a = Math.max(arrT, minT);
    pts.push([a, s.alongM]);
    idx.push(i);
    if (depT > a) {
      pts.push([depT, s.alongM]);
      idx.push(i);
    }
  }
  return { pts, idx };
}

function alongAt(pts: [number, number][], t: number): { alongM: number; seg: number } {
  if (t <= pts[0][0]) return { alongM: pts[0][1], seg: 0 };
  for (let j = 1; j < pts.length; j++) {
    const [t1, x1] = pts[j];
    if (t <= t1) {
      const [t0, x0] = pts[j - 1];
      const f = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
      return { alongM: x0 + (x1 - x0) * f, seg: j };
    }
  }
  return { alongM: pts[pts.length - 1][1], seg: pts.length };
}

/**
 * A becsült helyzet `now`-kor, és a következő `horizonS` mp pályája. `null`, ha a
 * menet már véget ért (a végállomáson töltött rövid idő után), vagy nincs mit becsülni.
 */
export function silentPose(stops: readonly StopAlong[], midnight: number, delayAt: (idx: number) => number, anchor: SilentAnchor | null, now: number, horizonS = 240): SilentPose | null {
  if (stops.length < 2) return null;
  const { pts, idx } = silentTimeline(stops, midnight, delayAt, anchor);
  if (pts.length < 2) return null;
  const end = pts[pts.length - 1][0];
  if (now > end + ARRIVED_HOLD_S) return null;
  const here = alongAt(pts, now);
  let nextIdx = stops.length - 1;
  for (let j = here.seg; j < pts.length; j++)
    if (idx[j] >= 0 && pts[j][1] > here.alongM + 1) {
      nextIdx = idx[j];
      break;
    }
  let speedMs = 0;
  if (here.seg > 0 && here.seg < pts.length) {
    const [t0, x0] = pts[here.seg - 1];
    const [t1, x1] = pts[here.seg];
    speedMs = t1 > t0 ? (x1 - x0) / (t1 - t0) : 0;
  }
  const k: [number, number][] = [[Math.round(here.alongM), 0]];
  for (let j = Math.max(1, here.seg); j < pts.length && pts[j][0] - now <= horizonS; j++) {
    if (pts[j][0] <= now) continue;
    k.push([Math.round(pts[j][1]), Math.round((pts[j][0] - now) * 10) / 10]);
  }
  if (end - now > horizonS) {
    const far = alongAt(pts, now + horizonS);
    k.push([Math.round(far.alongM), horizonS]);
  }
  return { alongM: Math.round(here.alongM), nextIdx, speedMs: Math.round(speedMs * 10) / 10, k };
}
