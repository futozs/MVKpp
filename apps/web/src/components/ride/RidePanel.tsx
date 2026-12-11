import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRightLeft, ChevronDown, ChevronUp, Crosshair, LogOut, MapPin, Pencil, Repeat, TrafficCone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RouteTile } from "@/components/transit/RouteTile";
import { delayLabel, delayTone } from "@/components/transit/DelayBar";
import { trafficColor } from "@/components/map/trafficColor";
import { cn } from "@/lib/utils";
import { abandonRide, cancelRide, continueRide, dropPending, finishRide, hasPending, patchActiveRide, savePending, setDestination, type ActiveRide, type LoopPlan, type Ride, type RideEndedBy, type TransferPick, type TransferPlan } from "@/lib/rides";
import type { GeoPosition } from "@/hooks/useGeolocation";
import { alightAt, boardAt, currentStopIdx, nearestDelayS, stopTimes, type RideStopTime } from "@mvk/core/rides";
import { plannedTurnDecision } from "@mvk/core/loops";
import { useAlightingDetector } from "./useBoardingDetector";
import { TurnCard, useContinuation, type Continuation } from "./RideTurn";
import { RideSetup, type SetupStep } from "./RideSetup";
import { distM, pathLengthM, tripDetailUrl, useTripLive, type TripDetail, type TripLive } from "./useTripLive";
import { useTrafficAhead, type TrafficAhead } from "./useTrafficAhead";
import { StopChoiceList } from "./StopChoiceList";
import { hm as hmT, OptionRow, TransferPicker, useTransferOptions } from "./TransferPicker";
import { serverNow, useServerClockVersion } from "@/lib/realtime";
import { displayVehicleId, RIDE_PROXIMITY, rideModeOf, VEHICLE_WORDS } from "@/lib/modes";

/** a telefon helye ennyi ideig számít frissnek (ms) */
const FRESH_POS_MS = 60_000;
/** a soha le nem zárt utazás, amelynek a menetéről nincs adat: ennyi idő után véget ért (mp) */
const STALE_RIDE_S = 3 * 3600;
/** a végállomáson ennél régebben beért busz folytatását már nem keressük (az app órákig zárva volt) (mp) */
const STALE_TURN_S = 2 * 3600;
/** „Még rajta vagyok” után ennyi ideig nem kérdezünk újra (ms) */
const AWAY_SNOOZE_MS = 15 * 60_000;

const HM = new Intl.DateTimeFormat("hu-HU", { timeZone: "Europe/Budapest", hour: "2-digit", minute: "2-digit" });
const hm = (unix: number) => HM.format(new Date(unix * 1000));
const minText = (s: number) => `${Math.max(1, Math.round(s / 60))} perc`;

/**
 * Lezárás után: a végállomásán ért-e véget, és az fordulóhurok (onnan körbe lehet még utazni);
 * és ha átszállást választott, mivel megy tovább.
 */
export type FinishInfo = { atLoopTerminus: boolean; transfer: TransferPick | null };

/**
 * Felszállás után: hol jár a busz, mennyit késik, mennyit késhet, hol áll a
 * forgalom előtte, és mikor melyik megállóban áll meg  a menet végéig, vagy
 * amíg le nem szállsz.
 *
 * Mindig az utas mondja meg, hol szállt fel, hol száll le, és hogy körbeutazik-e
 * (lásd RideSetup)  a telefon helyéből nem találgatunk. A kijelölt leszállóhelynél
 * (körbeutazásnál a következő menet megadott megállójánál) magától zárul le.
 */
export function RidePanel({
  ride,
  position,
  following,
  watchedNames,
  onFinished,
  onCancel,
  onRefollow,
}: {
  ride: ActiveRide;
  /** a figyelt megállók nevei (az átszállásnál elöl) */
  watchedNames: ReadonlySet<string>;
  position: GeoPosition | null;
  /** a térkép épp ezt a buszt követi */
  following: boolean;
  onFinished: (r: Ride, info: FinishInfo) => void;
  onCancel?: () => void;
  onRefollow: () => void;
}) {
  const trip = useTripLive(ride.tripId, ride.serviceDate);
  // vonatnál a csempén a vonatszám is („Sz 5169”), mint a térképen
  const trainNo = rideModeOf(ride.vehicleId, ride.tripId) === "rail" ? (/^\d+/.exec(trip?.tripShort ?? "")?.[0] ?? null) : null;
  const turn = ride.turn ?? null;
  const plan = ride.loopPlan ?? null;
  const cont = useContinuation(ride.tripId, ride.vehicleId, Boolean(turn));
  // Fordulás közben a busz már a következő menetén van: a helyét a folytatás adja.
  const live = turn ? (cont?.vehicle ?? null) : (trip?.vehicle ?? null);
  const vLat = live?.lat ?? null;
  const vLon = live?.lon ?? null;
  const busPos = useMemo(() => (vLat != null && vLon != null ? { lat: vLat, lon: vLon } : null), [vLat, vLon]);
  const px = RIDE_PROXIMITY[rideModeOf(ride.vehicleId, ride.tripId)];
  const words = VEHICLE_WORDS[rideModeOf(ride.vehicleId, ride.tripId)];
  const reduce = useReducedMotion();
  const [collapsed, setCollapsed] = useState(false);
  /** a felszállás / leszállás / körbeutazás megadása (ha valami hiányzik, magától nyílik) */
  const [step, setStep] = useState<SetupStep | null>(null);
  /** „Korábban leszálltam”: a már elhagyott megállók közül */
  const [alightPicker, setAlightPicker] = useState(false);
  /** átszállás választása (megálló, majd a csatlakozás) */
  const [transferOpen, setTransferOpen] = useState(false);
  const [awaySnooze, setAwaySnooze] = useState(0);
  const [awayAsk, setAwayAsk] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const passed = trip?.run?.lastStopIdx ?? -1;
  const times = useMemo(() => stopTimes(trip?.events ?? []), [trip?.events]);
  const fresh = position && Date.now() - position.at <= FRESH_POS_MS ? position : null;
  const away = Boolean(fresh && busPos && distM(fresh, busPos) > px.away);
  // ahol a busz most tart (ha a megállóban áll, az már az a megálló)
  const cur = trip ? currentStopIdx(trip.stops, passed, busPos, px.atStop) : 0;
  const fromIdx = ride.fromIdx ?? 0;
  const lastIdx = (trip?.stops.length ?? 1) - 1;
  // Az időn múló döntések (fordulás, órák óta le nem zárt utazás) a szerver órájával:
  // a készüléké eltérhet, a kapcsolódásig csak az ismert.
  const clockReady = useServerClockVersion() > 0;

  const needsFrom = !ride.fromConfirmed || ride.fromIdx == null;
  const destPending = ride.destIdx == null && !plan && Boolean(ride.destStopId);
  const needsDest = ride.destIdx == null && !plan && !ride.destStopId;
  const setup: SetupStep | null = needsFrom ? "from" : (step ?? (needsDest ? "to" : null));

  const finish = (atIdx: number, endedBy: RideEndedBy, alightedAt: number | null) => {
    if (!trip) return;
    const fields = endFields(ride, trip, times, atIdx, endedBy, alightedAt);
    // Magától zárulna egyetlen megálló nélkül: az előre felvett menet a pontosabb.
    if (endedBy !== "user" && !fields.stops && hasPending(ride)) {
      abandonRide();
      return;
    }
    const transfer = ride.transfer && atIdx === ride.transfer.stopIdx ? ride.transfer.pick : null;
    const r = finishRide(fields);
    if (r) onFinished(r, { atLoopTerminus: trip.loopEnd && Math.max(atIdx, fromIdx) >= lastIdx, transfer });
  };

  // Előre felvétel: megvan a fel- és leszállás, a menet már most a naplóba kerül.
  const nextLeg = usePlannedNextLeg(plan);
  useEffect(() => {
    if (!trip?.stops.length || needsFrom || turn || alightPicker) return;
    if (ride.destIdx == null && !plan) {
      savePending([pendingLeg(ride, null, ride.chainId ?? null)]);
      return;
    }
    if (ride.destIdx != null) {
      savePending([pendingLeg(ride, endFields(ride, trip, times, ride.destIdx, "dest", null), ride.chainId ?? null)]);
      if (ride.loopPlan?.pendingId) dropPending([ride.loopPlan.pendingId]);
      return;
    }
    if (!plan) return;
    const chainId = ride.chainId ?? ride.id;
    const head = pendingLeg(ride, endFields(ride, trip, times, lastIdx, null, null), chainId);
    savePending(nextLeg && plan.pendingId ? [head, { ...nextLeg, id: plan.pendingId, chainId, vehicleId: ride.vehicleId, detected: ride.detected }] : [head]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, times, ride.fromIdx, ride.destIdx, plan, nextLeg, needsFrom, turn, alightPicker]);

  // Átszállás után: a felszállás megállója már ismert (ahol az előző buszról átszállt).
  useEffect(() => {
    if (!trip?.stops.length || ride.fromConfirmed || !ride.fromStopId) return;
    const idx = trip.stops.findIndex((s) => s.id === ride.fromStopId);
    if (idx >= 0 && idx < lastIdx) pickFrom(idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip?.stops]);

  // Átszállásnál a busz még nem biztos (csak a tipp): amint élőben látszik, az a valódi.
  const liveVehicleId = trip?.vehicle?.id ?? null;
  useEffect(() => {
    if (ride.transferFrom && liveVehicleId && liveVehicleId !== ride.vehicleId) patchActiveRide({ vehicleId: liveVehicleId });
  }, [ride.transferFrom, ride.vehicleId, liveVehicleId]);

  // Régi (automatikus körbeutazós) utazás fordulás közben: körbeutazásként visszük tovább.
  useEffect(() => {
    if (turn && !plan) patchActiveRide({ loopPlan: { stopId: null, stopName: null, tripId: null } });
  }, [turn, plan]);

  // Körbeutazás következő menete: a már megadott leszállóhely ezen a meneten.
  useEffect(() => {
    if (!trip?.stops.length || !destPending) return;
    const want = ride.destStopId;
    let idx = trip.stops.findIndex((s) => s.idx > 0 && s.id === want);
    if (idx < 0) {
      // a menetrend azonosítói változhattak: azonos nevű megálló
      const name = ride.destStopName ?? null;
      idx = name ? trip.stops.findIndex((s) => s.idx > 0 && s.name === name) : -1;
    }
    patchActiveRide(idx > 0 ? { destIdx: idx, destStopId: null, destStopName: null } : { destStopId: null, destStopName: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip?.stops, destPending]);

  // Vége: a busz elérte a kijelölt leszállóhelyet (vagy a menet lezárult). Körbeutazásnál a
  // végállomáson nem zárul: a busz következő menetével folytatjuk (lásd lent).
  useEffect(() => {
    if (!trip?.run || needsFrom || turn || setup || alightPicker || transferOpen) return;
    const done = trip.run.status !== "running" && passed > fromIdx;
    if (ride.destIdx != null) {
      if (passed >= ride.destIdx || done) finish(ride.destIdx, "dest", null);
      return;
    }
    if (!plan || !(passed >= lastIdx || done) || !clockReady) return;
    const now = Math.round(serverNow());
    const arrivedAt = trip.run.actualEnd ?? times.get(lastIdx)?.arr ?? now;
    patchActiveRide({ turn: { arrivedAt, atIdx: lastIdx, terminusName: trip.stops[lastIdx]?.name ?? "végállomás" } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, passed, ride.destIdx, plan, turn, needsFrom, setup, alightPicker, transferOpen, clockReady]);

  // Körbeutazás a végállomáson: a busz indulásakor folytatjuk (a telefon helyétől függetlenül).
  useEffect(() => {
    if (!turn || !trip || !clockReady) return;
    const now = Math.round(serverNow());
    // Órák múlva nyitotta meg: a busz azóta máshol jár, az előre felvett menetek maradnak.
    if (now - turn.arrivedAt > STALE_TURN_S && hasPending(ride)) return abandonRide();
    const decision = plannedTurnDecision(turn.arrivedAt, cont, now);
    if (decision === "continue" && cont?.next) chainNext(ride, trip, times, turn, cont.next, plan);
    else if (decision === "alight" || (!cont && now - turn.arrivedAt > STALE_RIDE_S)) finish(turn.atIdx, "terminus", turn.arrivedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn, cont, trip, clockReady]);

  // Soha le nem zárt utazás, amelynek a menetéről a szerveren sincs futás (nem indult el, vagy
  // nem látszott): órák múlva a kijelölt leszállóhelyen (ennek híján a végállomáson) lezárjuk.
  useEffect(() => {
    if (!trip || trip.run || !clockReady || serverNow() - ride.boardedAt < STALE_RIDE_S) return;
    if (trip.stops.length < 2 || needsFrom) {
      abandonRide();
      onCancel?.();
      return;
    }
    finish(ride.destIdx ?? lastIdx, "terminus", null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, needsFrom, clockReady]);

  // Ha a telefon tartósan eltávolodik a busztól, csak megkérdezzük  magától nem zárjuk le
  // (a busz GPS-e is tévedhet, és aki zsebre tett telefonnal körbeutazik, az nem szállt le).
  useAlightingDetector(Boolean(trip) && !needsFrom && !turn && !setup && !alightPicker && Date.now() > awaySnooze, position, busPos, () => setAwayAsk(true));

  // A következő megálló mindig látszódjon a listában.
  useEffect(() => {
    listRef.current?.querySelector('[data-next="1"]')?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  }, [passed, reduce, collapsed, setup]);

  const aheadTo = ride.destIdx ?? lastIdx;
  const traffic = useTrafficAhead(trip?.stops ?? null, Math.max(passed, fromIdx), aheadTo, Boolean(trip) && !turn);
  const trafficByIdx = useMemo(() => new Map(traffic.map((t) => [t.fromIdx, t])), [traffic]);
  const worst = traffic.reduce<TrafficAhead | null>((a, t) => (!a || t.excessS > a.excessS ? t : a), null);

  const dest = ride.destIdx != null ? trip?.stops[ride.destIdx] : undefined;
  const destFc = ride.destIdx != null ? trip?.forecast.get(ride.destIdx) : undefined;
  const remaining = trip && ride.destIdx != null ? Math.max(0, ride.destIdx - passed) : null;
  const from = trip && !needsFrom ? trip.stops[fromIdx] : undefined;

  const pickFrom = (idx: number) => {
    if (!trip) return;
    // a busz még ott áll (nincs indulási esemény): a felszállás most volt; korábbinál a menetrend + késés
    const fields = boardAt(trip.stops, times, idx, { at: idx >= cur ? ride.boardedAt : null, delayS: nearestDelayS(times, idx) ?? trip.delayS });
    const keepDest = ride.destIdx != null && ride.destIdx > idx;
    patchActiveRide({ fromIdx: idx, ...fields, fromConfirmed: true, destIdx: keepDest ? ride.destIdx : null, serviceDate: trip.run?.serviceDate ?? ride.serviceDate });
    setStep(keepDest || plan ? null : "to");
  };
  const pickDest = (idx: number) => {
    setDestination(idx);
    setStep(null);
  };
  const pickLoop = (p: LoopPlan) => {
    patchActiveRide({ loopPlan: p, destIdx: null, destStopId: null, destStopName: null, transfer: null });
    setStep(null);
  };
  const pickTransfer = (t: TransferPlan) => {
    patchActiveRide({ destIdx: t.stopIdx, transfer: t, loopPlan: null, destStopId: null, destStopName: null });
    setTransferOpen(false);
    setStep(null);
  };
  const pickTo = (idx: number) => {
    setAlightPicker(false);
    finish(idx, "user", idx >= cur ? Math.round(serverNow()) : null);
  };

  const onAlight = () => {
    if (!trip) return;
    if (turn) return finish(turn.atIdx, "user", turn.arrivedAt);
    // A telefon már messze a busztól: korábban szállt le  megkérdezzük, hol.
    if (away) return setAlightPicker(true);
    finish(Math.max(currentStopIdx(trip.stops, passed, fresh ?? busPos, px.atStop), fromIdx), "user", Math.round(serverNow()));
  };

  const sched = (idx: number) => trip?.stops[idx]?.schedTs ?? 0;
  const expectedAt = (idx: number) => sched(idx) + (trip?.forecast.get(idx)?.delayS ?? trip?.delayS ?? 0);

  return (
    <motion.aside
      initial={reduce ? false : { opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      aria-label="Utazás"
      // a térkép a buszt e fölött, a látható rész közepén tartja
      data-map-cover=""
      className="absolute inset-x-0 bottom-0 z-drawer flex max-h-[75dvh] flex-col overflow-hidden border-t border-border bg-card shadow-xl md:inset-x-auto md:bottom-4 md:right-4 md:max-h-[calc(100%-2rem)] md:w-[400px] md:rounded-xl md:border"
    >
      <header className="flex items-start gap-3 px-4 pb-3 pt-3.5">
        <RouteTile short={trainNo ? `${ride.route} ${trainNo}` : ride.route} color={ride.color} text={ride.text} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold tracking-tight">
            {(ride.leg ?? 1) > 1 ? <Repeat className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-primary" aria-label={`Körbeutazás, ${ride.leg}. menet`} /> : null}
            {ride.headsign}
          </p>
          <p className="mt-1 flex items-center gap-2 text-xs">
            {ride.vehicleId ? <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono font-bold text-primary">{displayVehicleId(ride.vehicleId)}</span> : null}
            <span className={cn("font-mono font-semibold", delayTone(trip?.delayS))}>{trip ? delayLabel(trip.delayS) : "…"}</span>
          </p>
          {from && !setup && !turn && !transferOpen ? (
            <button
              type="button"
              onClick={() => setStep("from")}
              className="group mt-1.5 flex max-w-full items-center gap-1.5 rounded-md text-left text-[11.5px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <MapPin className="h-3 w-3 shrink-0" aria-hidden />
              <span className="truncate">
                Felszállás: <span className="font-semibold text-foreground">{from.name}</span>
              </span>
              <Pencil className="h-3 w-3 shrink-0 opacity-60 group-hover:opacity-100" aria-label="Felszállás helyének módosítása" />
            </button>
          ) : null}
        </div>
        <div className="flex shrink-0 gap-1">
          {following ? null : (
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onRefollow} aria-label={`A ${words.om} a térképen`} title={`A ${words.om} a térképen`}>
              <Crosshair />
            </Button>
          )}
          {setup || transferOpen ? null : (
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? "Kinyitás" : "Összecsukás"}>
              {collapsed ? <ChevronUp /> : <ChevronDown />}
            </Button>
          )}
        </div>
      </header>

      {!trip ? (
        <>
          <p className="border-t border-border/70 px-4 py-6 text-center text-sm text-muted-foreground">A menet megállóit töltöm…</p>
          <footer className="flex justify-end border-t border-border/70 px-4 py-2.5">
            <CancelButton words={words} onCancel={onCancel} />
          </footer>
        </>
      ) : transferOpen ? (
        <TransferPicker
          trip={trip}
          lo={Math.max(passed, fromIdx)}
          watchedNames={watchedNames}
          initialIdx={ride.transfer && ride.transfer.stopIdx > passed ? ride.transfer.stopIdx : null}
          onPick={pickTransfer}
          onBack={() => setTransferOpen(false)}
        />
      ) : setup ? (
        <>
          <RideSetup
            step={setup}
            ride={ride}
            trip={trip}
            times={times}
            cur={cur}
            onStep={setStep}
            onDone={needsFrom || needsDest ? null : () => setStep(null)}
            onFrom={pickFrom}
            onDest={pickDest}
            onLoop={pickLoop}
          />
          <footer className="flex justify-end gap-2 border-t border-border/70 px-4 py-2.5">
            {setup === "to" ? (
              <Button variant="outline" onClick={() => setTransferOpen(true)}>
                <ArrowRightLeft /> Átszállás
              </Button>
            ) : null}
            <CancelButton words={words} onCancel={onCancel} />
          </footer>
        </>
      ) : alightPicker ? (
        <AlightPicker trip={trip} times={times} lo={Math.min(lastIdx, fromIdx + 1)} hi={Math.max(fromIdx + 1, Math.min(cur, lastIdx))} cur={cur} away={away} onPick={pickTo} onBack={() => setAlightPicker(false)} />
      ) : (
        <>
          {awayAsk && !turn ? (
            <div role="alert" className="mx-4 mb-3 rounded-xl border border-late/40 bg-late/10 px-3 py-2.5">
              <p className="text-sm font-bold">Már nem vagy a buszon?</p>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  className="flex-1"
                  onClick={() => {
                    setAwayAsk(false);
                    setAlightPicker(true);
                  }}
                >
                  <LogOut /> Leszálltam
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  onClick={() => {
                    setAwayAsk(false);
                    setAwaySnooze(Date.now() + AWAY_SNOOZE_MS);
                  }}
                >
                  Még rajta vagyok
                </Button>
              </div>
            </div>
          ) : null}

          {turn && plan ? (
            <TurnCard turn={turn} plan={plan} cont={cont} onAlight={() => finish(turn.atIdx, "user", turn.arrivedAt)} />
          ) : plan ? (
            <div className="mx-4 mb-3 rounded-xl border border-primary/35 bg-primary/10 px-3 py-2.5">
              <p className="flex items-center gap-1.5 text-sm font-bold">
                <Repeat className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                <span className="truncate">{plan.stopName ? `Körbe, leszállás: ${plan.stopName}` : `Körbeutazás · ${trip.stops[lastIdx]?.name}`}</span>
              </p>
              {worst ? <TrafficLine t={worst} trip={trip} /> : null}
              <PlanActions onChange={() => setStep("to")} />
            </div>
          ) : ride.transfer && dest ? (
            <TransferCard
              trip={trip}
              plan={ride.transfer}
              arriveAt={expectedAt(ride.transfer.stopIdx)}
              worst={worst}
              onChange={() => setTransferOpen(true)}
              onDrop={() => patchActiveRide({ transfer: null })}
            />
          ) : dest && ride.destIdx != null ? (
            <div className="mx-4 mb-3 rounded-xl border border-primary/35 bg-primary/10 px-3 py-2.5">
              <p className="flex items-baseline justify-between gap-3">
                <span className="truncate text-sm font-bold">Leszállás: {dest.name}</span>
                <span className={cn("shrink-0 font-mono text-sm font-bold tabular-nums", delayTone(destFc?.delayS ?? trip.delayS))}>{hm(expectedAt(ride.destIdx))}</span>
              </p>
              <p className="mt-0.5 flex justify-between gap-3 text-xs text-muted-foreground">
                <span>{remaining != null ? `még ${remaining} megálló` : null}</span>
                <span className="font-mono tabular-nums">menetrend {dest.schedTime}</span>
              </p>
              {worst ? <TrafficLine t={worst} trip={trip} /> : null}
              <PlanActions onChange={() => setStep("to")} onLoop={trip.loopEnd ? () => setStep("loop") : undefined} />
            </div>
          ) : destPending ? (
            <p className="mx-4 mb-3 text-xs text-muted-foreground">A leszállóhelyet keresem ezen a meneten…</p>
          ) : null}

          {collapsed || turn ? null : (
            <ol ref={listRef} className="min-h-0 flex-1 overflow-y-auto border-t border-border/70 px-2 py-2">
              {trip.stops.map((s) => (
                <StopRow key={s.idx} s={s} trip={trip} passed={passed} ride={ride} jam={trafficByIdx.get(s.idx - 1)} onEarlier={() => setAlightPicker(true)} />
              ))}
            </ol>
          )}

          <footer className="flex gap-2 border-t border-border/70 px-4 py-3">
            <Button className="flex-1" onClick={onAlight}>
              <LogOut /> {turn ? `Leszálltam (${turn.terminusName})` : "Leszálltam"}
            </Button>
            {turn ? null : (
              <Button variant="outline" onClick={() => setTransferOpen(true)}>
                <ArrowRightLeft /> Átszállás
              </Button>
            )}
            <CancelButton words={words} onCancel={onCancel} />
          </footer>
        </>
      )}
    </motion.aside>
  );
}

/** A kiválasztott átszállás: mikor érsz oda, és a csatlakozás élőben (átszállási idő, esély). */
function TransferCard({
  trip,
  plan,
  arriveAt,
  worst,
  onChange,
  onDrop,
}: {
  trip: TripLive;
  plan: TransferPlan;
  arriveAt: number;
  worst: TrafficAhead | null;
  onChange: () => void;
  onDrop: () => void;
}) {
  const data = useTransferOptions(trip.tripId, plan.stopId);
  const pick = plan.pick;
  const live = pick && data && data !== "error" ? data.options.find((o) => o.tripId === pick.tripId) : undefined;
  const arrive = data && data !== "error" ? data.arrive.expectedUnix : arriveAt;
  return (
    <div className="mx-4 mb-3 rounded-xl border border-primary/35 bg-primary/10 px-3 py-2.5">
      <p className="flex items-baseline justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-bold">
          <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate">Átszállás: {plan.stopName}</span>
        </span>
        <span className="shrink-0 font-mono text-sm font-bold tabular-nums">{hmT(arrive)}</span>
      </p>
      {pick ? (
        <div className="-mx-2 mt-1">
          {live ? (
            <OptionRow o={live} alightName={plan.stopName} />
          ) : data && data !== "error" ? (
            <p className="px-2 py-1.5 text-xs text-late">
              A {pick.route} ({hmT(pick.departUnix)}) már nem érhető el.
            </p>
          ) : (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {pick.route} · {pick.headsign} · {hmT(pick.departUnix)}
            </p>
          )}
        </div>
      ) : null}
      {worst ? <TrafficLine t={worst} trip={trip} /> : null}
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="outline" className="flex-1 bg-card" onClick={onChange}>
          <Pencil /> {pick ? "Másik járat" : "Járat választása"}
        </Button>
        <Button size="sm" variant="outline" className="flex-1 bg-card" onClick={onDrop}>
          Nem szállok át
        </Button>
      </div>
    </div>
  );
}

function CancelButton({ words, onCancel }: { words: (typeof VEHICLE_WORDS)[keyof typeof VEHICLE_WORDS]; onCancel?: () => void }) {
  return (
    <Button
      variant="ghost"
      onClick={() => {
        cancelRide();
        // a térkép se kövesse tovább a téves buszt
        onCancel?.();
      }}
      title={`Mégsem ezen a ${words.on} vagyok`}
    >
      <X /> Mégse
    </Button>
  );
}

/** A leszállóhely módosítása, és fordulóhurkos végállomásnál a körbeutazás. */
function PlanActions({ onChange, onLoop }: { onChange: () => void; onLoop?: () => void }) {
  return (
    <div className="mt-2 flex gap-2">
      <Button size="sm" variant="outline" className="flex-1 bg-card" onClick={onChange}>
        <Pencil /> Módosítom
      </Button>
      {onLoop ? (
        <Button size="sm" variant="outline" className="flex-1 bg-card" onClick={onLoop}>
          <Repeat /> Körbeutazok
        </Button>
      ) : null}
    </div>
  );
}

/** „Korábban leszálltam”: a busz által már elhagyott megállók közül. */
function AlightPicker({
  trip,
  times,
  lo,
  hi,
  cur,
  away,
  onPick,
  onBack,
}: {
  trip: TripLive;
  times: Map<number, RideStopTime>;
  lo: number;
  hi: number;
  cur: number;
  away: boolean;
  onPick: (idx: number) => void;
  onBack: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-border/70">
      <div className="flex items-start gap-2 px-4 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">Hol szálltál le?</p>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">
            {away ? "Úgy látom, már nem vagy a buszon. " : ""}Ahol a busz már járt, az érkezése látszik.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          Vissza
        </Button>
      </div>
      <StopChoiceList className="flex-1 px-2 pb-3" stops={trip.stops} lo={lo} hi={hi} times={times} timeOf="arr" selected={null} focusIdx={cur} focusLabel="a busz most itt" onPick={onPick} />
    </div>
  );
}

/** A busz előtti legnagyobb lassító a hátralévő úton. */
function TrafficLine({ t, trip }: { t: TrafficAhead; trip: TripLive }) {
  const a = trip.stops[t.fromIdx]?.name;
  const b = trip.stops[t.fromIdx + 1]?.name;
  return (
    <span className="mt-1.5 flex items-start gap-1.5 text-xs text-foreground">
      <TrafficCone className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: trafficColor(t.level) }} aria-hidden />
      <span>
        Lassító előtted: {a} → {b}, <span className="font-mono font-semibold">+{minText(t.excessS)}</span>
      </span>
    </span>
  );
}

function StopRow({ s, trip, passed, ride, jam, onEarlier }: { s: TripLive["stops"][number]; trip: TripLive; passed: number; ride: ActiveRide; jam?: TrafficAhead; onEarlier: () => void }) {
  const isPassed = s.idx <= passed;
  const isNext = s.idx === passed + 1;
  const fc = trip.forecast.get(s.idx);
  const isDest = ride.destIdx === s.idx;
  const isFrom = ride.fromIdx === s.idx;
  const from = ride.fromIdx ?? 0;
  const canPick = !isPassed && s.idx > from && !isDest;
  // már elhagyott megálló a felszállás után: „itt szálltam le” (korábban)
  const canEarlier = isPassed && s.idx > from;
  const delay = fc?.delayS ?? trip.delayS;
  return (
    <li data-next={isNext ? "1" : undefined}>
      {jam ? (
        // a megálló előtti szakaszon lassabban halad
        <span className="ml-[4.25rem] flex items-center gap-1.5 py-0.5 text-[10.5px] font-semibold text-muted-foreground">
          <span className="h-3 w-1 rounded-full" style={{ background: trafficColor(jam.level) }} aria-hidden />
          lassító · +{minText(jam.excessS)}
        </span>
      ) : null}
      <button
        type="button"
        disabled={!canPick && !canEarlier}
        onClick={() => (canEarlier ? onEarlier() : setDestination(s.idx))}
        title={canPick ? "Itt szállok le" : canEarlier ? "Itt szálltam le" : undefined}
        className={cn(
          "grid w-full grid-cols-[3rem_1rem_minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-2 py-1.5 text-left disabled:cursor-default",
          isPassed ? "opacity-45" : null,
          (canPick || canEarlier) && "hover:bg-accent",
          isDest && "bg-primary/10 ring-1 ring-primary/40",
        )}
      >
        <span className="font-mono text-xs tabular-nums text-muted-foreground">{s.schedTime}</span>
        <span className="flex justify-center">
          <span className={cn("h-2.5 w-2.5 rounded-full border-2", isPassed ? "border-muted-foreground bg-muted-foreground" : isNext ? "border-primary bg-primary motion-safe:animate-live-pulse" : "border-muted-foreground/60")} />
        </span>
        <span className={cn("truncate text-[13px]", isNext && "font-semibold")}>
          {s.name}
          {isDest ? <span className="ml-1.5 text-[11px] font-semibold text-primary">· {ride.transfer ? "átszállás" : "leszállás"}</span> : null}
          {isFrom ? <span className="ml-1.5 text-[11px] font-semibold text-muted-foreground">· felszállás</span> : null}
        </span>
        <span className="text-right font-mono text-xs tabular-nums">
          {isPassed ? null : <span className={delayTone(delay)}>{hm(s.schedTs + (delay ?? 0))}</span>}
        </span>
      </button>
    </li>
  );
}

/**
 * A lezárás mezői a megadott megállónál. `alightedAt`: ha a busznak ott még nincs
 * érkezési eseménye  null esetén a menetrend és a késés adja. A felszállás ideje és
 * késése is itt véglegesül: addigra a busz indulása onnan már mért esemény.
 */
function endFields(ride: ActiveRide, trip: TripLive, times: Map<number, RideStopTime>, atIdx: number, endedBy: RideEndedBy | null, alightedAt: number | null) {
  const from = ride.fromIdx ?? 0;
  const idx = Math.min(Math.max(atIdx, from), trip.stops.length - 1);
  // Esemény nélküli megállónál a legközelebbi mért megálló késése; ha épp most nyomta meg, a busz mostani késése.
  const near = nearestDelayS(times, idx);
  const to = alightAt(trip.stops, times, idx, { at: alightedAt, delayS: alightedAt != null ? (trip.delayS ?? near) : (near ?? trip.delayS) });
  const board = times.has(from) ? boardAt(trip.stops, times, from, { at: ride.boardedAt, delayS: ride.delayAtBoardS }) : null;
  return {
    ...(board
      ? { boardedAt: board.boardedAt, delayAtBoardS: board.delayAtBoardS }
      : ride.delayAtBoardS == null
        ? { delayAtBoardS: nearestDelayS(times, from) }
        : {}),
    alightedAt: to?.alightedAt ?? alightedAt ?? Math.round(serverNow()),
    toStopId: to?.toStopId ?? null,
    toStopName: to?.toStopName ?? null,
    delayAtAlightS: to?.delayAtAlightS ?? trip.delayS,
    stops: to ? Math.max(0, idx - from) : null,
    distanceM: to ? pathLengthM(trip.stops, from, idx) : null,
    loopEnd: trip.loopEnd,
    endedBy,
  };
}

/** Az előre felvett naplóbejegyzés: a lezárt menet alakja, a végével a megadott leszállásnál. */
function pendingLeg(ride: ActiveRide, end: ReturnType<typeof endFields> | null, chainId: string | null): Ride {
  if (!end)
    return {
      id: ride.id,
      serviceDate: ride.serviceDate,
      vehicleId: ride.vehicleId,
      tripId: ride.tripId,
      route: ride.route,
      headsign: ride.headsign,
      color: ride.color,
      text: ride.text,
      boardedAt: ride.boardedAt,
      fromStopId: ride.fromStopId,
      fromStopName: ride.fromStopName,
      delayAtBoardS: ride.delayAtBoardS,
      alightedAt: null,
      toStopId: null,
      toStopName: null,
      stops: null,
      distanceM: null,
      delayAtAlightS: null,
      detected: ride.detected,
      chainId,
      transferFrom: ride.transferFrom ?? null,
    };
  return {
    id: ride.id,
    serviceDate: ride.serviceDate,
    vehicleId: ride.vehicleId,
    tripId: ride.tripId,
    route: ride.route,
    headsign: ride.headsign,
    color: ride.color,
    text: ride.text,
    boardedAt: "boardedAt" in end ? end.boardedAt : ride.boardedAt,
    fromStopId: ride.fromStopId,
    fromStopName: ride.fromStopName,
    delayAtBoardS: "delayAtBoardS" in end ? end.delayAtBoardS : ride.delayAtBoardS,
    alightedAt: end.alightedAt,
    toStopId: end.toStopId,
    toStopName: end.toStopName,
    stops: end.stops,
    distanceM: end.distanceM,
    delayAtAlightS: end.delayAtAlightS,
    loopEnd: end.loopEnd,
    detected: ride.detected,
    chainId,
    transferFrom: ride.transferFrom ?? null,
    endedBy: "dest",
  };
}

/** Körbeutazásnál a következő menet a megadott leszállásig, a menetrendből (a naplóba előre). */
function usePlannedNextLeg(plan: LoopPlan | null): Omit<Ride, "id" | "chainId" | "vehicleId" | "detected"> | null {
  const next = plan?.next ?? null;
  const stopId = plan?.stopId ?? null;
  const [leg, setLeg] = useState<{ key: string; v: Omit<Ride, "id" | "chainId" | "vehicleId" | "detected"> } | null>(null);
  const key = next && stopId ? `${next.tripId}|${next.serviceDate}|${stopId}` : null;
  useEffect(() => {
    if (!next || !stopId || !key) return;
    let alive = true;
    fetch(tripDetailUrl(next.tripId, next.serviceDate), { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<TripDetail>) : null))
      .then((d) => {
        if (!alive || !d?.stops.length) return;
        const toIdx = d.stops.findIndex((s, i) => i > 0 && s.id === stopId);
        if (toIdx < 0) return;
        const times = stopTimes(d.events ?? []);
        const delay = nearestDelayS(times, 0) ?? d.liveDelaySec ?? d.run?.lastDelayS ?? null;
        const board = boardAt(d.stops, times, 0, { at: null, delayS: delay });
        const to = alightAt(d.stops, times, toIdx, { at: null, delayS: nearestDelayS(times, toIdx) ?? delay });
        if (!board || !to) return;
        setLeg({
          key,
          v: {
            serviceDate: next.serviceDate,
            tripId: next.tripId,
            route: next.route,
            headsign: next.headsign,
            color: next.color,
            text: next.text,
            ...board,
            ...to,
            stops: toIdx,
            distanceM: pathLengthM(d.stops, 0, toIdx),
            loopEnd: Boolean(d.loopEnd),
            endedBy: "dest",
          },
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [key, next, stopId]);
  return leg && leg.key === key ? leg.v : null;
}

/** Körbeutazás: ez a menet a végállomáson lezárul, és ugyanazon a buszon a következő folytatódik. */
function chainNext(
  ride: ActiveRide,
  trip: TripLive,
  times: Map<number, RideStopTime>,
  turn: NonNullable<ActiveRide["turn"]>,
  next: NonNullable<Continuation["next"]>,
  dest: LoopPlan | null,
) {
  continueRide(
    endFields(ride, trip, times, turn.atIdx, null, turn.arrivedAt),
    {
      tripId: next.tripId,
      route: next.route,
      headsign: next.headsign,
      color: next.color,
      text: next.text,
      boardedAt: next.departedAt ?? Math.round(serverNow()),
      fromStopId: next.firstStopId,
      fromStopName: next.firstStopName,
      delayAtBoardS: next.startDelayS,
    },
    dest,
  );
}
