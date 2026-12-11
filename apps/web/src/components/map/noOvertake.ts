/**
 * Egymás mögött haladó buszok: a becslés nem viheti át az egyiket a másikon.
 *
 * Ha két busz ugyanazon az úton megy egy irányba, és a valós GPS-jeleik szerint
 * is az egyik a másik mögött van, a hátsó becsült helye legfeljebb egy buszhossznyira
 * érheti utol az elsőt (a megállóban, lámpánál mögötte várakozik). Előzni csak akkor
 * enged, ha a valós jel szerint már megelőzte, vagy ha az útjuk hamarosan elválik
 * (pl. a 31-es az SZTK-nál jobbra fordul, más sávban, más lámpával megy). A jelölő
 * ettől sem tolat: ha már elöl jár, ott vár.
 * Függőség nélküli (a nyomvonal és a helyek jönnek kívülről), így tesztelhető.
 */
import type { ShapeLine } from "./onboard";

export type Mover<K> = {
  key: K;
  shape: ShapeLine;
  /** a becsült hely a saját nyomvonalán (m) */
  along: number;
  /** az előző rajzolás helye ugyanezen a nyomvonalon (ennél hátrébb nem mehet) */
  prevAlong: number | null;
  /** a legutóbbi valós jel helye a nyomvonalon (m) */
  fixAlong: number;
  /** a legutóbbi valós jel [lat, lon] */
  fix: [number, number];
  /** a becsült hely [lat, lon] */
  at: [number, number];
};

/** ennyire mögötte áll meg (egy busz hossza) (m) */
export const GAP_M = 14;
/** ennél messzebbi buszpárokat nem vizsgálunk (m) */
const NEAR_M = 350;
/** a nyomvonaltól ennyire lehet a másik busz, hogy ugyanazon az úton legyen (m) */
const ON_PATH_M = 14;
/** az útjuknak legalább ennyit közösen kell még menniük az elöl lévő után, hogy ne előzhessen (m) */
const SHARED_AHEAD_M = 120;

const M_LAT = 110_540;
const M_LON = 111_320;

function lowerIdx(cum: number[], along: number): number {
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < along) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A pont vetülete a nyomvonal `[lo, hi]` méteres szakaszára: hely és távolság (m). */
export function projectOn(shape: ShapeLine, p: [number, number], lo: number, hi: number): { along: number; d: number } | null {
  const { pts, cum } = shape;
  const i0 = Math.max(0, lowerIdx(cum, lo) - 1);
  const i1 = Math.min(pts.length - 1, lowerIdx(cum, hi) + 1);
  const kx = M_LON * Math.cos((p[0] * Math.PI) / 180);
  let best: { along: number; d: number } | null = null;
  for (let i = i0; i < i1; i++) {
    const ax = (pts[i][1] - p[1]) * kx;
    const ay = (pts[i][0] - p[0]) * M_LAT;
    const bx = (pts[i + 1][1] - p[1]) * kx;
    const by = (pts[i + 1][0] - p[0]) * M_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const f = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
    const x = ax + dx * f;
    const y = ay + dy * f;
    const d = Math.hypot(x, y);
    if (!best || d < best.d) best = { along: cum[i] + (cum[i + 1] - cum[i]) * f, d };
  }
  return best;
}

function pointAt(shape: ShapeLine, along: number): [number, number] {
  const { pts, cum } = shape;
  const last = cum.length - 1;
  if (along <= 0) return pts[0];
  if (along >= cum[last]) return pts[last];
  const i = Math.max(1, lowerIdx(cum, along));
  const f = (along - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
  return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
}

const roughM = (a: [number, number], b: [number, number]) => Math.hypot((a[0] - b[0]) * M_LAT, (a[1] - b[1]) * M_LON * Math.cos((a[0] * Math.PI) / 180));

/**
 * Melyik busz meddig mehet most (a saját nyomvonalán, m): csak azok, amelyeket
 * egy előttük haladó busz visszatart.
 */
export function holdBehind<K>(movers: readonly Mover<K>[]): Map<K, number> {
  const out = new Map<K, number>();
  for (const a of movers) {
    let limit = Infinity;
    for (const b of movers) {
      if (a === b || roughM(a.at, b.at) > NEAR_M) continue;
      // b ugyanazon az úton van-e most, a előtt
      const bNow = projectOn(a.shape, b.at, a.fixAlong - 20, a.along + NEAR_M);
      if (!bNow || bNow.d > ON_PATH_M || bNow.along <= a.fixAlong) continue;
      // a valós jelek szerint is b van elöl (különben a valóban megelőzte)
      const bFix = projectOn(a.shape, b.fix, a.fixAlong - NEAR_M, a.along + NEAR_M);
      if (!bFix || bFix.d > ON_PATH_M || bFix.along <= a.fixAlong) continue;
      // egy irányba mennek, és az útjuk még közösen folytatódik b után
      const bAhead = projectOn(a.shape, pointAt(b.shape, b.along + SHARED_AHEAD_M), bNow.along, bNow.along + SHARED_AHEAD_M * 2);
      if (!bAhead || bAhead.d > ON_PATH_M * 1.5 || bAhead.along < bNow.along + SHARED_AHEAD_M * 0.7) continue;
      limit = Math.min(limit, bNow.along - GAP_M);
    }
    if (limit >= a.along) continue;
    // nem tolat: ha már elöl jár, ott vár
    out.set(a.key, Math.max(limit, a.prevAlong ?? -Infinity));
  }
  return out;
}
