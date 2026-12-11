import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { WeatherResponse } from "@/types";
import { Button } from "@/components/ui/button";
import { useRealtimeConnected } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { formatTemp, weatherExtras } from "./WeatherReadout";

/** Ennyi idő után az utolsó járműadatot „régi”-nek jelöljük. */
const STALE_AFTER_MS = 2 * 60_000;
/** A kor-kijelzés ennyi időnként frissül (nem kell másodpercre pontos). */
const CLOCK_TICK_MS = 15_000;
/**
 * Betöltéskor ennyi ideig semleges a „Kapcsolódás…”  a csatorna általában
 * egy pillanat alatt felépül, ne villanjon fel minden indításkor figyelmeztetés.
 */
const CONNECT_GRACE_MS = 3_000;

type LinkState = "live" | "connecting" | "reconnecting";

const STATE_COPY: Record<LinkState, { label: string; title: string; body?: string }> = {
  live: {
    label: "Élő",
    title: "Élő kapcsolat",
  },
  connecting: {
    label: "Kapcsolódás…",
    title: "Kapcsolódás…",
    body: "Épül a valós idejű csatorna. Addig néhány másodpercenként lekérdezéssel frissítünk.",
  },
  reconnecting: {
    label: "Újracsatlakozás…",
    title: "Újracsatlakozás…",
    body: "Megszakadt a valós idejű csatorna. Amíg helyreáll, néhány másodpercenként lekérdezéssel frissítünk, így a pozíciók kicsit késhetnek.",
  },
};

function formatClock(d: Date, withSeconds: boolean): string {
  return d.toLocaleTimeString("hu-HU", {
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
  });
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

interface LiveStatusModel {
  state: LinkState;
  isStale: boolean;
  ageMin: number | null;
}

/** Színek állapotonként: zöld = élő, semleges = épp kapcsolódik, borostyán = kiesés. */
const STATE_TONE: Record<LinkState, { text: string; dot: string; segment: string; pill: string }> = {
  live: {
    text: "text-live",
    dot: "bg-live",
    segment: "",
    pill: "border-border bg-background/70",
  },
  connecting: {
    text: "text-muted-foreground",
    dot: "bg-muted-foreground motion-safe:animate-pulse",
    segment: "",
    pill: "border-border bg-background/70",
  },
  reconnecting: {
    text: "text-amber-300",
    dot: "bg-amber-400 motion-safe:animate-pulse",
    segment: "bg-amber-400/10",
    pill: "border-amber-400/30 bg-amber-400/10",
  },
};

/**
 * Az igazat mondja: „Élő” csak akkor, ha a WebSocket-csatorna tényleg fent
 * van. Indításkor rövid ideig „Kapcsolódás…”; ha a csatorna ezalatt nem épül
 * fel, vagy később megszakad: „Újracsatlakozás…” (ilyenkor pollozó tartalék fut).
 */
function useLiveStatus(lastUpdated: Date | null): LiveStatusModel {
  const connected = useRealtimeConnected();
  const [hasConnected, setHasConnected] = useState(connected);
  if (connected && !hasConnected) setHasConnected(true);

  const [inGrace, setInGrace] = useState(true);
  useEffect(() => {
    const id = setTimeout(() => setInGrace(false), CONNECT_GRACE_MS);
    return () => clearTimeout(id);
  }, []);

  const now = useNow(CLOCK_TICK_MS);
  const ageMs = lastUpdated ? Math.max(0, now - lastUpdated.getTime()) : null;

  const state: LinkState = connected
    ? "live"
    : !hasConnected && inGrace
      ? "connecting"
      : "reconnecting";

  return {
    state,
    isStale: ageMs != null && ageMs > STALE_AFTER_MS,
    ageMin: ageMs == null ? null : Math.floor(ageMs / 60_000),
  };
}

function StatusDot({ state }: { state: LinkState }) {
  return (
    <span aria-hidden className="relative flex h-2 w-2 shrink-0">
      {state === "live" ? (
        <span className="absolute inset-0 rounded-full bg-live motion-safe:animate-live-pulse" />
      ) : null}
      <span className={cn("relative h-2 w-2 rounded-full", STATE_TONE[state].dot)} />
    </span>
  );
}

interface DetailsProps {
  status: LiveStatusModel;
  vehicleCount: number;
  lastUpdated: Date | null;
  weather?: WeatherResponse | null;
}

/** Magyarázat: mit jelent az állapot, és honnan jön a szám. */
function LiveStatusDetails({ status, vehicleCount, lastUpdated, weather }: DetailsProps) {
  const copy = STATE_COPY[status.state];
  return (
    <div className="space-y-2.5 text-left">
      <p
        className={cn(
          "flex items-center gap-2 text-[13px] font-semibold",
          status.state === "reconnecting" ? STATE_TONE.reconnecting.text : "text-foreground",
        )}
      >
        <StatusDot state={status.state} />
        {copy.title}
      </p>
      {copy.body ? <p className="text-xs leading-relaxed text-muted-foreground">{copy.body}</p> : null}
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 border-t border-border pt-2.5 text-xs">
        <dt className="text-muted-foreground">Élő járművek</dt>
        <dd className="text-right font-mono font-semibold tabular-nums text-foreground">
          {vehicleCount}
        </dd>
        <dt className="text-muted-foreground">Utolsó adat</dt>
        <dd
          className={cn(
            "text-right font-mono font-semibold tabular-nums",
            status.isStale ? "text-amber-300" : "text-foreground",
          )}
        >
          {lastUpdated ? formatClock(lastUpdated, true) : ""}
          {status.isStale && status.ageMin != null ? (
            <span className="ml-1.5 font-sans font-medium">· {status.ageMin} perce</span>
          ) : null}
        </dd>
        {weather?.tempC != null ? (
          <>
            <dt className="text-muted-foreground">Időjárás</dt>
            <dd className="text-right text-foreground">
              <span className="font-mono font-semibold tabular-nums">
                {formatTemp(weather.tempC)}
              </span>
              <span className="ml-1.5 text-muted-foreground">{weather.text}</span>
            </dd>
          </>
        ) : null}
      </dl>
      {weather?.tempC != null && weatherExtras(weather) ? (
        <p className="text-right text-[11px] text-muted-foreground">
          Miskolc · {weatherExtras(weather)}
        </p>
      ) : null}
    </div>
  );
}

export interface LiveInfo {
  vehicleCount: number;
  lastUpdated: Date | null;
  isRefreshing: boolean;
  onManualRefresh: () => void;
}

/** A Beállítások tetején: az élő adat állapota, a járművek száma, az utolsó adat és a kézi frissítés. */
export function LiveStatusSection({ vehicleCount, lastUpdated, isRefreshing, onManualRefresh }: LiveInfo) {
  const status = useLiveStatus(lastUpdated);
  return (
    <section className="border-b border-border p-3.5">
      <LiveStatusDetails status={status} vehicleCount={vehicleCount} lastUpdated={lastUpdated} />
      <Button variant="outline" size="sm" className="mt-3 h-9 w-full" onClick={onManualRefresh} disabled={isRefreshing}>
        <RefreshCw aria-hidden className={cn(isRefreshing && "text-primary motion-safe:animate-spin")} />
        {isRefreshing ? "Frissítés…" : "Frissítés most"}
      </Button>
    </section>
  );
}
