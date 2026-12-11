import { useMemo } from "react";
import { useLiveTraffic } from "@/components/map/liveTraffic";
import type { TripStop } from "./useTripLive";

/** Torlódó szakasz a menet hátralévő részén: `fromIdx` → `fromIdx + 1` megálló között. */
export interface TrafficAhead {
  fromIdx: number;
  excessS: number;
  level: number;
}

/**
 * Utazás közben: hol áll be a forgalom a busz előtt (a `fromIdx` megállótól a
 * `toIdx`-ig)  ugyanaz az élő réteg, ami a térképen a dugókat rajzolja.
 */
export function useTrafficAhead(stops: TripStop[] | null, fromIdx: number, toIdx: number, enabled: boolean): TrafficAhead[] {
  const segments = useLiveTraffic(enabled);

  return useMemo(() => {
    if (!enabled || !stops?.length || !segments.length) return [];
    const byLink = new Map(segments.map((s) => [`${s.fromId}|${s.toId}`, s]));
    const out: TrafficAhead[] = [];
    for (let i = Math.max(0, fromIdx); i < Math.min(toIdx, stops.length - 1); i++) {
      const s = byLink.get(`${stops[i].id}|${stops[i + 1].id}`);
      if (s) out.push({ fromIdx: i, excessS: s.excessS, level: s.level });
    }
    return out;
  }, [enabled, stops, segments, fromIdx, toIdx]);
}
