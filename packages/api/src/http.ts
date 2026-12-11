/** Web-szabványos (Request → Response) segédek; Next.js route handlerből és tesztből is hívható. */
import { cached as sharedCached, cachedDays } from "@mvk/cache";
import { isPlausibleIso, parseModes, serviceClock } from "@mvk/core";
import { RouteMetrics } from "@mvk/core/ops/metrics";
import { recordError } from "@mvk/db/errors";

/**
 * A web API válaszidői útvonal-mintánként (a rendszer-hub /v3/admin/metrics-en
 * olvassa). A globalThis-en él, hogy a Next minden route-bundle-je ugyanazt lássa.
 */
const g = globalThis as { __mvkApiMetrics?: RouteMetrics };
export const apiMetrics: RouteMetrics = (g.__mvkApiMetrics ??= new RouteMetrics());

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}

export type Route = { method: string; path: string; re: RegExp; keys: string[]; fn: (req: Request, p: Record<string, string>, url: URL) => Promise<Response> | Response };

export function route(method: string, path: string, fn: Route["fn"]): Route {
  const keys: string[] = [];
  const src = path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\/:(\w+)/g, (_, k) => {
    keys.push(k);
    return "/([^/]+)";
  });
  return { method, path, re: new RegExp(`^${src}$`), keys, fn };
}

/** A route-ok közül az első egyezőt futtatja; hibát egységes JSON-ná alakít. */
export async function dispatch(routes: Route[], req: Request): Promise<Response> {
  const url = new URL(req.url);
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    const p: Record<string, string> = {};
    try {
      r.keys.forEach((k, i) => (p[k] = decodeURIComponent(m[i + 1])));
    } catch {
      return json({ error: "érvénytelen útvonal-kódolás" }, 400);
    }
    const t0 = performance.now();
    let res: Response;
    try {
      res = await r.fn(req, p, url);
    } catch (e) {
      if (e instanceof ApiError) res = json({ error: e.message }, e.status);
      else {
        console.error(`[api] ${req.method} ${url.pathname}:`, e);
        recordError({
          source: "web",
          level: "error",
          kind: `${req.method} ${r.path}`,
          message: e instanceof Error ? e.message : String(e),
          stack: e instanceof Error ? (e.stack ?? null) : null,
          context: { path: url.pathname, query: url.search.slice(0, 300) || undefined },
        });
        res = json({ error: "Belső hiba" }, 500);
      }
    }
    apiMetrics.record(`${req.method} ${r.path}`, performance.now() - t0, res.status);
    return res;
  }
  return json({ error: "nincs ilyen végpont" }, 404);
}

export async function body<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

/** a lejárt statisztika legfeljebb ennyi ideig jöhet még vissza, amíg a háttérben újraszámolódik (mp) */
const STATS_STALE_MAX_S = 24 * 3600;

/**
 * Gyorsítótár a drága statisztikai lekérdezésekhez: memória + (ha van
 * REDIS_URL) Redis, így több web-példány és újraindítás között is közös.
 * Lejárat után a régi érték azonnal visszajön (legfeljebb egy TTL-nyi, de max. egy napig),
 * és a háttérben számolódik újra: a több másodperces lekérdezést nem egy látogató várja meg.
 * Az érték JSON-ként tárolódik  csak sima adatot adjon vissza `fn`.
 */
export function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const ttlS = ttlMs / 1000;
  return sharedCached(`api:${key}`, ttlS, fn, Math.min(ttlS, STATS_STALE_MAX_S));
}

/**
 * Naponkénti sorok egy időszakra, napra bontott gyorsítótárral: a lezárt nap
 * egyszer számolódik (30 napig él), a mai percenként. Csak a hiányzó napokat
 * kérdezi le, egyetlen lekérdezéssel (`query(első, utolsó hiányzó nap)`).
 */
export async function byDay<R extends { service_date: string }>(key: string, from: string, to: string, query: (from: string, to: string) => Promise<R[]>): Promise<R[]> {
  const today = serviceClock().iso;
  const days: string[] = [];
  for (let d = from; d <= to && days.length < 800; d = shiftIsoDay(d, 1)) days.push(d);
  const got = await cachedDays<R>(`api:${key}`, days, (d) => (d >= today ? 60 : 30 * 86_400), async (missing) => {
    const rows = await query(missing[0], missing[missing.length - 1]);
    const out = new Map<string, R[]>();
    for (const r of rows) out.set(r.service_date, [...(out.get(r.service_date) ?? []), r]);
    return out;
  });
  return days.flatMap((d) => got.get(d) ?? []);
}

function shiftIsoDay(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Valódi, a mai naptól ±400 napon belüli dátum  különben null (a hívó az alapértéket használja). */
export const isoDate = (s: string | null | undefined): string | null => (s && isPlausibleIso(s, serviceClock().iso) ? s : null);

/** Egész szám lekérdezési paraméter, korlátok közé szorítva; hiányzó / hibás → alapérték (nem 500-as hiba). */
export function intParam(v: string | null, fallback: number, min: number, max: number): number {
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

/**
 * `?modes=` → melyik forrás adatai kellenek. Nélküle csak az MVK (előtag nélküli
 * azonosító), mint eddig  a regionálisak előtagosak (`hkir:` Volán, `1:` vasút).
 */
export type Scope = { mvk: boolean; feeds: string[]; key: string };

export function scopeOf(url: URL): Scope {
  const raw = (url.searchParams.get("modes") ?? "").trim();
  if (!raw) return { mvk: true, feeds: [], key: "mvk" };
  const modes = parseModes(raw);
  const feeds = [...(modes.has("coach") ? ["hkir"] : []), ...(modes.has("rail") ? ["1"] : [])];
  const mvk = modes.has("bus") || modes.has("tram");
  return { mvk, feeds, key: `${mvk ? "m" : ""}${feeds.join("+")}` || "none" };
}

/** SQL-feltétel egy azonosító-oszlopra (csak a fehérlistás előtagok kerülnek a szövegbe). */
export function scopeSql(s: Scope, col: string): string {
  const parts = [...(s.mvk ? [`${col} NOT LIKE '%:%'`] : []), ...(s.feeds.length ? [`split_part(${col}, ':', 1) IN (${s.feeds.map((f) => `'${f}'`).join(", ")})`] : [])];
  return parts.length ? `(${parts.join(" OR ")})` : "false";
}
