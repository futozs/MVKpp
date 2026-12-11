/**
 * Utazási napló: a „Felszálltam” gombbal vagy a felismerő kérdésére indított,
 * illetve utólag a menetrendből felvett utazások.
 *
 * Bejelentkezés nélkül a telefonon gyűlnek (localStorage, eszközhöz kötve);
 * bejelentkezve minden feltöltődik a /v3/rides végpontra, és a többi eszközön
 * rögzítettek is letöltődnek. Utazásonként külön azonosító (UUID), így két
 * eszköz sem írja felül egymást.
 */
import { useSyncExternalStore } from "react";
import { API_BASE } from "@/lib/apiBase";
import { getSession } from "@/lib/account";

export interface Ride {
  id: string;
  serviceDate: string;
  vehicleId: string;
  tripId: string;
  route: string;
  headsign: string;
  color: string;
  text: string;
  boardedAt: number;
  alightedAt: number | null;
  fromStopId: string | null;
  fromStopName: string | null;
  toStopId: string | null;
  toStopName: string | null;
  /** hány megállónyit utazott */
  stops: number | null;
  /** légvonalban, megállóról megállóra összegezve (m) */
  distanceM: number | null;
  delayAtBoardS: number | null;
  delayAtAlightS: number | null;
  /** felismert, a „Felszálltam” gombbal indított, vagy utólag a menetrendből felvett */
  detected: RideSource;
  /** körbeutazás: az egymás után, ülve maradva megtett menetek közös azonosítója */
  chainId?: string | null;
  /**
   * Hogyan zárult: „Leszálltam” (user), a kijelölt leszállóhelynél (dest), a telefon
   * eltávolodott a busztól (away), vagy a menet végén, az utas jelzése nélkül (terminus).
   */
  endedBy?: RideEndedBy | null;
  /** utólagos javítás ideje (unix) */
  editedAt?: number | null;
  /** utolsó módosítás ideje (unix): a szerveren a frissebb példány nyer */
  updatedAt?: number | null;
  /**
   * még tart (vagy nem zárult le rendesen): a megadott fel- és leszállásból, a
   * menetrendből és a késésből előre felvett menet, amit a lezárás pontosít
   */
  pending?: boolean | null;
  /** utólagos kiegészítés ideje (körbeutazásként meghosszabbítás, a késés pótlása)  a szerver ezt egy javított utazásnál is elfogadja */
  patchedAt?: number | null;
  /** a menet fordulóhurkos végállomáson ér véget (ülve maradva körbe lehet utazni) */
  loopEnd?: boolean | null;
  /** átszállás: az előző utazás azonosítója, ahonnan ide szállt át */
  transferFrom?: string | null;
}

/** a körbeutazás következő menete, ahogy a megadásakor látszott */
export type LoopNextTrip = { tripId: string; route: string; color: string; text: string; headsign: string; serviceDate: string };

export type RideEndedBy = "user" | "dest" | "away" | "terminus";
export type RideSource = "auto" | "manual" | "later";

/**
 * Körbeutazás a végállomáson: a menet véget ért, és  mert az utas előre
 * megmondta, hogy marad  a busz következő menetével folytatjuk, amint elindul.
 */
export interface RideTurn {
  /** mikor ért be a végállomásra (unix) */
  arrivedAt: number;
  /** a végállomás indexe a befejezett menet megállói között */
  atIdx: number;
  terminusName: string;
}

/** Előre megadott körbeutazás: a végállomáson a buszon marad, és a következő menet egy megállójánál száll le. */
export interface LoopPlan {
  /** null: a leszállást a következő menet indulása után adja meg */
  stopId: string | null;
  stopName: string | null;
  /** a következő menet, amelyből a megállót választotta (tájékoztató  a busz valódi folytatása dönt) */
  tripId: string | null;
  next?: LoopNextTrip | null;
  /** a következő menet előre felvett naplóbejegyzése (a folytatás ezt az azonosítót kapja) */
  pendingId?: string | null;
}

/** Az átszállás, amit menet közben kiválasztott: melyik busszal megy tovább. */
export interface TransferPick {
  tripId: string;
  route: string;
  color: string;
  text: string;
  headsign: string;
  /** ahonnan indul (lehet a leszállás melletti megálló is) */
  stopId: string;
  stopName: string;
  walkS: number;
  schedUnix: number;
  departUnix: number;
  vehicleId: string | null;
}

/** Átszállás: hol száll le (a menet megállóinak indexe), és ha már kiválasztotta, mivel megy tovább. */
export interface TransferPlan {
  stopIdx: number;
  stopId: string;
  stopName: string;
  pick: TransferPick | null;
}

export interface ActiveRide {
  id: string;
  serviceDate: string;
  vehicleId: string;
  tripId: string;
  route: string;
  headsign: string;
  color: string;
  text: string;
  boardedAt: number;
  /** régi mező: a felismerés helye (már nem javaslunk belőle felszállást) */
  boardNear?: { lat: number; lon: number } | null;
  fromIdx: number | null;
  /** az utas maga választotta ki a felszállás megállóját */
  fromConfirmed?: boolean;
  /**
   * amikor a telefon utoljára a busszal volt: a busz által addig elhagyott megálló és
   * az időpont  bezárt app után is megmarad, ebből tudjuk, legkorábban hol szállhatott le
   */
  withBus?: { passed: number; at: number } | null;
  fromStopId: string | null;
  fromStopName: string | null;
  delayAtBoardS: number | null;
  /** ahol le akar szállni (a menet megállóinak indexe) */
  destIdx: number | null;
  /** körbeutazás következő menete: a leszállás megállója, amíg a menet megállói be nem töltenek */
  destStopId?: string | null;
  destStopName?: string | null;
  /** előre megadott körbeutazás (a végállomáson a buszon marad) */
  loopPlan?: LoopPlan | null;
  detected: "auto" | "manual";
  /** körbeutazás: az első menet azonosítója  a láncolt menetek ezzel kapcsolódnak */
  chainId?: string | null;
  /** hányadik menet a körbeutazásban (1-től) */
  leg?: number;
  turn?: RideTurn | null;
  /** átszállás ennél a megállónál (a leszállás helye is ez) */
  transfer?: TransferPlan | null;
  /** átszállás: az előző utazás azonosítója */
  transferFrom?: string | null;
}

type StoredRide = Ride & { synced?: boolean };

const RIDES_KEY = "mvk_rides";
const ACTIVE_KEY = "mvk_ride_active";
/** törölt, de a szerveren még nem törölt utazások (a szinkron ne hozza vissza őket) */
const DELETED_KEY = "mvk_ride_deleted";
const MAX_LOCAL = 5000;
const BATCH = 200;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* privát mód / megtelt */
  }
}

let rides: StoredRide[] = read<StoredRide[]>(RIDES_KEY, []);
let active: ActiveRide | null = read<ActiveRide | null>(ACTIVE_KEY, null);
let deleted: string[] = read<string[]>(DELETED_KEY, []);

/**
 * Nyitott bejegyzés, amit már semmi nem zár le ezen az eszközön (nem az aktív utazásé,
 * pl. egy másik eszközön indult, vagy elveszett az aktív utazás): ennyi idő után végleges.
 * Bejelentkezve a szerver ennél jóval hamarabb lezárja a mért érkezésből.
 */
const STALE_PENDING_S = 6 * 3600;
{
  const own = new Set(active ? [active.id, active.loopPlan?.pendingId].filter(Boolean) : []);
  const now = Date.now() / 1000;
  if (rides.some((r) => r.pending && !own.has(r.id) && now - r.boardedAt > STALE_PENDING_S)) {
    rides = rides.map((r) => (r.pending && !own.has(r.id) && now - r.boardedAt > STALE_PENDING_S ? { ...r, pending: null, endedBy: r.endedBy ?? "terminus", synced: false } : r));
    write(RIDES_KEY, rides);
  }
}

function setDeleted(next: string[]) {
  deleted = next.slice(-1000);
  write(DELETED_KEY, deleted.length ? deleted : null);
}
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

const nowS = () => Math.round(Date.now() / 1000);

function setRides(next: StoredRide[]) {
  rides = next.slice(0, MAX_LOCAL);
  write(RIDES_KEY, rides);
  emit();
}

function setActive(next: ActiveRide | null) {
  active = next;
  write(ACTIVE_KEY, next);
  emit();
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function useRides(): Ride[] {
  return useSyncExternalStore(subscribe, () => rides, () => rides);
}

export function useActiveRide(): ActiveRide | null {
  return useSyncExternalStore(subscribe, () => active, () => active);
}

export function getActiveRide(): ActiveRide | null {
  return active;
}

export function startRide(r: Omit<ActiveRide, "id" | "destIdx">): ActiveRide {
  const ride: ActiveRide = { ...r, id: crypto.randomUUID(), destIdx: null };
  setActive(ride);
  // Felszálláskor azonnal a naplóba (és a szerverre) kerül: a lezárást a szerver is elvégzi.
  savePending([
    {
      id: ride.id,
      serviceDate: ride.serviceDate,
      vehicleId: ride.vehicleId,
      tripId: ride.tripId,
      route: ride.route,
      headsign: ride.headsign,
      color: ride.color,
      text: ride.text,
      boardedAt: ride.boardedAt,
      alightedAt: null,
      fromStopId: ride.fromStopId,
      fromStopName: ride.fromStopName,
      toStopId: null,
      toStopName: null,
      stops: null,
      distanceM: null,
      delayAtBoardS: ride.delayAtBoardS,
      delayAtAlightS: null,
      detected: ride.detected,
      chainId: ride.chainId ?? null,
      transferFrom: ride.transferFrom ?? null,
    },
  ]);
  return ride;
}

type RideEnd = Pick<Ride, "alightedAt" | "toStopId" | "toStopName" | "stops" | "distanceM" | "delayAtAlightS"> &
  Partial<Pick<Ride, "boardedAt" | "delayAtBoardS" | "loopEnd">> & { endedBy?: RideEndedBy | null };

function closedRide(a: ActiveRide, end: RideEnd, chainId: string | null): StoredRide {
  const {
    destIdx: _dest,
    destStopId: _destStop,
    destStopName: _destName,
    loopPlan: _plan,
    fromIdx: _from,
    leg: _leg,
    turn: _turn,
    boardNear: _near,
    fromConfirmed: _conf,
    withBus: _with,
    transfer: _transfer,
    ...rest
  } = a;
  return { ...rest, ...end, chainId, pending: null, updatedAt: nowS(), synced: false };
}

/** Amit az utas menet közben maga javított, azt az élő lezárás nem írja felül. */
const editedByUser = (id: string) => rides.some((r) => r.id === id && !r.pending && r.editedAt != null);

/** Az utazás (és körbeutazásnál a tervezett következő menet) előre felvett bejegyzései. */
const pendingIdsOf = (a: ActiveRide) => [a.id, a.loopPlan?.pendingId].filter((x): x is string => Boolean(x));

/**
 * Előre felvétel: amint megvan a fel- és leszállás (vagy a körbeutazás megállója),
 * a menet a naplóba kerül a menetrendből és a késésből, és a lezárás csak pontosítja.
 * Így egy napokig nem nyitott app sem veszít el semmit.
 */
export function savePending(legs: readonly Ride[]) {
  const same = (a: Ride, b: Ride) => {
    const { updatedAt: _a, ...x } = a;
    const { updatedAt: _b, synced: _s, ...y } = b as StoredRide;
    return JSON.stringify(x) === JSON.stringify(y);
  };
  const changed = legs.filter((l) => {
    const cur = rides.find((r) => r.id === l.id);
    return !cur || (cur.pending && !same({ ...l, pending: true }, cur));
  });
  if (!changed.length) return;
  const ids = new Set(changed.map((r) => r.id));
  setRides(
    [...changed.map((r): StoredRide => ({ ...r, pending: true, updatedAt: nowS(), synced: false })), ...rides.filter((r) => !ids.has(r.id))].sort(
      (a, b) => b.boardedAt - a.boardedAt,
    ),
  );
  void syncRides();
}

/** Előre felvett, de már nem tervezett menet (pl. a körbeutazás helyett itt szállt le). */
export function dropPending(ids: readonly string[]) {
  for (const id of ids) if (rides.some((r) => r.id === id && r.pending)) void deleteRide(id);
}

/** Van-e az aktív utazásnak előre felvett bejegyzése. */
export const hasPending = (a: ActiveRide) => rides.some((r) => r.id === a.id && r.pending);

/**
 * Az app már nem tudja élőben lezárni az utazást (órákig zárva volt, a menete nem
 * tölthető be): az előre felvett bejegyzések véglegesek, az aktív utazás megszűnik.
 */
export function abandonRide() {
  if (!active) return;
  const ids = new Set(pendingIdsOf(active));
  setActive(null);
  if (!rides.some((r) => ids.has(r.id) && r.pending)) return;
  setRides(rides.map((r) => (ids.has(r.id) && r.pending ? { ...r, pending: null, endedBy: r.endedBy ?? "terminus", updatedAt: nowS(), synced: false } : r)));
  void syncRides();
}

/** A leszállás helye ezen a meneten (egy előre megadott körbeutazás helyett). */
export function setDestination(idx: number) {
  if (active) setActive({ ...active, destIdx: idx, destStopId: null, destStopName: null, loopPlan: null, transfer: active.transfer?.stopIdx === idx ? active.transfer : null });
}

/** A felszállás helye és a késés akkor derül ki, amikor a menet adatai megérkeznek. */
export function patchActiveRide(patch: Partial<Omit<ActiveRide, "id">>) {
  if (active) setActive({ ...active, ...patch });
}

/** Utazás vége: a napló elejére kerül, és bejelentkezve feltöltődik. */
export function finishRide(end: RideEnd): Ride | null {
  if (!active) return null;
  if (editedByUser(active.id)) {
    const kept = rides.find((r) => r.id === active?.id) ?? null;
    setActive(null);
    return kept;
  }
  const ride = closedRide(active, end, active.chainId ?? null);
  setActive(null);
  setRides([ride, ...rides.filter((x) => x.id !== ride.id)]);
  void syncRides();
  return ride;
}

export type NextLeg = Pick<ActiveRide, "tripId" | "route" | "headsign" | "color" | "text" | "boardedAt" | "fromStopId" | "fromStopName" | "delayAtBoardS">;

/** A körbeutazás következő menete (a végállomáson ülve maradt: a felszállás helye biztos). */
function nextLegRide(next: NextLeg, base: { serviceDate: string; vehicleId: string; detected: ActiveRide["detected"]; chainId: string; leg: number }, dest: LoopPlan | null): ActiveRide {
  return {
    ...next,
    id: dest?.pendingId ?? crypto.randomUUID(),
    serviceDate: base.serviceDate,
    vehicleId: base.vehicleId,
    fromIdx: 0,
    fromConfirmed: true,
    withBus: null,
    destIdx: null,
    destStopId: dest?.stopId ?? null,
    destStopName: dest?.stopName ?? null,
    loopPlan: null,
    detected: base.detected,
    chainId: base.chainId,
    leg: base.leg,
    turn: null,
  };
}

/**
 * Körbeutazás: a befejezett menet a naplóba kerül, és ugyanazon a buszon a
 * következő menet indul  a kettőt a közös `chainId` köti össze. A következő
 * menetben ott száll le, amit előre megadott (`dest`).
 */
export function continueRide(end: RideEnd, next: NextLeg, dest: LoopPlan | null): ActiveRide | null {
  if (!active) return null;
  const chainId = active.chainId ?? active.id;
  const done = editedByUser(active.id) ? (rides.find((r) => r.id === active?.id) as StoredRide) : closedRide(active, end, chainId);
  const ride = nextLegRide(next, { serviceDate: active.serviceDate, vehicleId: active.vehicleId, detected: active.detected, chainId, leg: (active.leg ?? 1) + 1 }, dest);
  rides = [done, ...rides.filter((x) => x.id !== done.id)].slice(0, MAX_LOCAL);
  write(RIDES_KEY, rides);
  setActive(ride);
  void syncRides();
  return ride;
}

export type RideFix = Partial<
  Pick<Ride, "fromStopId" | "fromStopName" | "toStopId" | "toStopName" | "boardedAt" | "alightedAt" | "stops" | "distanceM" | "delayAtBoardS" | "delayAtAlightS">
>;

/**
 * Körbeutazok  egy már lezárt út (a végállomáson ért véget) élőben folytatódik a
 * busz következő menetével. A lezárt menet nem változik; az új menet az ő láncához kapcsolódik.
 */
export function extendRideLive(legs: readonly Ride[], next: NextLeg): ActiveRide | null {
  if (active || !legs.length) return null;
  const last = legs[legs.length - 1];
  const chainId = last.chainId ?? last.id;
  const ride = nextLegRide(next, { serviceDate: last.serviceDate, vehicleId: last.vehicleId, detected: last.detected === "auto" ? "auto" : "manual", chainId, leg: legs.length + 1 }, null);
  setActive(ride);
  return ride;
}

/**
 * Utólagos kiegészítés (körbeutazásként meghosszabbítás, a késés pótlása): nem
 * „javítás”, így egy már javított utazáson is elmegy  a `patchedAt` jelzi a szervernek.
 */
export function patchRides(patches: Readonly<Record<string, Partial<Omit<Ride, "id">>>>) {
  const patchedAt = nowS();
  if (!rides.some((r) => patches[r.id])) return;
  setRides(rides.map((r) => (patches[r.id] ? { ...r, ...patches[r.id], patchedAt, updatedAt: patchedAt, synced: false } : r)).sort((a, b) => b.boardedAt - a.boardedAt));
  void syncRides();
}

/** Javítható-e az utazás: bármikor (menet közben is). */
export const canFixRide = (legs: readonly Ride[]) => legs.length > 0;

/**
 * Utólagos javítás: hol szállt fel és le. Körbeutazásnál az egész út egyszerre
 * (`legIds` minden menete), menetenként a saját javításával.
 */
export function fixRide(legIds: readonly string[], fixes: Readonly<Record<string, RideFix>>): boolean {
  const ids = new Set(legIds);
  const legs = rides.filter((r) => ids.has(r.id));
  if (!canFixRide(legs)) return false;
  const editedAt = nowS();
  setRides(
    rides
      .map((r) => (ids.has(r.id) ? { ...r, ...(fixes[r.id] ?? {}), pending: null, editedAt, updatedAt: editedAt, synced: false } : r))
      .sort((a, b) => b.boardedAt - a.boardedAt),
  );
  void syncRides();
  return true;
}

/**
 * Utólag felvett utazás (a menetrendből választott menet), körbeutazásnál az
 * összes menete  vagy egy meglévő út folytatása (a menetek `chainId`-ja annak az útnak a lánca).
 */
export function addRides(legs: readonly Ride[]) {
  if (!legs.length) return;
  const ids = new Set(legs.map((r) => r.id));
  setRides(
    [...legs.map((r): StoredRide => ({ ...r, updatedAt: nowS(), synced: false })), ...rides.filter((r) => !ids.has(r.id))].sort((a, b) => b.boardedAt - a.boardedAt),
  );
  void syncRides();
}

/**
 * Egy út menetei sorrendben (körbeutazásnál mind). Egy utólag folytatott, addig
 * egymenetes utazás nem kap utólag `chainId`-t (egy javított utazás végleges):
 * a folytatás az ő azonosítóját viszi tovább, így az is a lánc első menete.
 */
export function journeyOf(all: readonly Ride[], ride: Ride): Ride[] {
  const key = ride.chainId ?? (all.some((r) => r.chainId === ride.id) ? ride.id : null);
  if (!key) return [ride];
  return all.filter((r) => r.chainId === key || r.id === key).sort((a, b) => a.boardedAt - b.boardedAt);
}

/** Utazások csoportosítva: a körbeutazás menetei egy utazásnak számítanak; legújabb elöl. */
export function groupJourneys(all: readonly Ride[]): Ride[][] {
  const heads = new Set(all.map((r) => r.chainId).filter((x): x is string => Boolean(x)));
  const chains = new Map<string, Ride[]>();
  const out: Ride[][] = [];
  for (const r of all) {
    const key = r.chainId ?? (heads.has(r.id) ? r.id : null);
    if (!key) {
      out.push([r]);
      continue;
    }
    const legs = chains.get(key);
    if (legs) legs.push(r);
    else {
      const fresh = [r];
      chains.set(key, fresh);
      out.push(fresh);
    }
  }
  for (const legs of chains.values()) legs.sort((a, b) => a.boardedAt - b.boardedAt);
  return out;
}

/** Mégsem szállt fel (téves felismerés): nyom nélkül eltűnik, az előre felvett bejegyzéseivel együtt. */
export function cancelRide() {
  if (!active) return;
  const ids = pendingIdsOf(active);
  setActive(null);
  dropPending(ids);
}

export async function deleteRide(id: string) {
  // a még tartó utazás törlése: az utazás is véget ér (különben a következő mentés visszahozná)
  if (active?.id === id) setActive(null);
  const wasSynced = rides.some((r) => r.id === id && r.synced);
  setRides(rides.filter((r) => r.id !== id));
  if (!wasSynced && !getSession()) return;
  // Amíg a szerver nem erősíti meg a törlést, megjegyezzük  különben a következő szinkron visszahozná.
  setDeleted([...deleted.filter((x) => x !== id), id]);
  await flushDeletes();
}

async function flushDeletes() {
  const session = getSession();
  if (!session || !deleted.length) return;
  for (const id of [...deleted]) {
    const res = await fetch(`${API_BASE}/v3/rides/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { "X-Account-Session": session.sessionToken },
    }).catch(() => null);
    if (!res?.ok) return; // offline / lejárt munkamenet: a következő szinkron újrapróbálja
    setDeleted(deleted.filter((x) => x !== id));
  }
}

let syncing: Promise<void> | null = null;

/** Feltölti a még fel nem töltött utazásokat, és letölti a többi eszközén rögzítetteket. */
export function syncRides(): Promise<void> {
  if (syncing) return syncing;
  syncing = doSync().finally(() => (syncing = null));
  return syncing;
}

async function doSync() {
  const session = getSession();
  if (!session) return;
  const headers = { "Content-Type": "application/json", "X-Account-Session": session.sessionToken };
  const pending = rides.filter((r) => !r.synced);
  const saved = new Set<string>();
  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH).map(({ synced: _s, ...r }) => r);
    const res = await fetch(`${API_BASE}/v3/rides`, { method: "POST", headers, body: JSON.stringify({ rides: batch }) }).catch(() => null);
    if (!res?.ok) return;
    const body = (await res.json().catch(() => null)) as { saved?: string[] } | null;
    for (const id of body?.saved ?? []) saved.add(id);
  }
  await flushDeletes();
  const res = await fetch(`${API_BASE}/v3/rides`, { headers }).catch(() => null);
  if (!res?.ok) return;
  const body = (await res.json().catch(() => null)) as { rides?: Ride[] } | null;
  if (!body || !Array.isArray(body.rides)) return;
  const remote = body.rides;
  const gone = new Set(deleted);
  const remoteIds = new Set(remote.map((r) => r.id));
  // A teljes lista jött (a szerver legfeljebb 5000-et ad): ami nálunk feltöltöttként
  // szerepel, de a szerveren már nincs, azt egy másik eszközön törölték.
  const complete = remote.length < 5000;
  const byId = new Map<string, StoredRide>();
  for (const r of rides) {
    const synced = r.synced || saved.has(r.id);
    if (synced && complete && !remoteIds.has(r.id) && !saved.has(r.id)) continue;
    byId.set(r.id, synced ? { ...r, synced: true } : r);
  }
  for (const r of remote) if (!gone.has(r.id)) byId.set(r.id, { ...r, synced: true });
  setRides([...byId.values()].sort((a, b) => b.boardedAt - a.boardedAt));
}

// Bejelentkezéskor (vagy egy másik fülön történt belépéskor) azonnal szinkronizálunk.
if (typeof window !== "undefined") {
  window.addEventListener("mvk-session-change", () => void syncRides());
  // Kijelentkezéskor a fiók (már feltöltött) utazásai lekerülnek az eszközről 
  // a felhőben megmaradnak. A még fel nem töltöttek itt maradnak, hogy ne vesszenek el.
  window.addEventListener("mvk-rides-reset", () => {
    setDeleted([]);
    setActive(null);
    setRides(rides.filter((r) => !r.synced));
  });
}

/**
 * Átszállással összekapcsolt utak (egy út: `groupJourneys` eleme): az átszállás
 * utáni út a `transferFrom`-mal az előzőhöz kötődik. Legújabb elöl.
 */
export function linkTransfers(journeys: readonly Ride[][]): Ride[][][] {
  const owner = new Map<string, number>();
  journeys.forEach((j, i) => j.forEach((r) => owner.set(r.id, i)));
  const parent = journeys.map((j) => owner.get(j[0].transferFrom ?? "") ?? null);
  const child = new Map<number, number>();
  parent.forEach((p, i) => {
    if (p != null && p !== i && !child.has(p)) child.set(p, i);
  });
  const out: Ride[][][] = [];
  const used = new Set<number>();
  journeys.forEach((_, i) => {
    const p = parent[i];
    if (p != null && child.get(p) === i) return;
    const chain: Ride[][] = [];
    for (let k: number | undefined = i; k != null && !used.has(k); k = child.get(k)) {
      used.add(k);
      chain.push(journeys[k]);
    }
    out.push(chain);
  });
  const last = (c: Ride[][]) => c[c.length - 1][0].boardedAt;
  return out.sort((a, b) => last(b) - last(a));
}
