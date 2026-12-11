import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { FocusSpec, LiveMapHandle } from "./gl/LiveMap";
import type { FocusPose } from "./gl/follow";
import { safeHex } from "./vehicleIcon";
import { displayVehicleId } from "@/lib/modes";
import { Pause, Play, Radio } from "lucide-react";
import type { FilterState, Route } from "@/types";
import { Button } from "@/components/ui/button";
import { serverNow } from "@/lib/realtime";
import { cn, normalizeSearchText } from "@/lib/utils";
import { WINDOW_SEC, windowStartOf } from "./historyData";
import { MAX_GAP_SEC } from "./historySampler";
import {
  daysBetweenDesc,
  formatClock,
  formatClockShort,
  formatDateOf,
  serviceDayOf,
  serviceDayRange,
  type ServiceDayRange,
} from "./historyTime";
import { TimelineDayPicker } from "./TimelineDayPicker";
import { TimelineSlider } from "./TimelineSlider";
import { useHistoryDays, useHistoryFrames } from "./useHistoryFrames";
import { useHistoryMarkers } from "./useHistoryMarkers";
import { SPEEDS, useTimelinePlayback, type PlaybackBounds } from "./useTimelinePlayback";
import { useTimelineKeys } from "./useTimelineKeys";
import { vehicleModeOf } from "@/lib/modes";

/** Ennél keskenyebb térképen a vezérlők három sorba rendeződnek. */
const WIDE_MIN_PX = 720;
/** Ennyivel az ablak vége előtt már jön a következő ablak is. */
const PREFETCH_LEAD_SEC = 15 * 60;
/** A mai napon a jelenhez ennyinél közelebb nem enged a csúszka (még nincs adat). */
const LIVE_MARGIN_SEC = 60;
/** A sáv alja a térkép aljától (bottom-3). */
const BAR_BOTTOM_PX = 12;

const nowSec = () => Math.floor(serverNow());

function limitFor(range: ServiceDayRange): number {
  return Math.max(range.start, Math.min(range.end - 1, nowSec() - LIVE_MARGIN_SEC));
}

/** Alapból ugyanaz a napszak, mint most  "mi volt tegnap ilyenkor". */
function defaultCursor(day: string): number {
  const now = nowSec();
  const offset = now - serviceDayRange(serviceDayOf(now)).start;
  const range = serviceDayRange(day);
  return Math.min(limitFor(range), range.start + offset);
}

interface MapTimelineProps {
  liveRef: RefObject<LiveMapHandle | null>;
  routes: Record<string, Route>;
  filters: FilterState;
  onExit: () => void;
  /** A sáv által eltakart magasság (px), hogy a többi vezérlő fölé kerülhessen. */
  onInsetChange: (px: number) => void;
  /** a visszajátszásban követett jármű a kamerának (null: nincs követés) */
  onFocus: (focus: FocusSpec | null) => void;
}

/**
 * Az idővonal: a térkép alján egy sáv, amellyel egy korábbi nap bármely
 * pillanata visszanézhető, vagy lejátszható gyorsítva.
 */
export function MapTimeline({ liveRef, routes, filters, onExit, onInsetChange, onFocus }: MapTimelineProps) {
  const { days, error, reload } = useHistoryDays();
  const barRef = useRef<HTMLElement>(null);
  const insetCbRef = useRef(onInsetChange);
  const [wide, setWide] = useState(false);

  useEffect(() => {
    insetCbRef.current = onInsetChange;
  });

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const box = el.getBoundingClientRect();
      const covered = Math.round(box.height) + BAR_BOTTOM_PX;
      setWide(box.width >= WIDE_MIN_PX);
      insetCbRef.current(covered);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      insetCbRef.current(0);
    };
  }, []);

  const dayList = useMemo(
    () => (days?.gpsMin && days.gpsMax ? daysBetweenDesc(days.gpsMin, days.gpsMax) : []),
    [days],
  );

  let body: ReactNode;
  if (error) {
    body = (
      <StatusRow text={error} onExit={onExit}>
        <Button variant="outline" size="sm" onClick={reload}>
          Újra
        </Button>
      </StatusRow>
    );
  } else if (!days) {
    body = <StatusRow text="Rögzített napok betöltése…" onExit={onExit} />;
  } else if (dayList.length === 0) {
    body = <StatusRow text="Még egyetlen napról sincs rögzített GPS-adat." onExit={onExit} />;
  } else {
    body = (
      <TimelinePlayer
        days={dayList}
        wide={wide}
        liveRef={liveRef}
        routes={routes}
        filters={filters}
        onExit={onExit}
        onFocus={onFocus}
      />
    );
  }

  return (
    <section
      ref={barRef}
      aria-label="Idővonal"
      className="absolute inset-x-3 bottom-3 z-overlay mx-auto max-w-[880px] md:mb-[env(safe-area-inset-bottom)] rounded-2xl border border-border bg-card/95 p-3 shadow-2xl backdrop-blur-xs"
    >
      {body}
    </section>
  );
}

function ExitButton({ onExit, compact }: { onExit: () => void; compact: boolean }) {
  return (
    <Button
      variant="secondary"
      onClick={onExit}
      className={cn("shrink-0", compact ? "h-11 px-3 text-xs" : "h-9")}
    >
      <Radio aria-hidden className={compact ? "hidden min-[400px]:block" : undefined} />
      Vissza élőbe
    </Button>
  );
}

function StatusRow({
  text,
  onExit,
  children,
}: {
  text: string;
  onExit: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
        {text}
      </p>
      {children}
      <ExitButton onExit={onExit} compact={false} />
    </div>
  );
}

interface TimelinePlayerProps {
  days: string[];
  wide: boolean;
  liveRef: RefObject<LiveMapHandle | null>;
  routes: Record<string, Route>;
  filters: FilterState;
  onExit: () => void;
  onFocus: (focus: FocusSpec | null) => void;
}

function TimelinePlayer({ days, wide, liveRef, routes, filters, onExit, onFocus }: TimelinePlayerProps) {
  const compact = !wide;
  const rootRef = useRef<HTMLDivElement>(null);
  const frames = useHistoryFrames();
  const [day, setDay] = useState(days[0]);
  const [initialCursor] = useState(() => defaultCursor(days[0]));
  const range = useMemo(() => serviceDayRange(day), [day]);
  const bounds: PlaybackBounds = { start: range.start, limit: limitFor(range) };

  // A visszajátszás a statisztikai kulccsal jön (MVK: a rövid név; Volán, vasút: a vonal-azonosító).
  const routeByShort = useMemo(() => {
    const map = new Map<string, Route>();
    for (const r of Object.values(routes)) {
      const k = r.key ?? r.short;
      if (!map.has(k)) map.set(k, r);
    }
    return map;
  }, [routes]);

  // Ugyanaz a szűrés, mint az élő rétegen: követett rendszám, típus, járatok.
  const isVisible = useMemo(() => {
    const targets = filters.watch.map((w) => normalizeSearchText(w));
    const q = normalizeSearchText(filters.vq.trim());
    if (q && !targets.includes(q)) targets.push(q);
    const shorts =
      filters.routes.length > 0
        ? new Set(filters.routes.map((id) => routes[id]?.key ?? routes[id]?.short).filter(Boolean))
        : null;
    const modes = filters.modes;
    return (id: string, short: string | null): boolean => {
      if (targets.length > 0) {
        const vid = id.toLowerCase();
        return targets.some((t) => vid.includes(t));
      }
      if (modes.length) {
        const r = short ? routeByShort.get(short) : undefined;
        if (!modes.includes(vehicleModeOf({ id }, r?.type))) return false;
      }
      return !shorts || (short != null && shorts.has(short));
    };
  }, [filters.watch, filters.vq, filters.routes, filters.modes, routes, routeByShort]);

  const isTracked = useMemo(() => {
    const watch = new Set(filters.watch.map((w) => w.toLowerCase()));
    const q = filters.vq.trim().toLowerCase();
    return (id: string) => {
      const vid = id.toLowerCase();
      return watch.has(vid) || (q ? vid.includes(q) : false);
    };
  }, [filters.watch, filters.vq]);

  // Követés a visszajátszásban: a kamera a kiválasztott jármű visszajátszott helyén marad.
  const [follow, setFollow] = useState<{ id: string; route: string | null } | null>(null);
  const poseRef = useRef<FocusPose | null>(null);
  const onFollow = useCallback((id: string | null, route: string | null, at: FocusPose | null) => {
    poseRef.current = at;
    setFollow(id ? { id, route } : null);
  }, []);
  useEffect(() => {
    if (!follow) {
      onFocus(null);
      return;
    }
    const r = follow.route ? routeByShort.get(follow.route) : undefined;
    const color = safeHex(r?.color, "1FB574");
    const p = poseRef.current;
    onFocus({
      key: `history|${follow.id}`,
      shape: null,
      color,
      badge: { text: r?.short ?? follow.route ?? "?", bg: color, fg: safeHex(r?.text, "FFFFFF"), mode: vehicleModeOf({ id: follow.id }, r?.type), tracked: true, estimated: false },
      label: displayVehicleId(follow.id),
      vehicle: p ? { id: follow.id, lat: p.lat, lon: p.lon, motion: null } : null,
      pose: () => poseRef.current,
    });
  }, [follow, routeByShort, onFocus]);
  useEffect(() => () => onFocus(null), [onFocus]);

  const render = useHistoryMarkers(liveRef, frames.get, { routeByShort, isVisible, isTracked, showIds: filters.labels, followId: follow?.id ?? null, onFollow, poseRef });
  const getFrame = frames.get;
  const hasFrame = useCallback((start: number) => getFrame(start) !== undefined, [getFrame]);
  const playback = useTimelinePlayback(initialCursor, bounds, hasFrame, render);
  const { cursor, playing, buffering, speed, stats, invalidate, togglePlay, step, seek } =
    playback;

  useEffect(() => {
    invalidate();
  }, [frames.version, isVisible, isTracked, routeByShort, filters.labels, follow, invalidate]);

  // A kurzor körüli ablakok: az aktuális, lejátszáskor vagy a vége felé a
  // következő, az elején az előző (hogy az ablakhatáron is legyen mihez
  // interpolálni). Ami ezen kívül még töltődik, az megszakad.
  const here = windowStartOf(cursor);
  const offset = cursor - here;
  const wanted = [here];
  if (playing || offset > WINDOW_SEC - PREFETCH_LEAD_SEC) wanted.push(here + WINDOW_SEC);
  if (offset < MAX_GAP_SEC) wanted.push(here - WINDOW_SEC);
  const wantedKey = wanted.join(",");
  const { ensure } = frames;

  useEffect(() => {
    ensure(wantedKey.split(",").map(Number));
  }, [wantedKey, ensure, frames.version]);

  useTimelineKeys(rootRef, liveRef, togglePlay, step, true);

  const changeDay = (next: string) => {
    const dayOffset = playback.cursor - range.start;
    const nextRange = serviceDayRange(next);
    setDay(next);
    seek(nextRange.start + dayOffset, { start: nextRange.start, limit: limitFor(nextRange) });
  };

  const dateLabel = formatDateOf(cursor);
  const status = !stats.ready || buffering ? (
    frames.error ? (
      <button
        type="button"
        onClick={frames.retry}
        className="font-semibold text-destructive underline underline-offset-2"
      >
        Betöltési hiba  újra
      </button>
    ) : (
      <span className="inline-flex items-center gap-1.5 text-primary">
        <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
        Betöltés…
      </span>
    )
  ) : (
    <span className="font-mono tabular-nums">{stats.visible} jármű</span>
  );

  const playButton = (
    <Button
      size="icon"
      onClick={togglePlay}
      aria-label={playing ? "Szünet" : "Lejátszás"}
      aria-keyshortcuts="Space"
      className={cn("shrink-0 rounded-full", compact ? "h-11 w-11" : "h-10 w-10")}
    >
      {playing ? <Pause className="fill-current" /> : <Play className="translate-x-px fill-current" />}
    </Button>
  );

  const clock = (
    <div className="min-w-0 flex-1">
      <p
        className={cn(
          "font-mono font-bold leading-none tracking-tight tabular-nums text-foreground",
          compact ? "text-[26px]" : "text-[32px]",
        )}
      >
        {formatClock(cursor)}
      </p>
      <p className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="truncate">{dateLabel}</span>
        <span aria-hidden>·</span>
        {status}
      </p>
    </div>
  );

  const speedControl = (
    <div
      role="group"
      aria-label="Lejátszási sebesség"
      className={cn(
        "grid shrink-0 grid-cols-4 gap-0.5 rounded-lg border border-border bg-background/60 p-0.5",
        compact ? "h-11" : "h-9",
      )}
    >
      {SPEEDS.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => playback.setSpeed(s)}
          aria-pressed={speed === s}
          className={cn(
            "min-w-[38px] rounded-md px-1.5 font-mono text-xs font-semibold tabular-nums transition-colors duration-fast",
            "focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring",
            speed === s
              ? "bg-primary text-primary-foreground shadow-sm"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {s}×
        </button>
      ))}
    </div>
  );

  const dayPicker = (
    <TimelineDayPicker
      days={days}
      value={day}
      today={serviceDayOf(nowSec())}
      compact={compact}
      onChange={changeDay}
    />
  );

  const slider = (
    <TimelineSlider
      range={range}
      value={cursor}
      maxValue={bounds.limit}
      valueText={`${formatClockShort(cursor)}, ${dateLabel}`}
      compact={compact}
      onScrub={(t) => seek(t)}
      onScrubStart={playback.scrubStart}
      onScrubEnd={playback.scrubEnd}
    />
  );

  return (
    <div ref={rootRef}>
      {compact ? (
        <>
          <div className="flex items-center gap-2.5">
            {playButton}
            {clock}
            <ExitButton onExit={onExit} compact />
          </div>
          <div className="-mx-1 mt-1.5">{slider}</div>
          <div className="mt-1 flex items-center gap-2">
            {dayPicker}
            {speedControl}
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-3">
            {playButton}
            {clock}
            {dayPicker}
            {speedControl}
            <ExitButton onExit={onExit} compact={false} />
          </div>
          <div className="mt-2">{slider}</div>
        </>
      )}
    </div>
  );
}
