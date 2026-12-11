import { lazy, Suspense, useCallback, useState } from "react";
import { API_BASE } from "@/lib/apiBase";
import { statsV3, type NetworkHour } from "@/services/statsApi";
import { BarChart, ChartFrame, RankBars } from "@/components/charts/Charts";
import { QueryBoundary, PillPicker } from "@/components/stats/PanelState";
import { useStatsQuery } from "@/components/stats/useStatsQuery";
import type { CityHeatData } from "./heat/CityHeat";

// a térkép (MapLibre) csak ehhez a nézethez töltődik be
const CityHeat = lazy(() => import("./heat/CityHeat").then((m) => ({ default: m.CityHeat })));

// A ragozott alak külön: a „vasárnap, ünnep” + „-jain” nem magyar.
const DAYTYPES = [
  { id: "0", label: "Munkanap", on: "munkanapjain" },
  { id: "1", label: "Szombat", on: "szombatjain" },
  { id: "2", label: "Vasárnap, ünnep", on: "vasár- és ünnepnapjain" },
] as const;

const PERIODS = [
  { id: "14", label: "2 hét" },
  { id: "30", label: "30 nap" },
  { id: "60", label: "60 nap" },
] as const;

const WINDOWS = [
  { id: "am", label: "Reggeli csúcs", sub: "6–9", from: 6, to: 9 },
  { id: "mid", label: "Napközben", sub: "9–14", from: 9, to: 14 },
  { id: "pm", label: "Délutáni csúcs", sub: "14–18", from: 14, to: 18 },
  { id: "eve", label: "Este", sub: "18–23", from: 18, to: 23 },
] as const;

const fmtMin = (s: number | null | undefined) => (s == null ? "" : `${s >= 0 ? "+" : "−"}${(Math.abs(s) / 60).toFixed(1)} p`);

function avgDelay(hours: NetworkHour[], from: number, to: number): number | null {
  const sel = hours.filter((h) => h.hour >= from && h.hour < to && h.avg_delay_s != null);
  const n = sel.reduce((a, h) => a + h.n, 0);
  return n ? Math.round(sel.reduce((a, h) => a + (h.avg_delay_s ?? 0) * h.n, 0) / n) : null;
}

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`);
  if (!r.ok) throw new Error(r.status === 503 ? "A menetrend még töltődik, próbáld újra pár másodperc múlva." : `Hiba (${r.status})`);
  return (await r.json()) as T;
}

/**
 * Forgalom › Hőtérkép: hol és mikor veszít időt a busz. Fent a város megállóközei
 * óráról órára, alatta a hálózat késése a nap folyamán és a leglassabb szakaszok.
 * Lezárt napokból, naptípus szerint.
 */
export function TrafficPatterns() {
  const [daytype, setDaytype] = useState<(typeof DAYTYPES)[number]["id"]>("0");
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["id"]>("30");
  const [win, setWin] = useState<(typeof WINDOWS)[number]["id"]>("am");
  const w = WINDOWS.find((x) => x.id === win)!;
  const dayType = DAYTYPES.find((d) => d.id === daytype)!;

  const cityQ = useStatsQuery<CityHeatData>(
    useCallback(() => getJson(`/engine/heat/city?days=${period}&daytype=${daytype}`), [period, daytype]),
    [period, daytype],
  );
  const netQ = useStatsQuery(
    useCallback(() => statsV3.network(Number(daytype), Number(period), w.from, w.to), [daytype, period, w.from, w.to]),
    [daytype, period, w.from, w.to],
  );

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-4 px-3 py-3 sm:px-4 lg:py-4">
      <div className="flex flex-wrap gap-2">
        <PillPicker ariaLabel="Naptípus" value={daytype} onChange={(v) => setDaytype(v as typeof daytype)} items={DAYTYPES.map((d) => ({ id: d.id, label: d.label }))} />
        <PillPicker ariaLabel="Időszak" value={period} onChange={(v) => setPeriod(v as typeof period)} items={PERIODS.map((p) => ({ id: p.id, label: p.label }))} />
      </div>

      <ChartFrame title="Hol veszít időt a busz" hint="megállóközönként, a menetrendhez képest">
        <QueryBoundary query={cityQ} empty={(d) => d.segments.length === 0}>
          {(d) => (
            <Suspense fallback={<p className="py-10 text-center text-xs text-muted-foreground">Térkép betöltése…</p>}>
              <CityHeat data={d} />
            </Suspense>
          )}
        </QueryBoundary>
      </ChartFrame>

      <QueryBoundary query={netQ} empty={(d) => d.hourly.length === 0}>
        {(d) => {
          const am = avgDelay(d.hourly, 6, 9);
          const pm = avgDelay(d.hourly, 14, 18);
          return (
            <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
              <ChartFrame title="Átlagos késés a nap folyamán" hint={`${d.days} nap, ${dayType.on}`}>
                <p className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
                  <span>
                    reggeli csúcs <b className="font-semibold text-foreground">{fmtMin(am)}</b>
                  </span>
                  <span>
                    délutáni csúcs <b className="font-semibold text-foreground">{fmtMin(pm)}</b>
                  </span>
                </p>
                <BarChart
                  unit="p"
                  data={d.hourly
                    .filter((h) => h.hour >= 4 && h.hour <= 24)
                    .map((h) => ({
                      label: `${h.hour % 24}`,
                      value: h.avg_delay_s == null ? null : Math.round(h.avg_delay_s / 6) / 10,
                      tone: (h.avg_delay_s ?? 0) > 180 ? "late" : (h.avg_delay_s ?? 0) < -30 ? "early" : "ontime",
                      title: `${h.hour % 24}:00–${(h.hour % 24) + 1}:00 · átlag ${fmtMin(h.avg_delay_s)} · ${h.otp_pct ?? ""}% pontos · ${h.n} mérés`,
                    }))}
                  labelEvery={2}
                />
              </ChartFrame>

              <ChartFrame
                title="Leglassabb szakaszok"
                hint={`${w.label}, ${w.sub} óra`}
                action={<PillPicker ariaLabel="Napszak" value={win} onChange={(v) => setWin(v as typeof win)} items={WINDOWS.map((x) => ({ id: x.id, label: x.sub }))} />}
              >
                {d.slow.length ? (
                  <RankBars
                    rows={d.slow.slice(0, 10).map((s) => ({
                      label: `${s.from_name} → ${s.to_name}`,
                      sub: `terv ${Math.round(s.sched_s / 6) / 10} p · tény ${Math.round(s.p50_s / 6) / 10} p · ${s.n} áthaladás`,
                      value: Math.max(0, s.excess_s),
                      display: `+${Math.round(s.excess_s / 6) / 10} p`,
                    }))}
                  />
                ) : (
                  <p className="py-6 text-center text-sm text-muted-foreground">Ebben a napszakban még kevés a mérés.</p>
                )}
              </ChartFrame>
            </div>
          );
        }}
      </QueryBoundary>
    </div>
  );
}
