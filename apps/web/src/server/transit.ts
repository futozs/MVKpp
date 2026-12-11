/**
 * A nyilvános megálló- és vonaloldalak adatai (csak szerveren). A worker a forrás:
 * a hálózat és a menetrend 5 percig a Next adat-gyorsítótárából jön, az indulások mindig frissek.
 */
import type { ArrivalItem, TimetableResponse, TimetableRoutesResponse } from "@/types";
import { slugify } from "@/lib/slug";

const WORKER_URL = (process.env.WORKER_URL ?? "http://127.0.0.1:8090").replace(/\/+$/, "");
const CATALOG_TTL_S = 300;

export function siteUrl(): string {
  return (process.env.SITE_URL ?? "https://mvk.futozs.hu").replace(/\/+$/, "");
}

type NetworkRoute = { id: string; short: string; long: string; color: string; text: string; mode: "tram" | "bus"; stops: string[] };
type NetworkResponse = { feedVersion: string; routes: NetworkRoute[]; stops: [string, string, string, number, number][] };

export type LineSummary = Pick<NetworkRoute, "id" | "short" | "long" | "color" | "text" | "mode"> & { slug: string };
export type StopPlace = { slug: string; name: string; ids: string[]; lat: number; lon: number; lines: LineSummary[] };

type Network = { version: string; places: Map<string, StopPlace>; lines: Map<string, LineSummary>; placeOfStop: Map<string, StopPlace> };

async function worker<T>(path: string, cache: { revalidate: number } | "no-store"): Promise<T> {
  const res = await fetch(`${WORKER_URL}${path}`, cache === "no-store" ? { cache: "no-store" } : { next: { revalidate: cache.revalidate } });
  if (!res.ok) throw new Error(`worker ${path}: ${res.status}`);
  return (await res.json()) as T;
}

const lineOrder = new Intl.Collator("hu", { numeric: true }).compare;

let built: Network | null = null;

export async function network(): Promise<Network> {
  const raw = await worker<NetworkResponse>("/gtfs/network.json", { revalidate: CATALOG_TTL_S });
  if (built?.version === raw.feedVersion) return built;

  const lines = new Map<string, LineSummary>();
  const linesOfStop = new Map<string, LineSummary[]>();
  for (const r of [...raw.routes].sort((a, b) => lineOrder(a.short, b.short))) {
    const line: LineSummary = { id: r.id, short: r.short, long: r.long, color: r.color, text: r.text, mode: r.mode, slug: slugify(r.short) };
    lines.set(line.slug, line);
    for (const s of r.stops) linesOfStop.set(s, [...(linesOfStop.get(s) ?? []), line]);
  }

  // Az azonos nevű megállóhelyek (az út két oldala, több kocsiállás) egy oldalt kapnak.
  const places = new Map<string, StopPlace>();
  const placeOfStop = new Map<string, StopPlace>();
  for (const [id, , name, lat, lon] of raw.stops) {
    const slug = slugify(name);
    let place = places.get(slug);
    if (!place) places.set(slug, (place = { slug, name, ids: [], lat: 0, lon: 0, lines: [] }));
    place.lat = (place.lat * place.ids.length + lat) / (place.ids.length + 1);
    place.lon = (place.lon * place.ids.length + lon) / (place.ids.length + 1);
    place.ids.push(id);
    placeOfStop.set(id, place);
    for (const l of linesOfStop.get(id) ?? []) if (!place.lines.includes(l)) place.lines.push(l);
  }
  for (const p of places.values()) p.lines.sort((a, b) => lineOrder(a.short, b.short));

  built = { version: raw.feedVersion, places, lines, placeOfStop };
  return built;
}

export type Departure = ArrivalItem & { stopId: string };

/** A megállóhely következő indulásai, minden oldaláról egy listában, várható idő szerint. */
export async function departures(place: StopPlace, limit: number): Promise<{ now: number; items: Departure[] }> {
  const ids = place.ids.slice(0, 8);
  const res = await worker<{ results: { stop: { id: string }; now: number; arrivals: ArrivalItem[] }[] }>(
    `/live/multi-arrivals?stops=${ids.map(encodeURIComponent).join(",")}&limit=10`,
    "no-store",
  );
  const now = res.results[0]?.now ?? Math.floor(Date.now() / 1000);
  const expected = (a: ArrivalItem) => now + a.etaMin * 60;
  const items = res.results
    .flatMap((r) => r.arrivals.map((a) => ({ ...a, stopId: r.stop.id })))
    .sort((a, b) => expected(a) - expected(b))
    .slice(0, limit);
  return { now, items };
}

export async function lineDirections(line: LineSummary) {
  const all = await worker<TimetableRoutesResponse>("/gtfs/timetable/routes", { revalidate: CATALOG_TTL_S });
  return { date: all.date, directions: all.routes.find((r) => r.id === line.id)?.directions ?? [] };
}

export async function lineTimetable(line: LineSummary, dir: string) {
  return worker<TimetableResponse>(`/gtfs/timetable?route=${encodeURIComponent(line.id)}&dir=${encodeURIComponent(dir)}`, { revalidate: CATALOG_TTL_S });
}
