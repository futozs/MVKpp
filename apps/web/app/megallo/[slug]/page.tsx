import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AutoRefresh } from "@/components/public/AutoRefresh";
import { PublicShell, SectionTitle } from "@/components/public/PublicShell";
import { RouteTile } from "@/components/transit/RouteTile";
import { stopLink } from "@/lib/deepLink";
import { linePath } from "@/lib/slug";
import { cn, withHungarianSuffix } from "@/lib/utils";
import { departures, network, type Departure, type StopPlace } from "@/server/transit";

type Props = { params: Promise<{ slug: string }> };

const clock = new Intl.DateTimeFormat("hu-HU", { timeZone: "Europe/Budapest", hour: "2-digit", minute: "2-digit" });

async function placeOf(slug: string): Promise<StopPlace> {
  const place = (await network()).places.get(slug);
  if (!place) notFound();
  return place;
}

function lineList(place: StopPlace): string {
  const names = place.lines.slice(0, 8).map((l) => l.short);
  return place.lines.length > 8 ? `${names.join(", ")} és további vonalak` : names.join(", ");
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const place = await placeOf((await params).slug);
  const title = `${place.name} megálló – indulások élőben | MVK++`;
  const description = `${place.name} (Miskolc) következő indulásai élő késéssel. Megálló vonalak: ${lineList(place)}.`;
  return {
    title,
    description,
    alternates: { canonical: `/megallo/${place.slug}` },
    openGraph: { title, description, type: "website", locale: "hu_HU", siteName: "MVK++" },
  };
}

export default async function StopPage({ params }: Props) {
  const place = await placeOf((await params).slug);
  const board = await departures(place, 14).catch(() => null);
  const modes = new Set(place.lines.map((l) => l.mode));
  const kind = modes.has("tram") && modes.has("bus") ? "villamos- és buszmegálló" : modes.has("tram") ? "villamosmegálló" : "buszmegálló";

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": modes.has("tram") && !modes.has("bus") ? "LightRailStation" : "BusStop",
    name: place.name,
    address: { "@type": "PostalAddress", addressLocality: "Miskolc", addressCountry: "HU" },
    geo: { "@type": "GeoCoordinates", latitude: Number(place.lat.toFixed(5)), longitude: Number(place.lon.toFixed(5)) },
  };

  return (
    <PublicShell appHref={stopLink(place.ids[0])} appLabel="Figyelés az appban">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <AutoRefresh />

      <h1 className="text-balance text-3xl font-extrabold leading-[1.1] tracking-tight sm:text-[2.75rem]">{place.name}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Miskolc · {kind}
        {place.ids.length > 1 ? ` · ${place.ids.length} megállóhely` : null}
      </p>

      <ul className="mt-5 flex flex-wrap gap-1.5" aria-label="Vonalak">
        {place.lines.map((l) => (
          <li key={l.id}>
            <Link href={linePath(l.short)} className="block rounded-md outline-hidden transition-transform hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              <RouteTile short={l.short} color={l.color} text={l.text} />
              <span className="sr-only"> – {withHungarianSuffix(l.short)} {l.mode === "tram" ? "villamos" : "busz"}</span>
            </Link>
          </li>
        ))}
      </ul>

      <SectionTitle id="indulasok" aside={board ? `frissítve ${clock.format(board.now * 1000)}` : null}>
        Következő indulások
      </SectionTitle>
      {board === null ? (
        <p role="status" className="rounded-xl border border-late/30 bg-late/10 px-4 py-3 text-sm">
          Az indulásokat most nem sikerült betölteni. Fél perc múlva újra próbáljuk; addig a Megállófigyelő mutatja őket.
        </p>
      ) : board.items.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
          A következő órákban innen nem indul járat.
        </p>
      ) : (
        <ol className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
          {board.items.map((d) => (
            <DepartureRow key={`${d.tripId}-${d.stopId}`} d={d} />
          ))}
        </ol>
      )}
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        A kiemelt idők élő járműadaton alapulnak, a többi a menetrend szerinti. Egy sorra koppintva a Megállófigyelő az adott oldal indulásait követi tovább.
      </p>

      <SectionTitle id="vonalak">Vonalak ebben a megállóban</SectionTitle>
      <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        {place.lines.map((l) => (
          <li key={l.id}>
            <Link
              href={linePath(l.short)}
              className="group flex items-center gap-3 px-4 py-3 outline-hidden transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="flex w-12 shrink-0 justify-center">
                <RouteTile short={l.short} color={l.color} text={l.text} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{l.long}</span>
                <span className="block text-xs text-muted-foreground">
                  {withHungarianSuffix(l.short)} {l.mode === "tram" ? "villamos" : "busz"} · menetrend és megállók
                </span>
              </span>
              <span aria-hidden className="text-muted-foreground transition-transform group-hover:translate-x-0.5">
                →
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </PublicShell>
  );
}

function delayOf(d: Departure): number | null {
  if (!d.live) return null;
  return d.delaySec ?? d.measuredDelaySec ?? null;
}

function DelayNote({ d }: { d: Departure }) {
  if (d.cancelled) return <span className="font-semibold text-destructive">elmarad</span>;
  const delay = delayOf(d);
  if (delay === null) return <span>menetrend szerint</span>;
  const min = Math.round(delay / 60);
  if (min >= 1) return <span className="font-semibold text-late">élő · {min} perc késés</span>;
  if (min <= -1) return <span className="font-semibold text-early">élő · {-min} perccel korábban</span>;
  return <span className="font-semibold text-ontime">élő · időben</span>;
}

function DepartureRow({ d }: { d: Departure }) {
  const eta = d.etaMin <= 0 ? "most" : d.etaMin < 60 ? `${d.etaMin} perc` : null;
  return (
    <li className="border-b border-border/60 last:border-b-0">
      <Link
        href={stopLink(d.stopId)}
        className="flex items-center gap-3 px-4 py-3 outline-hidden transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex w-12 shrink-0 justify-center">
          <RouteTile short={d.route} color={d.color} text={d.text} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-sm font-semibold", d.cancelled && "text-muted-foreground line-through decoration-destructive/70")}>
            {d.headsign}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            <DelayNote d={d} />
          </span>
        </span>
        <span className="shrink-0 text-right font-mono tabular-nums">
          <span className={cn("block text-base font-bold", d.live && !d.cancelled ? "text-primary" : "text-foreground")}>{eta ?? d.time}</span>
          {eta ? <span className="block text-[11px] text-muted-foreground">{d.time}</span> : null}
        </span>
      </Link>
    </li>
  );
}
