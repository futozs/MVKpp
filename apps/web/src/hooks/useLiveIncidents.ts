import { useEffect, useState } from "react";
import { API_BASE } from "@/lib/apiBase";

const POLL_MS = 60_000;

/** Élő zavarok: az MVK mai hivatalos törlései és a most lerobbant járművek. */
export interface LiveBreakdown {
  tripId: string;
  /** blocked: egyszerre több jármű áll egy helyen */
  kind?: "breakdown" | "blocked";
  vehicles?: number;
  vehicleId: string;
  route: string;
  headsign: string;
  /** az utolsó elhagyott megálló */
  at: string;
  minutes: number;
  delayMin: number;
  ongoing: boolean;
}

export interface LiveIncidents {
  date: string;
  /** az MVK mai hivatalos törléseinek száma */
  cancelled: number;
  /** van jelük, és menet közben 10+ perce állnak */
  breakdowns: LiveBreakdown[];
}

/** Az élő zavarok részletei (percenként frissítve)  az Üzemzavarok panel tetejére. */
export function useLiveIncidentDetails(): LiveIncidents | null {
  const [data, setData] = useState<LiveIncidents | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`${API_BASE}/engine/incidents/live`)
        .then((r) => (r.ok ? (r.json() as Promise<LiveIncidents>) : null))
        .then((d) => alive && d && setData(d))
        .catch(() => {});
    void load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return data;
}

export function useLiveIncidents(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${API_BASE}/engine/incidents/live`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { breakdowns?: unknown[] } | null) => {
          // Csak a most lerobbant buszok: a napi törlések száma (30+) ehhez túl zajos.
          if (alive && d) setCount(d.breakdowns?.length ?? 0);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return count;
}
