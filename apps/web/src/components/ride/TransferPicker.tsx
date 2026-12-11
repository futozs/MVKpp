import { useState } from "react";
import { ChevronLeft, Footprints, Star } from "lucide-react";
import { chanceLevel } from "@mvk/core/transferChance";
import { Button } from "@/components/ui/button";
import { RouteTile } from "@/components/transit/RouteTile";
import { API_BASE } from "@/lib/apiBase";
import { useVisiblePoll } from "@/hooks/useVisiblePoll";
import { cn } from "@/lib/utils";
import type { TransferPick, TransferPlan } from "@/lib/rides";
import type { TripLive } from "./useTripLive";

const HM = new Intl.DateTimeFormat("hu-HU", { timeZone: "Europe/Budapest", hour: "2-digit", minute: "2-digit" });
export const hm = (unix: number) => HM.format(new Date(unix * 1000));
/** átszállási idő percben (lefelé: amennyi biztosan megvan) */
export const marginText = (s: number) =>
  s >= 60 ? `${Math.floor(s / 60)} perc átszállásra` : s >= 0 ? "épp hogy elérheted" : `${Math.ceil(-s / 60)} perccel előbb indul`;

export type TransferOption = TransferPick & {
  delayS: number | null;
  live: boolean;
  marginS: number;
  chance: number;
  cancelled: boolean;
};
export type TransferOptions = {
  stop: { id: string; name: string };
  arrive: { schedUnix: number; expectedUnix: number; upperUnix: number | null };
  options: TransferOption[];
};

export const CHANCE_TONE = { safe: "text-ontime", tight: "text-amber-500 dark:text-amber-300", risky: "text-late" } as const;

/** Az átszállási lehetőségek egy megállóban (élőben frissül). */
export function useTransferOptions(tripId: string, stopId: string | null): TransferOptions | null | "error" {
  const [data, setData] = useState<{ key: string; v: TransferOptions | "error" } | null>(null);
  const key = stopId ? `${tripId}|${stopId}` : "";
  useVisiblePoll(
    () => {
      if (!stopId) return;
      fetch(`${API_BASE}/engine/transfers?trip=${encodeURIComponent(tripId)}&stop=${encodeURIComponent(stopId)}`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<TransferOptions>) : Promise.reject(new Error(String(r.status)))))
        .then((v) => setData({ key, v }))
        .catch(() => setData((d) => (d?.key === key ? d : { key, v: "error" })));
    },
    20_000,
    [key],
  );
  return data && data.key === key ? data.v : null;
}

/**
 * Átszállás: előbb a megálló (elöl a figyelt megállók), aztán hogy onnan mi
 * indul az érkezés után  az átszállási idővel és az elérés esélyével.
 */
export function TransferPicker({
  trip,
  lo,
  watchedNames,
  initialIdx,
  onPick,
  onBack,
}: {
  trip: TripLive;
  /** ennél későbbi megállók közül */
  lo: number;
  watchedNames: ReadonlySet<string>;
  initialIdx: number | null;
  onPick: (plan: TransferPlan) => void;
  onBack: () => void;
}) {
  const [idx, setIdx] = useState<number | null>(initialIdx);
  const stop = idx != null ? trip.stops[idx] : undefined;
  return stop ? (
    <OptionList trip={trip} stopIdx={stop.idx} onBack={() => setIdx(null)} onPick={onPick} />
  ) : (
    <StopList trip={trip} lo={lo} watchedNames={watchedNames} onPick={setIdx} onBack={onBack} />
  );
}

function PickerHead({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="flex items-center gap-1 px-2 pb-1 pt-2">
      <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onBack} aria-label="Vissza">
        <ChevronLeft />
      </Button>
      <p className="min-w-0 truncate text-sm font-bold">{title}</p>
    </div>
  );
}

function StopList({ trip, lo, watchedNames, onPick, onBack }: { trip: TripLive; lo: number; watchedNames: ReadonlySet<string>; onPick: (idx: number) => void; onBack: () => void }) {
  const ahead = trip.stops.filter((s) => s.idx > lo);
  const fav = ahead.filter((s) => watchedNames.has(s.name));
  const rest = ahead.filter((s) => !watchedNames.has(s.name));
  const row = (s: TripLive["stops"][number], star: boolean) => {
    const fc = trip.forecast.get(s.idx);
    return (
      <li key={s.idx}>
        <button
          type="button"
          onClick={() => onPick(s.idx)}
          className="grid w-full grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors duration-fast hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
        >
          {star ? <Star className="h-3.5 w-3.5 fill-primary text-primary" aria-label="Figyelt megálló" /> : <span />}
          <span className="truncate text-[13px] font-medium">{s.name}</span>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{hm(s.schedTs + (fc?.delayS ?? trip.delayS ?? 0))}</span>
        </button>
      </li>
    );
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-border/70">
      <PickerHead title="Hol szállsz át?" onBack={onBack} />
      <ol className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {fav.map((s) => row(s, true))}
        {fav.length && rest.length ? <li aria-hidden className="mx-2 my-1.5 border-t border-border/70" /> : null}
        {rest.map((s) => row(s, false))}
      </ol>
    </div>
  );
}

function OptionList({ trip, stopIdx, onBack, onPick }: { trip: TripLive; stopIdx: number; onBack: () => void; onPick: (plan: TransferPlan) => void }) {
  const stop = trip.stops[stopIdx];
  const data = useTransferOptions(trip.tripId, stop.id);
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-border/70">
      <PickerHead title={stop.name} onBack={onBack} />
      {data && data !== "error" ? <ArriveLine arrive={data.arrive} /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {data === "error" ? (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">Most nem tudom lekérni az indulásokat.</p>
        ) : !data ? (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">Indulások betöltése…</p>
        ) : !data.options.length ? (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">Az érkezésed után 40 percig nem indul innen semmi.</p>
        ) : (
          <ul>
            {data.options.map((o) => (
              <li key={o.tripId}>
                <OptionRow
                  o={o}
                  alightName={stop.name}
                  onPick={() => onPick({ stopIdx, stopId: stop.id, stopName: stop.name, pick: pickOf(o) })}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <footer className="border-t border-border/70 px-4 py-2.5">
        <Button variant="outline" className="w-full" onClick={() => onPick({ stopIdx, stopId: stop.id, stopName: stop.name, pick: null })}>
          Itt szállok le, később választok
        </Button>
      </footer>
    </div>
  );
}

const pickOf = (o: TransferOption): TransferPick => ({
  tripId: o.tripId,
  route: o.route,
  color: o.color,
  text: o.text,
  headsign: o.headsign,
  stopId: o.stopId,
  stopName: o.stopName,
  walkS: o.walkS,
  schedUnix: o.schedUnix,
  departUnix: o.departUnix,
  vehicleId: o.vehicleId,
});

function ArriveLine({ arrive }: { arrive: TransferOptions["arrive"] }) {
  const late = arrive.expectedUnix - arrive.schedUnix >= 60;
  return (
    <p className="px-4 pb-2 text-xs text-muted-foreground">
      Odaérsz <span className={cn("font-mono text-sm font-bold", late ? "text-late" : "text-foreground")}>{hm(arrive.expectedUnix)}</span>
      {late ? <span className="ml-1.5">(menetrend szerint {hm(arrive.schedUnix)})</span> : null}
    </p>
  );
}

export function OptionRow({ o, alightName, onPick }: { o: TransferOption; alightName: string; onPick?: () => void }) {
  const level = chanceLevel(o.chance);
  const moved = o.departUnix - o.schedUnix >= 60;
  const body = (
    <>
      <RouteTile short={o.route} color={o.color} text={o.text} />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-semibold">{o.headsign}</span>
        <span className="flex items-center gap-1 truncate text-[11.5px] text-muted-foreground">
          {o.cancelled ? (
            <span className="font-semibold text-late">kimarad</span>
          ) : (
            <>
              {marginText(o.marginS)}
              {o.stopName !== alightName || o.walkS > 0 ? (
                <>
                  <Footprints className="ml-1 h-3 w-3 shrink-0" aria-hidden />
                  <span className="truncate">
                    {o.stopName !== alightName ? `${o.stopName}, ` : ""}
                    {Math.max(1, Math.round(o.walkS / 60))} perc
                  </span>
                </>
              ) : null}
            </>
          )}
        </span>
      </span>
      <span className="text-right">
        <span className={cn("block font-mono text-sm font-bold tabular-nums", moved && "text-late")}>{hm(o.departUnix)}</span>
        {o.cancelled ? null : <span className={cn("block font-mono text-[11px] font-semibold tabular-nums", CHANCE_TONE[level])}>{Math.round(o.chance * 100)}%</span>}
      </span>
    </>
  );
  const cls = "grid w-full grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg px-2 py-2 text-left";
  return onPick ? (
    <button
      type="button"
      onClick={onPick}
      disabled={o.cancelled}
      className={cn(cls, "transition-colors duration-fast hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50")}
      title={moved ? `Menetrend szerint ${hm(o.schedUnix)}` : undefined}
    >
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}
