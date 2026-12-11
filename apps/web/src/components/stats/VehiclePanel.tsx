import { useCallback, useEffect, useMemo, useState } from "react";
import { fleetTypeOf, fleetTypeText, type FleetBody } from "@mvk/core/transit/fleetTypes";
import { ChevronDown, ChevronLeft, ChevronRight, Crosshair, Gauge } from "lucide-react";
import {
  fmtClock,
  fmtDelay,
  fmtDuration,
  fmtKm,
  fmtSchedTime,
  statsApi,
  type TrackPoint,
  type VehicleDetail,
  type VehicleListItem,
  type VehicleRun,
} from "@/services/statsApi";
import {
  ChartFrame,
  Donut,
  EmptyChart,
  StatTile,
  useMeasure,
} from "@/components/charts/Charts";
import { Button } from "@/components/ui/button";
import { QueryBoundary, SearchablePicker } from "./PanelState";
import { useStatsQuery } from "./useStatsQuery";
import { useFavoriteVehicles } from "@/hooks/useFavoriteVehicles";
import { cn } from "@/lib/utils";
import { displayVehicleId, isRegionalId, modesParam, plateText, useEnabledModes } from "@/lib/modes";
import type { Route } from "@/types";

/** a menet vonala a statisztikában: a regionálisé a vonal azonosítója, a feliratra a rövid neve kell */
type RouteLabel = (routeShort: string) => string;

const KIND_SUB: Record<string, string | undefined> = { TRAM: "villamos", COACH: "Volán", RAIL: "vonat" };

const FAST_DMS = 100;

const BODY_ORDER: Record<FleetBody, number> = { tram: 0, articulated: 1, solo: 2, midi: 3 };

type PickerGroup = { id: string; label: string; sub?: string; open?: boolean };

/**
 * A választó csoportjai: kedvencek, az MVK típusai (villamos, csuklós, szóló,
 * midi, azon belül az újabb elöl), a típus nélküli MVK-kocsik, majd a Volán és a vonatok.
 */
function vehicleGroups(vehicles: VehicleListItem[], isFavorite: (id: string) => boolean) {
  const types = new Map<string, { group: PickerGroup; body: FleetBody | null; years: Set<string> }>();
  const items: { id: string; label: string; sub?: string; search: string; group: string }[] = [];
  const extra = new Set<string>();

  const sorted = [...vehicles].sort((a, b) => {
    const na = Number(a.vehicle_id);
    const nb = Number(b.vehicle_id);
    return Number.isNaN(na) || Number.isNaN(nb) ? a.vehicle_id.localeCompare(b.vehicle_id) : na - nb;
  });
  for (const v of sorted) {
    const base = {
      id: v.vehicle_id,
      label: displayVehicleId(v.vehicle_id),
      sub: v.plate ? plateText(v.plate) : KIND_SUB[v.kind],
      search: `${v.vehicle_id} ${v.plate ?? ""}`,
    };
    if (isFavorite(v.vehicle_id)) {
      items.push({ ...base, group: "fav" });
      extra.add("fav");
    }
    const regional = isRegionalId(v.vehicle_id);
    const t = regional ? null : fleetTypeOf(v.vehicle_id);
    let group: string;
    if (regional) group = v.kind === "RAIL" ? "rail" : "coach";
    else if (t?.model) {
      group = `type:${t.model}`;
      const entry = types.get(group) ?? { group: { id: group, label: t.model, sub: fleetTypeText(t) }, body: t.body, years: new Set() };
      if (t.year) entry.years.add(t.year);
      types.set(group, entry);
    } else group = "other";
    if (!group.startsWith("type:")) extra.add(group);
    // a típust a csoport fejléce mutatja, a pillen elég a rendszám
    items.push({ ...base, sub: t ? (v.plate ? plateText(v.plate) : undefined) : base.sub, group });
  }

  const typeGroups = [...types.values()]
    .sort((a, b) => (a.body ? BODY_ORDER[a.body] : 9) - (b.body ? BODY_ORDER[b.body] : 9) || Math.max(...[...b.years].map(parseInt)) - Math.max(...[...a.years].map(parseInt)))
    .map(({ group, years }) => ({ ...group, sub: [...years].sort().join(", ") + (group.sub ? ` · ${group.sub}` : "") }));

  const groups: PickerGroup[] = [
    ...(extra.has("fav") ? [{ id: "fav", label: "Kedvencek", open: true }] : []),
    ...typeGroups,
    ...(extra.has("other") ? [{ id: "other", label: "Egyéb MVK-járművek", sub: "a pályaszámhoz nincs típusadat" }] : []),
    ...(extra.has("coach") ? [{ id: "coach", label: "Volán-buszok" }] : []),
    ...(extra.has("rail") ? [{ id: "rail", label: "Vonatok" }] : []),
  ];
  return { items, groups };
}

function TrackTrace({ track }: { track: TrackPoint[] }) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  if (track.length < 2)
    return <EmptyChart>Ehhez a naphoz nincs elég GPS-pont.</EmptyChart>;

  const height = 260;
  const w = Math.max(width, 240);
  const pad = 12;

  const lats = track.map((p) => p[1]);
  const lons = track.map((p) => p[2]);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);

  const kx = Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180));
  const spanX = Math.max((maxLon - minLon) * kx, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);
  const scale = Math.min((w - pad * 2) / spanX, (height - pad * 2) / spanY);
  const offX = (w - spanX * scale) / 2;
  const offY = (height - spanY * scale) / 2;

  const px = (lon: number) => offX + (lon - minLon) * kx * scale;
  const py = (lat: number) => height - offY - (lat - minLat) * scale;

  return (
    <div ref={ref} className="w-full">
      <svg
        width={w}
        height={height}
        role="img"
        aria-label="A jármű napi nyomvonala"
      >
        {track.slice(1).map((p, i) => {
          const prev = track[i];
          const speed = p[3] ?? 0;
          const gapMin = (p[0] - prev[0]) / 60;
          const isGap = gapMin > 5;
          return (
            <line
              key={i}
              x1={px(prev[2])}
              y1={py(prev[1])}
              x2={px(p[2])}
              y2={py(p[1])}
              strokeWidth={isGap ? 1 : 2}
              strokeLinecap="round"
              strokeDasharray={isGap ? "3 4" : undefined}
              className={cn(
                isGap
                  ? "stroke-muted-foreground/40"
                  : speed >= FAST_DMS
                    ? "stroke-primary"
                    : speed > 10
                      ? "stroke-primary/60"
                      : "stroke-late/70",
              )}
            />
          );
        })}
        <circle
          cx={px(track[0][2])}
          cy={py(track[0][1])}
          r={4}
          className="fill-ontime stroke-card"
          strokeWidth={2}
        >
          <title>{`Nap első pontja  ${fmtClock(track[0][0])}`}</title>
        </circle>
        <circle
          cx={px(track[track.length - 1][2])}
          cy={py(track[track.length - 1][1])}
          r={4}
          className="fill-late stroke-card"
          strokeWidth={2}
        >
          <title>{`Nap utolsó pontja  ${fmtClock(track[track.length - 1][0])}`}</title>
        </circle>
      </svg>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-primary" />
          gyors
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-late/70" />
          lassú vagy áll
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 border-t border-dashed border-muted-foreground/60" />
          adathiány
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-ontime" />
          nap eleje
        </span>
      </div>
    </div>
  );
}

function RunTimeline({ runs, label }: { runs: VehicleRun[]; label: RouteLabel }) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  if (!runs.length)
    return <EmptyChart>Ezen a napon nem futott menet.</EmptyChart>;

  const w = Math.max(width, 240);
  const minS = Math.min(...runs.map((r) => r.sched_start_s));
  const maxS = Math.max(...runs.map((r) => r.sched_end_s));
  const span = Math.max(maxS - minS, 1);
  const rowH = 26;
  const height = runs.length * rowH + 18;
  const labelW = 44;

  return (
    <div ref={ref} className="w-full overflow-hidden">
      <svg
        width={w}
        height={height}
        role="img"
        aria-label="A nap menetei idővonalon"
      >
        {runs.map((r, i) => {
          const x =
            labelW + ((r.sched_start_s - minS) / span) * (w - labelW - 8);
          const bw = Math.max(
            3,
            ((r.sched_end_s - r.sched_start_s) / span) * (w - labelW - 8),
          );
          const y = i * rowH + 4;
          return (
            <g key={r.run_id}>
              <text
                x={0}
                y={y + 13}
                className="fill-muted-foreground text-[10px] tabular-nums"
              >
                {fmtSchedTime(r.sched_start_s)}
              </text>
              <rect
                x={x}
                y={y}
                width={bw}
                height={16}
                rx={4}
                fill={r.color ? `#${r.color}` : "hsl(var(--primary))"}
                opacity={r.status === "ghost" ? 0.25 : 0.85}
              >
                <title>
                  {`${label(r.route_short)} · ${r.headsign ?? ""}\n` +
                    `terv ${fmtSchedTime(r.sched_start_s)}–${fmtSchedTime(r.sched_end_s)}\n` +
                    `megálló ${r.stops_seen}/${r.stops_total} (${r.quality}%)\n` +
                    `indulási késés: ${fmtDelay(r.start_delay_s)}`}
                </title>
              </rect>
              <text
                x={x + 6}
                y={y + 12}
                className="pointer-events-none fill-background text-[10px] font-bold"
              >
                {bw > 26 ? label(r.route_short) : ""}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function VehiclePanel({
  onFocusVehicle,
  routes = [],
}: {
  onFocusVehicle?: (id: string) => void;
  routes?: Route[];
}) {
  const modesKey = modesParam(useEnabledModes());
  const routeLabel = useMemo<RouteLabel>(() => {
    const byKey = new Map(routes.filter((r) => r.key && r.key !== r.short).map((r) => [r.key!, r.short]));
    return (rs) => byKey.get(rs) ?? rs;
  }, [routes]);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  // A választott nap járművenként: új járműnél a legutóbbi olyan nap, amikor
  // ténylegesen közlekedett (a szerver dönti el)  sosem egy üres nap.
  const [dateSel, setDateSel] = useState<{ vehicle: string | null; date: string | null }>({ vehicle: null, date: null });
  const date = dateSel.vehicle === vehicleId ? dateSel.date : null;
  const setDate = (d: string) => setDateSel({ vehicle: vehicleId, date: d });
  const { isFavoriteVehicle, toggleFavoriteVehicle } = useFavoriteVehicles();

  const listQ = useStatsQuery(
    useCallback(() => statsApi.vehicles(modesKey), [modesKey]),
    [modesKey],
  );

  useEffect(() => {
    if (!vehicleId && listQ.data?.vehicles.length) {
      setVehicleId(listQ.data.vehicles[0].vehicle_id);
    }
  }, [listQ.data, vehicleId]);

  const detailQ = useStatsQuery<VehicleDetail>(
    useCallback(() => statsApi.vehicle(vehicleId!, date ?? ""), [vehicleId, date]),
    [vehicleId, date],
    Boolean(vehicleId),
  );
  const shownDate = detailQ.data?.vehicleId === vehicleId ? detailQ.data.date : null;
  /** A jármű adatos napjai, újabb elöl  a léptető csak ezek között mozog. */
  const days = detailQ.data?.vehicleId === vehicleId ? (detailQ.data.days ?? []) : [];
  const fleetType = fleetTypeOf(vehicleId);
  const prevDay = shownDate ? days.find((d) => d < shownDate) : undefined;
  const nextDay = shownDate ? [...days].reverse().find((d) => d > shownDate) : undefined;
  const trackQ = useStatsQuery(
    useCallback(
      () => statsApi.vehicleTrack(vehicleId!, shownDate!, 2),
      [vehicleId, shownDate],
    ),
    [vehicleId, shownDate],
    Boolean(vehicleId && shownDate),
  );
  const routesQ = useStatsQuery(
    useCallback(() => statsApi.vehicleRoutes(vehicleId!), [vehicleId]),
    [vehicleId],
    Boolean(vehicleId),
  );
  // a válasz havonta és vonalanként sorol: a kör a legutóbbi hónapé (különben egy vonal többször szerepelne)
  const allRoutes = routesQ.data?.routes;
  const latestRoutes = useMemo(() => (allRoutes?.length ? allRoutes.filter((r) => r.period_ym === allRoutes[0].period_ym) : []), [allRoutes]);


  return (
    <div className="space-y-4">
      <QueryBoundary query={listQ} empty={(d) => d.vehicles.length === 0}>
        {(d) => (
          <div className="space-y-2">
            <h2 className="text-lg font-bold tracking-tight sm:text-xl">
              Járművek
            </h2>
            <SearchablePicker
              ariaLabel="Jármű keresése"
              placeholder={modesKey.includes("coach") || modesKey.includes("rail") ? "Rendszám vagy pályaszám, pl. 1641, LWA387" : "Rendszám, pl. 1641"}
              value={vehicleId}
              onChange={setVehicleId}
              {...vehicleGroups(d.vehicles, isFavoriteVehicle)}
              isFavorite={isFavoriteVehicle}
              onToggleFavorite={toggleFavoriteVehicle}
            />
          </div>
        )}
      </QueryBoundary>

      {vehicleId ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon"
                onClick={() => prevDay && setDate(prevDay)}
                disabled={!prevDay}
                aria-label="Előző nap, amikor közlekedett"
                title={prevDay ? `Előző nap, amikor közlekedett: ${prevDay}` : "Korábbról nincs adat"}
              >
                <ChevronLeft />
              </Button>
              <label className="relative">
                <span className="sr-only">Nap választása</span>
                <select
                  className="min-w-40 appearance-none rounded-md border border-border bg-background px-3 py-2 text-center text-sm font-semibold tabular-nums focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
                  value={shownDate ?? ""}
                  onChange={(e) => setDate(e.target.value)}
                  disabled={!days.length}
                >
                  {!days.length ? <option value="">{shownDate ?? ""}</option> : null}
                  {days.map((d) => (
                    <option key={d} value={d}>
                      {d} · {new Date(`${d}T12:00:00Z`).toLocaleDateString("hu-HU", { weekday: "short" })}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                variant="outline"
                size="icon"
                onClick={() => nextDay && setDate(nextDay)}
                disabled={!nextDay}
                aria-label="Következő nap, amikor közlekedett"
                title={nextDay ? `Következő nap, amikor közlekedett: ${nextDay}` : "Ez a legutóbbi nap"}
              >
                <ChevronRight />
              </Button>
              <span className="ml-1 text-[11px] text-muted-foreground">{days.length ? `${days.length} nap adat` : ""}</span>
            </div>
            {onFocusVehicle ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onFocusVehicle(vehicleId)}
              >
                <Crosshair />
                Élőben a térképen
              </Button>
            ) : null}
          </div>

          <QueryBoundary query={detailQ}>
            {(d) => {
              const s = d.summary;
              const stopped = s ? (s.moving_s != null ? Math.max(0, s.service_s - s.moving_s) : Math.min(s.service_s, s.dwell_s)) : 0;
              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
                    <StatTile
                      label="Menet"
                      value={s?.runs ?? d.runs.length}
                      sub={`${s?.routes_n ?? ""} vonalon`}
                    />
                    <StatTile label="Megtett út" value={fmtKm(s?.dist_m)} />
                    <StatTile
                      label="Üzemidő"
                      value={fmtDuration(s?.service_s)}
                      sub={`ebből állva ${fmtDuration(stopped)}`}
                    />
                    <StatTile
                      label="Átlagos késés"
                      value={fmtDelay(s?.avg_delay_s)}
                      sub={
                        s?.p85_delay_s != null
                          ? `p85: ${fmtDelay(s.p85_delay_s)}`
                          : undefined
                      }
                      tone={
                        s?.avg_delay_s != null && s.avg_delay_s > 60
                          ? "late"
                          : "ontime"
                      }
                    />
                  </div>

                  {s ? (
                    <p className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground tabular-nums">
                      {detailQ.data?.plate ? (
                        <span>
                          rendszám <span className="font-mono font-semibold text-foreground">{plateText(detailQ.data.plate)}</span>
                        </span>
                      ) : null}
                      {fleetType ? (
                        <span>
                          {fleetType.model ? (
                            <>
                              <span className="font-semibold text-foreground">{fleetType.model}</span> · {fleetType.year} ·{" "}
                            </>
                          ) : null}
                          {fleetTypeText(fleetType)}
                        </span>
                      ) : null}
                      <span>
                        <span className="font-semibold text-foreground">{fmtClock(s.first_ts)}–{fmtClock(s.last_ts)}</span> között jelzett
                      </span>
                      {s.max_speed_dms != null ? (
                        <span>
                          csúcs <span className="font-semibold text-foreground">{Math.round((s.max_speed_dms / 10) * 3.6)} km/h</span>
                        </span>
                      ) : null}
                      {s.gaps_n > 0 ? (
                        <span className="text-late">
                          <span className="font-semibold">{s.gaps_n}</span> hiányos menet
                        </span>
                      ) : null}
                    </p>
                  ) : null}

                  <ChartFrame
                    title="A nap menetei"
                  >
                    <RunTimeline runs={d.runs} label={routeLabel} />
                  </ChartFrame>

                  {d.runs.length ? (
                    <details className="group rounded-xl border border-border bg-card">
                      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-4 text-sm font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
                        Menetek táblázatban
                        <span className="flex items-center gap-2 text-xs font-normal text-muted-foreground">
                          {d.runs.length} menet
                          <ChevronDown aria-hidden className="h-4 w-4 transition-transform duration-fast group-open:rotate-180" />
                        </span>
                      </summary>
                      <div className="overflow-x-auto px-2 pb-3 sm:px-4">
                        <table className="w-full min-w-136 text-xs">
                          <thead>
                            <tr className="border-b border-border text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                              <th className="px-2 py-2 font-semibold">Vonal</th>
                              <th className="px-2 py-2 font-semibold">Terv</th>
                              <th className="px-2 py-2 font-semibold">Tény</th>
                              <th className="px-2 py-2 text-right font-semibold">
                                Késés
                              </th>
                              <th className="px-2 py-2 text-right font-semibold">
                                Megálló
                              </th>
                              <th className="px-2 py-2 text-right font-semibold">
                                Állapot
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border">
                            {d.runs.map((r) => (
                              <tr key={r.run_id}>
                                <td className="px-2 py-2">
                                  <span
                                    className="inline-flex min-w-8 justify-center rounded px-1.5 py-0.5 text-[11px] font-bold"
                                    style={{
                                      background: r.color
                                        ? `#${r.color}`
                                        : "hsl(var(--primary))",
                                      color: "hsl(var(--background))",
                                    }}
                                  >
                                    {routeLabel(r.route_short)}
                                  </span>
                                </td>
                                <td className="px-2 py-2 tabular-nums text-muted-foreground">
                                  {fmtSchedTime(r.sched_start_s)}
                                </td>
                                <td className="px-2 py-2 tabular-nums">
                                  {fmtClock(r.actual_start)}
                                </td>
                                <td
                                  className={cn(
                                    "px-2 py-2 text-right font-semibold tabular-nums",
                                    r.start_delay_s == null
                                      ? "text-muted-foreground"
                                      : r.start_delay_s > 45
                                        ? "text-late"
                                        : r.start_delay_s < -45
                                          ? "text-early"
                                          : "text-ontime",
                                  )}
                                >
                                  {fmtDelay(r.start_delay_s)}
                                </td>
                                <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                                  {r.stops_seen}/{r.stops_total}
                                </td>
                                <td className="px-2 py-2 text-right text-[11px] text-muted-foreground">
                                  {r.status === "complete"
                                    ? "teljes"
                                    : r.status === "partial"
                                      ? `részleges ${r.quality}%`
                                      : r.status === "running"
                                        ? "fut"
                                        : r.status === "ghost"
                                          ? "kiesett"
                                          : "megszakadt"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  ) : null}
                </div>
              );
            }}
          </QueryBoundary>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
          <ChartFrame
            title="Napi nyomvonal"
            hint={
              trackQ.data
                ? `${trackQ.data.points} pont (${trackQ.data.ofTotal} mérésből ritkítva)`
                : "GPS-pontok a nap folyamán"
            }
          >
            {trackQ.data ? (
              <TrackTrace track={trackQ.data.track} />
            ) : (
              <EmptyChart>Betöltés…</EmptyChart>
            )}
          </ChartFrame>

          <ChartFrame
            title="Milyen vonalakon jár?"
            action={<Gauge className="h-4 w-4 text-muted-foreground" />}
          >
            {latestRoutes.length ? (
              <Donut
                centerLabel={`${latestRoutes[0].share_pct}%`}
                centerSub={`${latestRoutes.reduce((a, r) => a + r.runs, 0)} menet ebben a hónapban, ${latestRoutes[0].days_active} aktív nap`}
                slices={latestRoutes.map((r) => ({
                  label: `${routeLabel(r.route_short)}  ${r.runs} menet`,
                  value: r.runs,
                  color: r.color,
                }))}
              />
            ) : (
              <EmptyChart>
                Még nincs havi összegzés ehhez a járműhöz.
              </EmptyChart>
            )}
          </ChartFrame>

          </div>
        </>
      ) : null}
    </div>
  );
}
