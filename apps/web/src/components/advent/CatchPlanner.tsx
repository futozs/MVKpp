import { useMemo, useState } from "react";
import { Footprints, LocateFixed, TriangleAlert } from "lucide-react";
import type { CatchLeg, CatchOption } from "@mvk/core/advent/catch";
import type { Stop } from "@/types";
import { useGeo } from "@/context/GeoContext";
import { feedOfId, pickableStops } from "@/lib/modes";
import { serverNow } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PlaceSelect } from "@/components/routeplanner/PlaceSelect";
import { RouteTile } from "@/components/transit/RouteTile";
import { useAdventPlan, type SeasonMeta } from "./adventApi";
import { hm } from "./adventText";

const minutes = (s: number) => Math.max(1, Math.round(s / 60));
const DIR_LABEL = { out: "Felső-Majláth felé", back: "Tiszai pu. felé" } as const;

/**
 * Útvonal az adventi villamoshoz: a helyzetedből (vagy egy megállóból) gyalog és bármelyik
 * MVK-járattal; irányonként a legkorábbi villamos, amit még elérsz, és hogy hol szállsz rá.
 */
export function CatchPlanner({ season, stops, onClose }: { season: SeasonMeta; stops: Stop[]; onClose: () => void }) {
  const geo = useGeo();
  const [placeId, setPlaceId] = useState("");
  const places = useMemo(() => {
    const byName = new Map<string, Stop>();
    for (const s of pickableStops(stops)) if (feedOfId(s.id) === "mvk" && !byName.has(s.name)) byName.set(s.name, s);
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, "hu"));
  }, [stops]);

  const pos = geo.position;
  const usingGeo = !placeId;
  const from = placeId ? `stop:${placeId}` : pos ? `${pos.lat.toFixed(4)},${pos.lon.toFixed(4)}` : null;
  const key = placeId ? `stop:${placeId}` : pos ? `${pos.lat.toFixed(3)},${pos.lon.toFixed(3)}` : null;

  const useHere = () => {
    setPlaceId("");
    if (!pos) geo.start();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-lg">
        <DialogHeader className="px-5 pb-3 pt-5 text-left">
          <DialogTitle className="pr-6">Útvonal az adventi villamoshoz</DialogTitle>
          <DialogDescription>Mindkét irányban a legkorábbi, amit elérsz.</DialogDescription>
        </DialogHeader>

        <div className="flex items-end gap-2 px-5">
          <div className="min-w-0 flex-1">
            <PlaceSelect label="Honnan indulsz?" places={places} value={placeId} onChange={setPlaceId} />
          </div>
          <button
            type="button"
            onClick={useHere}
            aria-pressed={usingGeo && pos != null}
            className={cn(
              "flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-semibold transition-colors duration-fast focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
              usingGeo && pos ? "border-advent-gold/60 text-advent-gold" : "border-border hover:bg-accent",
            )}
          >
            <LocateFixed className={cn("h-4 w-4", geo.status === "requesting" && "animate-pulse")} aria-hidden />
            Itt vagyok
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-3 sm:pb-5">
          {from && key ? (
            <PlanResults from={from} cacheKey={key} />
          ) : (
            <p className="text-[13px] text-muted-foreground">
              {geo.status === "denied" || geo.status === "unavailable" || geo.status === "error"
                ? "A helyzeted nem érhető el: írd be, melyik megálló felől jössz."
                : "Írd be, honnan indulsz, vagy add meg a helyzeted."}
            </p>
          )}
          {!season.facts.lowFloor ? <p className="text-[11.5px] text-muted-foreground">Lépcsős, nem alacsony padlós kocsi · {season.facts.fare}</p> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PlanResults({ from, cacheKey }: { from: string; cacheKey: string }) {
  const res = useAdventPlan(from, cacheKey);
  if (!res)
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Tervezés">
        <div className="h-[132px] animate-pulse rounded-xl bg-muted/40" />
        <div className="h-[100px] animate-pulse rounded-xl bg-muted/30" />
      </div>
    );
  const plan = res.plan;
  if (!plan) return <p className="text-[13px] text-muted-foreground">{res.error}</p>;
  if (!plan.options.length)
    return <p className="text-[13px] text-muted-foreground">{plan.runsLeft ? "Innen ma már nem éred el időben." : "Ma már nem indul több menet."}</p>;
  const now = serverNow();
  return (
    <>
      {!plan.live ? <p className="text-[12px] text-muted-foreground">Menetrend szerint: a villamos most nincs úton.</p> : null}
      {plan.options.map((o) => (
        <Itinerary key={o.run} option={o} now={now} />
      ))}
    </>
  );
}

/** a villamos (hol, mikor, merre), alatta lépésenként az odajutás */
function Itinerary({ option: o, now }: { option: CatchOption; now: number }) {
  const leaveNow = o.leave - now < 90;
  return (
    <section className="rounded-xl border border-border bg-card" aria-label={`${DIR_LABEL[o.dir]}: ${hm(o.at)}, ${o.name}`}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 border-b border-border px-3 py-2.5">
        <span className="flex flex-col leading-none">
          <span className="font-mono text-[24px] font-bold tabular-nums text-advent-gold">{hm(o.at)}</span>
          {o.at - o.sched >= 120 ? <span className="mt-1 text-[11px] font-semibold text-nosignal">{hm(o.sched)} helyett</span> : null}
        </span>
        <span className="min-w-0 leading-tight">
          <span className="block text-[15px] font-bold">{o.name}</span>
          <span className="block text-[12px] text-muted-foreground">{DIR_LABEL[o.dir]}</span>
        </span>
        <span className="flex flex-col items-end text-right leading-tight">
          <span className={cn("text-[13px] font-bold tabular-nums", leaveNow ? "text-advent-gold" : "text-foreground")}>{leaveNow ? "Indulj most" : `Indulj ${hm(o.leave)}`}</span>
          <span className="text-[11.5px] tabular-nums text-muted-foreground">{minutes(o.slackS)} perc tartalék</span>
        </span>
      </div>
      <ol className="space-y-2 px-3 py-2.5">
        {o.legs.map((l, i) => (
          <Step key={i} leg={l} />
        ))}
      </ol>
      {o.uncertain ? (
        <p className="flex items-center gap-1 px-3 pb-2.5 text-[11.5px] text-nosignal">
          <TriangleAlert className="h-3.5 w-3.5" aria-hidden /> Bizonytalan, lehet, hogy nem jön
        </p>
      ) : null}
    </section>
  );
}

const TIME = "font-mono text-[12.5px] font-semibold tabular-nums text-muted-foreground";
const ROW = "grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-2 text-[13px] leading-snug";

/** séta: egy sor; jármű: felszállás és leszállás, mindkettő a saját idejével */
function Step({ leg }: { leg: CatchLeg }) {
  if (leg.kind === "walk")
    return (
      <li className={ROW}>
        <span className={TIME}>{hm(leg.dep)}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          <Footprints className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate">
            Gyalog {minutes(leg.arr - leg.dep)} perc: <span className="font-semibold">{leg.to}</span>
          </span>
        </span>
      </li>
    );
  return (
    <>
      <li className={ROW}>
        <span className={TIME}>{hm(leg.dep)}</span>
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            <RouteTile short={leg.route} color={leg.color} text={leg.text} size="sm" />
            <span className="min-w-0 truncate">
              Fel: <span className="font-semibold">{leg.from}</span>
            </span>
            {leg.delayS != null && leg.delayS >= 120 ? <span className="shrink-0 font-semibold tabular-nums text-nosignal">+{minutes(leg.delayS)}</span> : null}
          </span>
          <span className="block truncate text-[12px] text-muted-foreground">{leg.headsign} felé</span>
        </span>
      </li>
      <li className={ROW}>
        <span className={TIME}>{hm(leg.arr)}</span>
        <span className="min-w-0 truncate">
          Le: <span className="font-semibold">{leg.to}</span> <span className="text-[12px] text-muted-foreground">· {leg.stops} megálló</span>
        </span>
      </li>
    </>
  );
}
