import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PublicShell, SectionTitle } from "@/components/public/PublicShell";
import { RouteTile } from "@/components/transit/RouteTile";
import { timetableLink } from "@/lib/deepLink";
import { stopPath } from "@/lib/slug";
import { withHungarianSuffix } from "@/lib/utils";
import { lineDirections, lineTimetable, network, type LineSummary } from "@/server/transit";
import type { TimetableResponse, TimetableTrip } from "@/types";

type Props = { params: Promise<{ slug: string }> };

async function lineOf(slug: string): Promise<LineSummary> {
  const line = (await network()).lines.get(slug);
  if (!line) notFound();
  return line;
}

const lineName = (l: LineSummary) => `${withHungarianSuffix(l.short)} ${l.mode === "tram" ? "villamos" : "busz"}`;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const line = await lineOf((await params).slug);
  const title = `${lineName(line)} menetrend – ${line.long} | MVK++`;
  const description = `A miskolci ${lineName(line)} (${line.long}) menetrendje, megállói, első és utolsó indulásai, élő járműkövetéssel az MVK++-ban.`;
  return {
    title,
    description,
    alternates: { canonical: `/vonal/${line.slug}` },
    openGraph: { title, description, type: "website", locale: "hu_HU", siteName: "MVK++" },
  };
}

const dayFormat = new Intl.DateTimeFormat("hu-HU", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric", weekday: "long" });

function serviceDay(ymd: string): string {
  return dayFormat.format(new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)))));
}

export default async function LinePage({ params }: Props) {
  const line = await lineOf((await params).slug);
  const [{ date, directions }, net] = await Promise.all([lineDirections(line), network()]);
  const tables = await Promise.all(directions.map((d) => lineTimetable(line, d.dir)));
  const slugOfStop = (id: string) => net.placeOfStop.get(id)?.name;

  return (
    <PublicShell appHref={timetableLink(line.id, tables.find((t) => t.trips.length)?.dir ?? "")} appLabel="Menetrend az appban">
      <div className="flex items-start gap-4">
        <RouteTile short={line.short} color={line.color} text={line.text} size="lg" className="mt-1" />
        <div className="min-w-0">
          <h1 className="text-balance text-3xl font-extrabold leading-[1.1] tracking-tight sm:text-[2.75rem]">{lineName(line)}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{line.long}</p>
        </div>
      </div>
      <p className="mt-5 text-sm text-muted-foreground">
        Menetrend: <span className="font-medium text-foreground">{serviceDay(date)}</span>
      </p>

      {tables.length === 0 ? (
        <p className="mt-8 rounded-xl border border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">Ezen a napon a vonal nem közlekedik.</p>
      ) : null}

      {tables.length > 1 ? (
        <nav aria-label="Irányok" className="mt-6 flex flex-wrap gap-2">
          {tables.map((t) => (
            <a
              key={t.dir}
              href={`#irany-${t.dir}`}
              className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-medium outline-none transition-colors hover:border-primary/50 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
            >
              {directionTitle(t)}
            </a>
          ))}
        </nav>
      ) : null}

      {tables.map((t) => (
        <Direction key={t.dir} line={line} table={t} placeName={slugOfStop} />
      ))}
    </PublicShell>
  );
}

function baseTrip(t: TimetableResponse): TimetableTrip | undefined {
  return t.trips.find((x) => !x.variant && !x.deviates) ?? t.trips[0];
}

function directionTitle(t: TimetableResponse): string {
  const b = baseTrip(t);
  return b ? `${b.originName} → ${b.destinationName}` : t.headsign;
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function Direction({ line, table, placeName }: { line: LineSummary; table: TimetableResponse; placeName: (id: string) => string | undefined }) {
  const base = baseTrip(table);
  const trips = table.trips;
  const hours = new Map<number, TimetableTrip[]>();
  for (const trip of trips) {
    const h = Math.floor(trip.departureSec / 3600);
    hours.set(h, [...(hours.get(h) ?? []), trip]);
  }
  const ride = base ? Math.round((base.arrivalSec - base.departureSec) / 60) : null;
  const first = trips[0];
  const last = trips.at(-1);

  return (
    <section aria-labelledby={`irany-${table.dir}`}>
      <SectionTitle id={`irany-${table.dir}`}>{directionTitle(table)}</SectionTitle>
      {first && last ? (
        <dl className="mb-5 grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-4 py-3.5 shadow-sm sm:grid-cols-4">
          <Fact label="Első indulás" value={first.departure} />
          <Fact label="Utolsó indulás" value={last.departure} />
          <Fact label="Indulás aznap" value={String(trips.length)} />
          {ride ? <Fact label="Menetidő" value={`${ride} perc`} /> : null}
        </dl>
      ) : (
        <p className="mb-5 text-sm text-muted-foreground">Ezen a napon ebben az irányban nincs indulás.</p>
      )}

      <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-10">
        {trips.length ? (
          <div>
            <h3 className="mb-2 text-sm font-semibold">Indulások {base?.originName ?? "a kezdőmegállóból"} megállóból</h3>
            <table className="w-full border-separate border-spacing-0 font-mono text-sm tabular-nums">
              <thead className="sr-only">
                <tr>
                  <th scope="col">Óra</th>
                  <th scope="col">Perc</th>
                </tr>
              </thead>
              <tbody>
                {[...hours].map(([h, list]) => (
                  <tr key={h}>
                    <th scope="row" className="w-10 border-b border-border/60 py-1.5 pr-3 text-left align-top font-bold text-foreground">
                      {String(h % 24).padStart(2, "0")}
                    </th>
                    <td className="border-b border-border/60 py-1.5">
                      <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                        {list.map((trip) => (
                          <span key={trip.tripId} className="text-muted-foreground">
                            <span className="text-foreground">{trip.departure.slice(3, 5)}</span>
                            {trip.variant ? <sup className="ml-px text-[10px] font-bold text-primary">{trip.variant}</sup> : null}
                          </span>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {table.variants?.length ? (
              <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
                {table.variants.map((v) => (
                  <li key={v.code}>
                    <span className="mr-1.5 font-mono font-bold text-primary">{v.code}</span>
                    {v.label}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div>
          <h3 className="mb-2 text-sm font-semibold">Megállók</h3>
          <StopStrip line={line} table={table} base={base} placeName={placeName} />
        </div>
      </div>
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-lg font-bold tabular-nums">{value}</dd>
    </div>
  );
}

/** A vonal útja függőleges szalagként, a vonal színével; az alapmenet menetidejével. */
function StopStrip({ line, table, base, placeName }: { line: LineSummary; table: TimetableResponse; base: TimetableTrip | undefined; placeName: (id: string) => string | undefined }) {
  const startMin = base ? toMin(base.departure) : 0;
  const lastIndex = table.stops.length - 1;
  return (
    <ol className="relative" style={{ ["--line" as string]: `#${line.color || "1FB574"}` }}>
      {table.stops.map((s, i) => {
        const time = base?.times[i] ?? null;
        const variantOnly = Boolean(base) && time === null;
        const codes = variantOnly ? [...new Set(table.trips.filter((t) => t.variant && t.times[i]).map((t) => t.variant))].join(", ") : "";
        const terminal = i === 0 || i === lastIndex;
        const name = placeName(s.id) ?? s.name;
        return (
          <li key={`${s.id}-${i}`} className="relative flex min-h-9 items-center gap-3 pl-7">
            <span aria-hidden className="absolute left-[7px] top-0 h-full w-[3px] bg-[var(--line)] first:top-1/2" style={i === 0 ? { top: "50%", height: "50%" } : i === lastIndex ? { height: "50%" } : undefined} />
            <span
              aria-hidden
              className={
                terminal
                  ? "absolute left-[2px] top-1/2 h-[13px] w-[13px] -translate-y-1/2 rounded-full border-[3px] border-[var(--line)] bg-foreground"
                  : variantOnly
                    ? "absolute left-[4px] top-1/2 h-[9px] w-[9px] -translate-y-1/2 rounded-full border-2 border-dashed border-[var(--line)] bg-background"
                    : "absolute left-[4px] top-1/2 h-[9px] w-[9px] -translate-y-1/2 rounded-full border-2 border-[var(--line)] bg-background"
              }
            />
            <Link
              href={stopPath(name)}
              className={`min-w-0 flex-1 truncate rounded py-1.5 text-sm outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring ${terminal ? "font-bold" : variantOnly ? "text-muted-foreground" : ""}`}
            >
              {s.name}
              {variantOnly && codes ? <span className="ml-1.5 font-mono text-[11px] font-bold text-primary">csak {codes}</span> : null}
            </Link>
            {time && i > 0 ? <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">+{toMin(time) - startMin}′</span> : null}
          </li>
        );
      })}
    </ol>
  );
}
