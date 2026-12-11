import { useCallback, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  statsV3,
  type ReliabilityMonth,
  type ReliabilityRoute,
} from "@/services/statsApi";
import {
  BarChart,
  ChartFrame,
  EmptyChart,
  LineChart,
} from "@/components/charts/Charts";
import { QueryBoundary } from "@/components/stats/PanelState";
import { useStatsQuery } from "@/components/stats/useStatsQuery";
import { Segmented } from "@/components/fleet/RankList";
import { cn } from "@/lib/utils";

/** a pontos-arány sávjai: ennél jobb zöld, ennél gyengébb piros, köztük semleges */
const GOOD_OTP = 85;
const POOR_OTP = 70;

type Sort = "worst" | "best" | "change" | "cancel";

const SORTS: { id: Sort; label: string }[] = [
  { id: "worst", label: "Gyenge" },
  { id: "best", label: "Jó" },
  { id: "change", label: "Romlott" },
  { id: "cancel", label: "Törölt" },
];

const MONTHS = [
  "január",
  "február",
  "március",
  "április",
  "május",
  "június",
  "július",
  "augusztus",
  "szeptember",
  "október",
  "november",
  "december",
];
const PCT = new Intl.NumberFormat("hu-HU", {
  maximumFractionDigits: 1,
  minimumFractionDigits: 1,
});
const INT = new Intl.NumberFormat("hu-HU");

const monthLabel = (m: string) =>
  `${m.slice(0, 4)}. ${MONTHS[Number(m.slice(5, 7)) - 1]}`;
const shiftMonth = (m: string, n: number) => {
  const d = new Date(
    Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1),
  );
  return d.toISOString().slice(0, 7);
};
const otpTone = (v: number | null) =>
  v == null
    ? "text-muted-foreground"
    : v >= GOOD_OTP
      ? "text-ontime"
      : v < POOR_OTP
        ? "text-late"
        : "text-foreground";
const barTone = (v: number | null) =>
  v == null
    ? "bg-muted"
    : v >= GOOD_OTP
      ? "bg-ontime"
      : v < POOR_OTP
        ? "bg-late"
        : "bg-muted-foreground/70";

/** késés röviden: perc alatt másodpercben, fölötte tizedperccel */
function delayText(s: number | null): string {
  if (s == null) return "–";
  const sign = s > 0 ? "+" : s < 0 ? "−" : "";
  const a = Math.abs(s);
  return a < 60
    ? `${sign}${a} mp`
    : `${sign}${PCT.format(a / 60).replace(/,0$/, "")} p`;
}

const hex = (v: string | null, fb: string) =>
  `#${/^[0-9a-fA-F]{6}$/.test(v ?? "") ? v : fb}`;

function Chip({
  r,
}: {
  r: Pick<ReliabilityRoute, "route" | "color" | "text">;
}) {
  return (
    <span
      className="inline-flex h-6 min-w-[34px] shrink-0 items-center justify-center rounded-md px-1.5 font-mono text-[12.5px] font-bold leading-none tabular-nums"
      style={{
        background: hex(r.color, "3A4A44"),
        color: hex(r.text, "FFFFFF"),
      }}
    >
      {r.route}
    </span>
  );
}

function Change({ v, className }: { v: number | null; className?: string }) {
  if (v == null || Math.abs(v) < 0.5)
    return <span className={cn("text-muted-foreground", className)}>±0</span>;
  const up = v > 0;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 tabular-nums",
        up ? "text-ontime" : "text-late",
        className,
      )}
      title="az előző hónaphoz képest, százalékpontban"
    >
      <Icon aria-hidden className="h-3 w-3" />
      {PCT.format(Math.abs(v))}
    </span>
  );
}

function sortRoutes(list: ReliabilityRoute[], sort: Sort): ReliabilityRoute[] {
  const byShort = (a: ReliabilityRoute, b: ReliabilityRoute) =>
    a.route.localeCompare(b.route, "hu", { numeric: true });
  const otp = (r: ReliabilityRoute) => r.otp ?? -1;
  const out = [...list];
  if (sort === "worst") out.sort((a, b) => otp(a) - otp(b) || byShort(a, b));
  if (sort === "best") out.sort((a, b) => otp(b) - otp(a) || byShort(a, b));
  if (sort === "change")
    out.sort(
      (a, b) => (a.otpChange ?? 0) - (b.otpChange ?? 0) || byShort(a, b),
    );
  if (sort === "cancel")
    out.sort(
      (a, b) =>
        b.cancelled - a.cancelled ||
        b.breakdowns - a.breakdowns ||
        byShort(a, b),
    );
  return out;
}

/** Havi vonal-megbízhatóság: a hálózat egy számban, alatta a vonalak rangsora. */
export function ReliabilityView() {
  const [month, setMonth] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("worst");
  const [open, setOpen] = useState<string | null>(null);
  const q = useStatsQuery(
    useCallback(() => statsV3.reliability(month ?? undefined), [month]),
    [month],
  );
  const shown = q.data?.month ?? month;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1100px] space-y-5 px-3 py-5 sm:px-5 sm:py-7">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">
              Megbízhatóság
            </h1>
            <p className="mt-1 text-[13px] text-muted-foreground">
              Az MVK vonalai havonta
            </p>
          </div>
          {shown && q.data ? (
            <MonthStepper
              month={shown}
              first={q.data.firstMonth}
              last={q.data.lastMonth}
              onChange={(m) => {
                setMonth(m);
                setOpen(null);
              }}
            />
          ) : null}
        </header>

        <QueryBoundary query={q}>
          {(d) =>
            d.routes.length === 0 ? (
              <EmptyChart>Erről a hónapról még nincs elég mérés.</EmptyChart>
            ) : (
              <>
                <NetworkSummary d={d} />
                <section aria-labelledby="rel-routes" className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 id="rel-routes" className="text-[15px] font-semibold">
                      Vonalak{" "}
                      <span className="font-normal text-muted-foreground">
                        · {d.routes.length}
                      </span>
                    </h2>
                    <Segmented<Sort>
                      label="Rendezés"
                      value={sort}
                      onChange={setSort}
                      options={SORTS}
                      className="w-full sm:w-auto sm:min-w-[360px]"
                    />
                  </div>
                  <RouteTable
                    month={d.month}
                    routes={sortRoutes(d.routes, sort)}
                    open={open}
                    onOpen={setOpen}
                  />
                </section>
              </>
            )
          }
        </QueryBoundary>
      </div>
    </div>
  );
}

function MonthStepper({
  month,
  first,
  last,
  onChange,
}: {
  month: string;
  first: string;
  last: string;
  onChange: (m: string) => void;
}) {
  const btn =
    "flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35";
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        className={btn}
        aria-label="Előző hónap"
        disabled={month <= first}
        onClick={() => onChange(shiftMonth(month, -1))}
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
      <p
        className="min-w-[9.5rem] text-center text-[14px] font-semibold tabular-nums"
        aria-live="polite"
      >
        {monthLabel(month)}
      </p>
      <button
        type="button"
        className={btn}
        aria-label="Következő hónap"
        disabled={month >= last}
        onClick={() => onChange(shiftMonth(month, 1))}
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}

function NetworkSummary({ d }: { d: ReliabilityMonth }) {
  const n = d.network;
  const facts: [string, string][] = [
    ["menet", INT.format(n.runs)],
    ["átlagos késés", delayText(n.avgDelayS)],
    ["törölt menet", INT.format(n.cancelled)],
    ["lerobbanás", INT.format(n.breakdowns)],
  ];
  return (
    <section
      className="grid gap-5 rounded-2xl border border-border bg-card p-4 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-8 sm:p-6"
      aria-label="A hálózat a hónapban"
    >
      <div>
        <p className="text-[12px] font-medium text-muted-foreground">
          Pontos érkezés a megállókba
        </p>
        <p className="mt-1 flex items-baseline gap-3">
          <span
            className={cn(
              "text-[44px] font-bold leading-none tracking-tight tabular-nums sm:text-[56px]",
              otpTone(n.otp),
            )}
          >
            {n.otp == null ? "–" : `${PCT.format(n.otp)}%`}
          </span>
          {d.previous ? (
            <Change v={n.otpChange} className="text-[13px] font-semibold" />
          ) : null}
        </p>
        <p className="mt-2 text-[12px] text-muted-foreground">
          {d.partial
            ? `${Number(d.from.slice(8))}–${Number(d.to.slice(8))}. nap, a hónap még tart`
            : `${n.days} nap`}
          {d.previous ? " · a változás az előző hónaphoz képest" : ""}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-4 sm:border-l sm:border-t-0 sm:pl-8 sm:pt-0">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11.5px] text-muted-foreground">{k}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const COLS =
  "grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[3rem_minmax(0,1fr)_4.5rem_5rem_5rem_4rem_1.5rem]";

function RouteTable({
  month,
  routes,
  open,
  onOpen,
}: {
  month: string;
  routes: ReliabilityRoute[];
  open: string | null;
  onOpen: (r: string | null) => void;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      <div
        className={cn(
          "hidden gap-3 border-b border-border px-4 py-2 text-[11px] font-medium text-muted-foreground sm:grid",
          COLS,
        )}
      >
        <span>Vonal</span>
        <span>Pontos érkezés</span>
        <span className="text-right">Változás</span>
        <span className="text-right">Késés, p85</span>
        <span className="text-right" title="pontos indulás a végállomásról">
          Indulás
        </span>
        <span className="text-right">Törölt</span>
        <span />
      </div>
      <ul className="divide-y divide-border">
        {routes.map((r) => (
          <RouteRow
            key={r.route}
            month={month}
            r={r}
            open={open === r.route}
            onToggle={() => onOpen(open === r.route ? null : r.route)}
          />
        ))}
      </ul>
    </div>
  );
}

function RouteRow({
  month,
  r,
  open,
  onToggle,
}: {
  month: string;
  r: ReliabilityRoute;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          "grid w-full items-center gap-x-3 gap-y-1.5 px-4 py-3 text-left transition-colors duration-fast hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none",
          COLS,
          open && "bg-accent/30",
        )}
      >
        <span className="col-start-1 row-start-1 flex items-center gap-2 sm:block">
          <Chip r={r} />
          <span
            className={cn(
              "text-[15px] font-bold tabular-nums sm:hidden",
              otpTone(r.otp),
            )}
          >
            {r.otp == null ? "–" : `${PCT.format(r.otp)}%`}
          </span>
          <Change v={r.otpChange} className="text-[12px] sm:hidden" />
        </span>
        <span className="col-span-2 row-start-2 flex items-center gap-3 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          <span
            className="relative h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
            aria-hidden
          >
            <span
              className={cn(
                "absolute inset-y-0 left-0 rounded-full",
                barTone(r.otp),
              )}
              style={{ width: `${r.otp ?? 0}%` }}
            />
          </span>
          <span
            className={cn(
              "hidden w-14 text-right text-[14px] font-semibold tabular-nums sm:inline",
              otpTone(r.otp),
            )}
          >
            {r.otp == null ? "–" : `${PCT.format(r.otp)}%`}
          </span>
        </span>
        <Change
          v={r.otpChange}
          className="hidden justify-end text-[12.5px] sm:flex"
        />
        <span className="hidden text-right text-[12.5px] tabular-nums text-muted-foreground sm:block">
          {delayText(r.p85DelayS)}
        </span>
        <span
          className={cn(
            "hidden text-right text-[12.5px] tabular-nums sm:block",
            otpTone(r.startOtp),
          )}
        >
          {r.startOtp == null ? "–" : `${Math.round(r.startOtp)}%`}
        </span>
        <span
          className={cn(
            "hidden text-right text-[12.5px] tabular-nums sm:block",
            r.cancelled ? "text-late" : "text-muted-foreground",
          )}
        >
          {r.cancelled || "–"}
        </span>
        <span className="col-start-2 row-start-1 flex items-center justify-end gap-3 sm:col-start-7">
          <span className="text-[11.5px] tabular-nums text-muted-foreground sm:hidden">
            {r.cancelled ? (
              <span className="text-late">{r.cancelled} törölt</span>
            ) : (
              `p85 ${delayText(r.p85DelayS)}`
            )}
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              "h-4 w-4 text-muted-foreground transition-transform duration-fast",
              open && "rotate-180",
            )}
          />
        </span>
      </button>
      {open ? <RouteDetail month={month} r={r} /> : null}
    </li>
  );
}

function RouteDetail({ month, r }: { month: string; r: ReliabilityRoute }) {
  const q = useStatsQuery(
    useCallback(
      () => statsV3.reliabilityRoute(month, r.route),
      [month, r.route],
    ),
    [month, r.route],
  );
  const facts = useMemo(
    () =>
      [
        `${INT.format(r.runs)} menet`,
        `medián késés ${delayText(r.p50DelayS)}`,
        `${r.latePct ?? 0}% késett 5 percnél többet`,
        // a pontatlanság másik fele: aki egy percnél korábban ér a megállóba, az is lekésethet utast
        r.otp != null ? `${Math.max(0, Math.round(100 - r.otp - (r.latePct ?? 0)))}% járt egy percnél korábban` : null,
        r.breakdowns ? `${r.breakdowns} lerobbanás` : null,
      ].filter(Boolean),
    [r],
  );
  return (
    <div className="space-y-3 border-t border-border bg-background/40 px-3 py-4 sm:px-4">
      <p className="text-[12px] text-muted-foreground">{facts.join(" · ")}</p>
      <QueryBoundary query={q}>
        {(d) => (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.4fr_1fr] [&>*]:min-w-0">
            <ChartFrame title="Naponta" hint="pontos érkezés">
              <LineChart
                data={d.daily.map((x) => ({
                  label: `${Number(x.date.slice(5, 7))}. ${Number(x.date.slice(8))}.`,
                  value: x.otp,
                }))}
                unit="%"
                height={150}
              />
            </ChartFrame>
            <ChartFrame
              title="Hol késik a legtöbbet"
              hint="medián késés a megállóban"
            >
              {d.worstStops.length ? (
                <ol className="space-y-2">
                  {d.worstStops.map((s) => (
                    <li
                      key={s.stopId}
                      className="flex items-baseline justify-between gap-3 text-[12.5px]"
                    >
                      <span className="min-w-0 truncate">{s.name}</span>
                      <span className="shrink-0 font-semibold tabular-nums text-late">
                        {delayText(s.p50DelayS)}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyChart />
              )}
            </ChartFrame>
            <ChartFrame
              title="A nap folyamán"
              hint="pontos érkezés óránként"
              className="lg:col-span-2"
            >
              <BarChart
                data={d.hourly.map((h) => ({
                  label: String(h.hour),
                  value: h.otp,
                  tone:
                    h.otp == null
                      ? undefined
                      : h.otp >= GOOD_OTP
                        ? "ontime"
                        : h.otp < POOR_OTP
                          ? "late"
                          : "fill-muted-foreground",
                  title: `${h.hour}–${h.hour + 1} óra: ${h.otp == null ? "–" : `${PCT.format(h.otp)}%`} pontos`,
                }))}
                unit="%"
                maxValue={100}
                height={140}
              />
            </ChartFrame>
          </div>
        )}
      </QueryBoundary>
    </div>
  );
}
