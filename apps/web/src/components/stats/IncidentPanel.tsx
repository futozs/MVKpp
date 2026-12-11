import { useCallback, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { serviceToday, shiftDate, statsV3, type CancellationsV3 } from "@/services/statsApi";
import { BarChart, ChartFrame, HourHeat, RankBars, StatTile } from "@/components/charts/Charts";
import { RouteTile } from "@/components/transit/RouteTile";
import { QueryBoundary, PillPicker } from "./PanelState";
import { useStatsQuery } from "./useStatsQuery";
import { useLiveIncidentDetails } from "@/hooks/useLiveIncidents";

const RANGES = [
  { id: "7", label: "7 nap" },
  { id: "30", label: "30 nap" },
  { id: "90", label: "90 nap" },
  { id: "all", label: "Mind" },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

/** egyszerre ennyi sor a listában, gombbal bővíthető */
const PAGE = 30;

const TZ = "Europe/Budapest";
const HM = new Intl.DateTimeFormat("hu-HU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("hu-HU", { timeZone: TZ, month: "short", day: "numeric", weekday: "short" });
const HOUR = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" });
const nf = new Intl.NumberFormat("hu-HU", { maximumFractionDigits: 2 });

/** Az MVK hivatalos törlései: hány menet maradt ki, mikor, melyik vonalon. */
export function IncidentPanel({ onOpenDisruptions }: { onOpenDisruptions?: () => void }) {
  const [range, setRange] = useState<RangeId>("30");
  const to = serviceToday();
  const from = range === "all" ? "all" : shiftDate(to, -(Number(range) - 1));
  const q = useStatsQuery(
    useCallback(() => statsV3.cancellations(from, to), [from, to]),
    [from, to],
  );
  const live = useLiveIncidentDetails();

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold tracking-tight sm:text-xl">Törölt menetek</h2>
        <div className="flex flex-wrap items-center gap-2">
          {live ? (
            <span className="rounded-md bg-muted px-2 py-1 text-[11.5px] text-muted-foreground">
              Ma eddig <span className="font-semibold text-foreground">{live.cancelled}</span>
            </span>
          ) : null}
          {onOpenDisruptions ? (
            <button
              type="button"
              onClick={onOpenDisruptions}
              className="inline-flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-[11.5px] font-semibold text-primary transition-colors hover:bg-primary/15 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
            >
              Mai zavarok
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
          <PillPicker ariaLabel="Időszak" value={range} onChange={setRange} items={RANGES.map((r) => ({ id: r.id, label: r.label }))} />
        </div>
      </header>
      <QueryBoundary query={q} empty={(d) => d.list.length === 0}>
        {(d) => <CancellationBody data={d} />}
      </QueryBoundary>
    </div>
  );
}

function CancellationBody({ data }: { data: CancellationsV3 }) {
  const [shown, setShown] = useState(PAGE);
  // vonal nélküli sor (a menetrendben már nem található menet) a listában semmit nem mond
  const rows = useMemo(() => data.list.filter((c) => c.r), [data]);
  const s = useMemo(() => {
    const colors = new Map(data.routes.map((r) => [r.r, r]));
    const byRoute = new Map<string, number>();
    const byHour = new Array<number>(24).fill(0);
    for (const c of data.list) {
      if (c.r) byRoute.set(c.r, (byRoute.get(c.r) ?? 0) + 1);
      byHour[Number(HOUR.format(new Date(c.ts * 1000)))]++;
    }
    const total = data.list.length;
    const withTrips = data.days.filter((x) => x.trips);
    const trips = withTrips.reduce((a, x) => a + (x.trips ?? 0), 0);
    const cancelledThere = withTrips.reduce((a, x) => a + x.n, 0);
    const worstDay = data.days.reduce<(typeof data.days)[number] | null>((a, x) => (!a || x.n > a.n ? x : a), null);
    const many = data.days.length > 45;
    return {
      colors,
      total,
      perDay: total / Math.max(1, data.days.length),
      rate: trips ? (cancelledThere / trips) * 100 : null,
      worstDay,
      routes: [...byRoute.entries()].sort((a, b) => b[1] - a[1]),
      hours: byHour.map((n, hour) => ({ hour, value: n || null, title: `${String(hour).padStart(2, "0")} óra: ${n} törlés` })),
      bars: data.days.map((x) => ({ label: many ? x.d.slice(5) : x.d.slice(8), value: x.n, title: `${x.d}: ${x.n} törlés` })),
      many,
    };
  }, [data]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <StatTile label="Törölt menet" value={s.total.toLocaleString("hu-HU")} tone="late" sub={data.first && data.from <= data.first ? `${data.first} óta` : `${data.from} óta`} />
        <StatTile label="Naponta átlag" value={nf.format(s.perDay)} />
        <StatTile label="A menetek" value={s.rate != null ? `${nf.format(s.rate)}%` : "–"} sub="maradt ki" />
        <StatTile label="Legrosszabb nap" value={s.worstDay?.n ?? 0} sub={s.worstDay?.n ? s.worstDay.d : undefined} />
      </div>

      <ChartFrame title="Naponta">
        <BarChart data={s.bars} labelEvery={Math.ceil(s.bars.length / (s.many ? 12 : 10))} />
      </ChartFrame>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartFrame title="Vonalanként">
          <RankBars
            rows={s.routes.slice(0, 15).map(([r, n]) => {
              const c = s.colors.get(r);
              return { label: <RouteTile short={r} color={c?.color ?? "888888"} text={c?.text ?? "FFFFFF"} />, value: n, display: String(n) };
            })}
          />
        </ChartFrame>
        <ChartFrame title="Napszak szerint">
          <HourHeat cells={s.hours} legend="törlés / óra" />
        </ChartFrame>
      </div>

      <ChartFrame title="Menetek" hint={`${s.total.toLocaleString("hu-HU")} törlés, legújabb elöl`}>
        <ul className="divide-y divide-border/60">
          {rows.slice(0, shown).map((c, i) => {
            const col = c.r ? s.colors.get(c.r) : undefined;
            return (
              <li key={`${c.d}|${c.r}|${c.ts}|${i}`} className="flex items-center gap-3 py-2">
                {c.r ? <RouteTile short={c.r} color={col?.color ?? "888888"} text={col?.text ?? "FFFFFF"} /> : <span className="h-7 w-9" />}
                <span className="font-mono text-sm font-semibold tabular-nums">{HM.format(new Date(c.ts * 1000))}</span>
                <span className="min-w-0 flex-1 truncate text-[13px]">{c.h ?? ""}</span>
                <span className="shrink-0 text-[11.5px] text-muted-foreground">{DAY.format(new Date(c.ts * 1000))}</span>
              </li>
            );
          })}
        </ul>
        {shown < rows.length ? (
          <button
            type="button"
            onClick={() => setShown((n) => n + PAGE * 4)}
            className="mt-3 w-full rounded-lg border border-border py-2 text-xs font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
          >
            Még {Math.min(PAGE * 4, rows.length - shown)} ({rows.length - shown} van hátra)
          </button>
        ) : null}
      </ChartFrame>
    </div>
  );
}
